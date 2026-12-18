/**
 * 同期の進行役。いつ同期するか、Drive の正本と手元をどうそろえるかを決める。
 * 保管庫の中身と保存は Session が、通信は DriveClient が受け持つ。
 */
import { INFLATED, VaultError, isInflated, type VaultErrorCode } from "../errors";
import type { Session, SizedVault } from "../session/session";
import { store, type AbsorbNote } from "../storage/store";
import { MAX_INFLATED_BYTES, MAX_VAULT_BYTES } from "../vault/engine";
import { DriveClient, DriveError, type DriveErrorCode, type DriveFile } from "./drive";
import type { AccessToken } from "./oauth";

const MAX_ROUNDS = 5;
const RETRY_DELAYS_MS = [2_000, 6_000, 18_000];

/** 既存の正本が見つかったときの選択肢 */
export type LinkChoice = "combine" | "use-drive" | "use-device";

export interface SyncSnapshot {
  /** 有効なトークンを持っている */
  connected: boolean;
  status: "idle" | "syncing" | "waiting" | "error";
  error: DriveErrorCode | "local" | null;
  /** error が local のとき、その理由（画面の文言を選ぶため） */
  detail: VaultErrorCode | typeof INFLATED | null;
  /** 利用者の判断を待っていること */
  ask:
    | null
    /** 正本をまだ決めていない。0件なら新しく置く */
    | { kind: "choose"; files: DriveFile[] }
    /** 正本が別のマスターパスワードで暗号化されている */
    | { kind: "password"; file: DriveFile; choice: LinkChoice | "sync" }
    /** 記憶した正本が見つからない */
    | { kind: "missing" };
  /** 取り込みのときに起きたことの知らせ。利用者が閉じるまで、開き直しても残す */
  notice: AbsorbNote | null;
}

export class SyncController {
  private token: AccessToken | null = null;
  private tokenTimer: ReturnType<typeof setTimeout> | undefined;
  private snapshot: SyncSnapshot = {
    connected: false,
    status: "idle",
    error: null,
    detail: null,
    ask: null,
    notice: null,
  };
  private readonly listeners = new Set<() => void>();
  private readonly drive = new DriveClient(() => this.validToken());
  private running: Promise<void> | null = null;
  private again = false;
  private wake: (() => void) | null = null;
  /** このトークンで、アカウントを尋ねたときの正本。同じ正本では1回だけ尋ねる */
  private askedFor: string | null = null;

  constructor(
    private readonly session: Session,
    private readonly delays: readonly number[] = RETRY_DELAYS_MS,
  ) {
    // 解錠の直後と、保存のたびに同期する
    let before = session.getSnapshot();
    this.snapshot.notice = session.notice; // 前に開いたときに、閉じずに残した知らせ
    session.subscribe(() => {
      const now = session.getSnapshot();
      const opened = now.phase === "unlocked" && before.phase !== "unlocked";
      const changed =
        now.phase === "unlocked" && now.saveState === "saved" && now.sync?.pending && now !== before;
      const unlinked = before.sync && !now.sync;
      const erased = before.phase === "unlocked" && now.phase === "setup";
      if (before.phase === "loading" && now.phase !== "loading") this.set({ notice: session.notice });
      before = now;
      if (opened) this.set({ notice: session.notice }); // 別のタブが残した知らせ
      if (erased) {
        this.dropToken(); // 端末のデータを消したら、接続も知らせも残さない
        this.set({ notice: null });
      }
      if (unlinked) this.set({ status: "idle", error: null, ask: null });
      if (opened && this.validToken() && !now.sync) void this.look();
      else if (opened || (changed && !this.running)) void this.sync();
    });
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): SyncSnapshot => this.snapshot;

  /* ---------- 接続 ---------- */

  /** 認可が済んだトークンを受け取る。トークンはメモリにだけ置く。 */
  async connect(token: AccessToken): Promise<void> {
    this.token = token;
    this.askedFor = null;
    // つながったので、自動の再接続をまた試みてよい
    const resumed = store.saveReconnectHalted(false).catch(() => {});
    clearTimeout(this.tokenTimer);
    this.tokenTimer = setTimeout(() => this.dropToken(), Math.max(0, token.expiresAt - Date.now()));
    this.set({ connected: true, status: "idle", error: null, ask: null });
    const { phase, sync } = this.session.getSnapshot();
    await resumed;
    if (phase === "locked") return; // 解錠してから続ける
    await (sync ? this.sync() : this.look());
  }

  /** この端末と Drive のつながりを切る。Drive 上のファイルは消さない。 */
  async disconnect(): Promise<void> {
    this.dropToken();
    await this.running?.catch(() => {});
    await this.session.setLink(null);
    this.set({ status: "idle", error: null, ask: null });
  }

  dismissNotice = (): void => {
    this.set({ notice: null });
    void this.session.clearNotice();
  };

  /** 正本の候補を探し、利用者の選択を待つ。 */
  look = (): Promise<void> =>
    this.guard(async () => {
      this.set({ ask: { kind: "choose", files: await this.drive.find() } });
    });

  /* ---------- 正本を決める ---------- */

  /** 手元の保管庫を、新しい正本として Drive に置く。 */
  createInDrive = (): Promise<void> =>
    this.guard(async () => {
      const stored = await this.session.exportFile();
      this.checkSendable(stored);
      const file = await this.drive.create(stored.bytes);
      await this.session.setLink({ fileId: file.id, revision: file.revision, syncedRev: stored.rev });
      this.set({ ask: null });
    });

  /**
   * 既存の正本とつなぐ。パスワードが違えば ask が password になる。
   * 正本がこの保管庫に記録のないパスワードのものなら confirm-key になる。利用者に確かめてから accept を付けて呼び直す。
   */
  link = (
    file: DriveFile,
    choice: LinkChoice,
    password?: string,
    options?: { accept?: boolean },
  ): Promise<void> =>
    this.guard(async () => {
      if (choice === "use-device") {
        this.checkSendable(await this.session.exportFile());
        const { revision } = await this.drive.stat(file.id);
        this.session.markReset();
        await this.session.setLink({ fileId: file.id, revision, syncedRev: -1 });
        this.set({ ask: null });
        return this.rounds();
      }
      await this.take(file.id, choice, password, options);
      await this.rounds();
    });

  /** まだ保管庫のない端末で、Drive の正本を開く。 */
  async openFirst(file: DriveFile, password: string): Promise<void> {
    try {
      const { revision, size } = await this.drive.stat(file.id);
      if (size > MAX_VAULT_BYTES) throw new VaultError("too-large");
      const bytes = await this.drive.download(file.id);
      await this.session.adoptFirst(bytes, password, { fileId: file.id, revision });
      this.set({ ask: null });
    } catch (e) {
      this.fail(e);
      throw e;
    }
  }

  /** パスワードの確認待ちから、続きを行う。accept は link と同じ。 */
  async answerPassword(password: string, options?: { accept?: boolean }): Promise<void> {
    const { ask } = this.snapshot;
    if (ask?.kind !== "password") return;
    await this.guard(async () => {
      await this.take(ask.file.id, ask.choice, password, options);
      await this.rounds();
    });
  }

  /* ---------- 同期 ---------- */

  /** 同期を頼む。進行中なら、終わった後の1回にまとめる。 */
  async sync(): Promise<void> {
    if (!this.ready()) return;
    if (this.running) {
      this.again = true;
      this.wake?.(); // 再試行を待っていたら、すぐに始める
      return this.running.catch(() => {});
    }
    await this.guard(() => this.rounds()).catch(() => {}); // 失敗は snapshot で知らせる
  }

  private ready(): boolean {
    const { phase, sync } = this.session.getSnapshot();
    const blocked = this.snapshot.ask?.kind === "password" || this.snapshot.ask?.kind === "missing";
    return phase === "unlocked" && !!sync && !blocked && !!this.validToken();
  }

  /** 仕様5節の手順1〜7。正本の版が変わっていれば取り込み、手元に未同期の変更があれば送る。 */
  private async rounds(): Promise<void> {
    for (let i = 0; i < MAX_ROUNDS; i++) {
      this.again = false;
      const link = this.session.link;
      if (!link) return;
      const remote = await this.drive.stat(link.fileId);
      if (remote.revision !== link.revision) {
        await this.take(link.fileId, "sync");
        if (this.snapshot.ask) return;
        continue; // 送る直前に、もう一度版を確かめる
      }
      const stored = await this.session.unsynced();
      if (stored) {
        this.checkSendable(stored);
        const { revision } = await this.drive.update(link.fileId, stored.bytes);
        await this.session.setLink({ ...link, revision, syncedRev: stored.rev });
        if (await this.session.unsynced()) continue; // 送っている間に変更があった
      } else {
        await this.session.setLink(link); // 最終同期時刻だけを進める
      }
      if (!this.again) return;
    }
    throw new DriveError("retry");
  }

  /** ほかの端末が受け取れない大きさのものは、送らない（D-41）。 */
  private checkSendable({ inflated }: SizedVault): void {
    if (inflated > MAX_INFLATED_BYTES.drive) throw new VaultError("too-large-to-send");
  }

  /** 正本を取り込む。資格情報が合わなければ、パスワードを尋ねる状態にする。 */
  private async take(
    fileId: string,
    choice: LinkChoice | "sync",
    password?: string,
    options?: { accept?: boolean },
  ): Promise<void> {
    const file = await this.drive.stat(fileId);
    if (file.size > MAX_VAULT_BYTES) throw new VaultError("too-large"); // 取りに行く前に断る
    const bytes = await this.drive.download(fileId);
    try {
      const from = { fileId, revision: file.revision };
      await this.session.absorb(bytes, choice === "use-device" ? "sync" : choice, password, from, options);
      this.set({ ask: null, notice: this.session.notice });
    } catch (e) {
      if (password === undefined && e instanceof VaultError && e.code === "wrong-password") {
        this.set({ ask: { kind: "password", file, choice } });
        return;
      }
      this.set({ notice: this.session.notice }); // 統合までは済んで、書き込みに失敗したとき
      throw e;
    }
  }

  /** 直列に実行し、待てば直る失敗だけを、間隔を広げながら再試行する。 */
  private async guard(work: () => Promise<void>): Promise<void> {
    while (this.running) await this.running.catch(() => {});
    const run = async () => {
      for (let attempt = 0; ; attempt++) {
        this.set({ status: "syncing", error: null, detail: null });
        try {
          await work();
          this.set({ status: "idle" });
          await this.learnAccount();
          return;
        } catch (e) {
          const delay = this.delays[attempt];
          if (e instanceof DriveError && e.code === "retry" && delay !== undefined) {
            this.set({ status: "waiting", error: "retry" });
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, delay);
              this.wake = () => (clearTimeout(timer), resolve());
            });
            this.wake = null;
            continue;
          }
          this.fail(e);
          // パスワード違いなど、入力した画面で知らせるもの
          if (e instanceof VaultError && e.code !== "locked") throw e;
          return;
        }
      }
    };
    this.running = run();
    try {
      await this.running;
    } finally {
      this.running = null;
    }
    if (this.again) {
      this.again = false;
      void this.sync();
    }
  }

  /**
   * 同期できたアカウントを、まだ知らなければ尋ねて覚える（D-36）。分からなくても続ける。
   * 同期が済んでから行うので、間違ったアカウントでつないだときには覚えない。
   */
  private async learnAccount(): Promise<void> {
    const link = this.session.link;
    if (!link || link.account || this.askedFor === link.fileId || this.snapshot.ask || !this.validToken())
      return;
    this.askedFor = link.fileId;
    try {
      const account = await this.drive.account();
      if (account && this.session.link?.fileId === link.fileId) await this.session.setAccount(account);
    } catch {
      // 指定なしで試みる
    }
    if (this.session.getSnapshot().sync?.pending) this.again = true; // 尋ねている間の変更を送る
  }

  private fail(e: unknown): void {
    if (e instanceof VaultError && ["locked", "wrong-password", "confirm-key"].includes(e.code)) {
      // 途中でロックしたら、次に開いたときに続ける。パスワード違いと確認は、入力した画面で知らせる
      this.set({ status: "idle", error: null });
    } else if (e instanceof DriveError) {
      if (e.code === "auth") this.dropToken();
      const missing = e.code === "missing" && this.session.link;
      this.set({ status: "error", error: e.code, ...(missing ? { ask: { kind: "missing" } } : {}) });
    } else {
      const detail = isInflated(e) ? INFLATED : e instanceof VaultError ? e.code : null;
      this.set({ status: "error", error: "local", detail });
    }
  }

  /** 有効なトークンを持っているか。 */
  hasToken = (): boolean => !!this.validToken();

  private validToken(): AccessToken | null {
    return this.token && this.token.expiresAt > Date.now() ? this.token : null;
  }

  private dropToken(): void {
    clearTimeout(this.tokenTimer);
    this.token = null;
    this.set({ connected: false });
  }

  private set(patch: Partial<SyncSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const fn of this.listeners) fn();
  }
}
