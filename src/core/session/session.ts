/** 保管庫の開閉と保存をまとめる。UI は snapshot を購読し、操作はこのクラスのメソッドで行う。 */
import { VaultError } from "../errors";
import { store, type AbsorbNote, type StoredVault, type SyncLink } from "../storage/store";
import { duplicateFinder, importTag } from "../import/import";
import {
  checkMasterPassword,
  credentialsFromHash,
  credentialsFromPassword,
  wipe,
} from "../unlock/master-password";
import { createPasskey, evaluatePrf, forgetPasskey, isPasskeyLikelySupported } from "../unlock/passkey";
import { unwrapCredentials, wrapCredentials, type QuickUnlockData } from "../unlock/quick-unlock";
import type { KdfInfo } from "../vault/engine";
import {
  Vault,
  type HistoryVersion,
  type ItemDetail,
  type ItemDraft,
  type ItemSummary,
  type TrashedItem,
} from "../vault/vault";

export interface SessionSnapshot {
  phase: "loading" | "setup" | "locked" | "unlocked";
  items: ItemSummary[];
  saveState: "saved" | "saving" | "error";
  savedAt: number;
  /** この端末でクイック解錠を使える見込みがあるか */
  quickSupported: boolean;
  /** 登録済みなら、その情報。鍵や暗号文は含めない */
  quick: { createdAt: number; masterAt: number } | null;
  /** 続けて失敗した回数が上限に達し、マスターパスワードが必要 */
  quickBlocked: boolean;
  /** Drive の正本とつながっていれば、その状態 */
  sync: { pending: boolean; syncedAt: number } | null;
}

const EMPTY: ItemSummary[] = [];
const QUICK_MAX_FAILURES = 3;

/** 保存済みの保管庫と、その展開後の大きさ（Drive に送れるかを確かめるため。端末には保存しない） */
export type SizedVault = StoredVault & { inflated: number };

/** パスキーは作れたが、続けて PRF 出力を得るために、もう一度利用者の操作が要る。 */
export interface PendingQuick {
  credentialId: ArrayBuffer;
  prfSalt: Uint8Array<ArrayBuffer>;
}

/** 知らせの重さ。大きいほど重い */
const NOTICE_WEIGHT: Record<AbsorbNote, number> = { recovered: 1, replaced: 2, "old-password": 3 };

export class Session {
  private vault: Vault | null = null;
  private snapshot: SessionSnapshot = {
    phase: "loading",
    items: EMPTY,
    saveState: "saved",
    savedAt: 0,
    quickSupported: false,
    quick: null,
    quickBlocked: false,
    sync: null,
  };
  private readonly listeners = new Set<() => void>();
  private saving: Promise<void> | null = null;
  private dirty = false;
  private releaseTab: (() => void) | null = null;
  private closing: Promise<void> | null = null;
  private quickData: QuickUnlockData | null = null;
  private quickFailures = 0;
  /** 最後にマスターパスワードを入力した日時 */
  private masterAt = 0;
  private linkData: SyncLink | null = null;
  /** この端末でマスターパスワードを変える前のハッシュ。ロックすると消える */
  private previousHash: Uint8Array<ArrayBuffer> | null = null;
  /** 利用者がまだ閉じていない、同期の知らせ */
  private note: AbsorbNote | null = null;
  /** 保存済みの保管庫の番号（StoredVault.rev） */
  private rev = 0;
  /** 保存済みの保管庫の、番号ごとの展開後の大きさ。直近のものだけ */
  private readonly sizes = new Map<number, number>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): SessionSnapshot => this.snapshot;

  async boot(): Promise<void> {
    const [saved, quick, link, note, quickSupported] = await Promise.all([
      store.loadVault(),
      store.loadQuick(),
      store.loadLink(),
      store.loadNotice(),
      isPasskeyLikelySupported(),
    ]);
    this.setQuick(quick ?? null);
    this.linkData = link ?? null;
    this.note = note ?? null;
    this.rev = saved?.rev ?? 0;
    this.publishSync();
    this.set({ quickSupported, phase: saved ? "locked" : "setup", savedAt: saved?.savedAt ?? 0 });
  }

  /* ---------- 開く・閉じる ---------- */

  async create(password: string): Promise<void> {
    if (checkMasterPassword(password) === "too-short") throw new VaultError("invalid-input");
    await this.withTab(async () => {
      // 別のタブが先に作っていたら上書きしない
      if (await store.loadVault()) throw new VaultError("busy");
      const vault = Vault.create(await credentialsFromPassword(password));
      this.start(vault, await this.write(vault));
      this.masterAt = Date.now();
    });
  }

  async unlock(password: string): Promise<void> {
    await this.closing; // 直前のロックで保存が続いていれば、終わるのを待つ
    await this.withTab(async () => {
      const saved = await store.loadVault();
      if (!saved) throw new VaultError("no-vault");
      const vault = await Vault.open(saved.bytes, await credentialsFromPassword(password));
      await this.reload();
      this.open(vault, saved);
    });
    this.masterAt = Date.now();
    this.quickFailures = 0;
    this.set({ quickBlocked: false });
    if (this.quickData) await this.storeQuick({ ...this.quickData, masterAt: this.masterAt }).catch(() => {});
  }

  /** 起動した後に別のタブが変えたかもしれないので、解錠のたびに、知らせとつながりを読み直す（D-43）。 */
  private async reload(): Promise<void> {
    const [link, note] = await Promise.all([store.loadLink(), store.loadNotice()]);
    this.linkData = link ?? null;
    this.note = note ?? null;
  }

  /* ---------- クイック解錠 ---------- */

  /**
   * 生体認証または PIN で開く。3回続けて失敗したら、マスターパスワードの入力に切り替える。
   * Safari は利用者の操作の直後でないと認証を始められないため、最初に認証を呼ぶこと。
   */
  async unlockQuick(): Promise<void> {
    const data = this.quickData;
    if (!data || this.snapshot.quickBlocked) throw new VaultError("quick-broken");
    let prf: Uint8Array<ArrayBuffer>;
    try {
      prf = await evaluatePrf(data.credentialId, data.prfSalt);
    } catch (e) {
      this.quickFailures += 1;
      this.set({ quickBlocked: this.quickFailures >= QUICK_MAX_FAILURES });
      throw e;
    }
    try {
      await this.closing;
      await this.withTab(async () => {
        const [saved, current] = await Promise.all([store.loadVault(), store.loadQuick()]);
        if (!saved) throw new VaultError("no-vault");
        // 別のタブで解除や再登録をしていたら、手元に残った古いデータでは開かない
        if (!current || !sameBytes(current.credentialId, data.credentialId)) {
          this.setQuick(current ?? null);
          throw new VaultError("quick-broken");
        }
        const hash = await unwrapCredentials(current, prf);
        const vault = await Vault.open(saved.bytes, await credentialsFromHash(hash));
        await this.reload();
        this.open(vault, saved);
        this.masterAt = current.masterAt;
      });
      this.quickFailures = 0;
    } catch (e) {
      // 復号できない、またはマスターパスワードが変わっている。データを捨ててマスターパスワードに切り替える
      if (e instanceof VaultError && (e.code === "quick-broken" || e.code === "wrong-password")) {
        await this.dropQuick();
        throw new VaultError("quick-broken");
      }
      throw e;
    } finally {
      prf.fill(0);
    }
  }

  /** 登録を始める。戻り値があれば、利用者の操作を挟んで finishQuick を呼ぶ。 */
  async registerQuick(deviceName: string): Promise<PendingQuick | null> {
    if (!this.vault) throw new VaultError("no-vault");
    const prfSalt = crypto.getRandomValues(new Uint8Array(32));
    const { credentialId, prf } = await createPasskey(prfSalt, `保管庫（${deviceName}）`);
    const pending = { credentialId, prfSalt };
    if (prf) {
      await this.saveQuick(pending, prf);
      return null;
    }
    try {
      await this.finishQuick(pending);
      return null;
    } catch (e) {
      if (e instanceof VaultError && e.code === "quick-cancelled") return pending;
      throw e;
    }
  }

  async finishQuick(pending: PendingQuick): Promise<void> {
    try {
      await this.saveQuick(pending, await evaluatePrf(pending.credentialId, pending.prfSalt));
    } catch (e) {
      if (!(e instanceof VaultError && e.code === "quick-cancelled")) forgetPasskey(pending.credentialId);
      throw e;
    }
  }

  /** 作りかけのパスキーを片付ける。すでに登録が済んだものは消さない。 */
  cancelQuick(pending: PendingQuick): void {
    if (this.quickData && sameBytes(this.quickData.credentialId, pending.credentialId)) return;
    forgetPasskey(pending.credentialId);
  }

  /** クイック解錠を解除する。保管庫とマスターパスワードには影響しない。 */
  async dropQuick(): Promise<void> {
    const old = this.quickData;
    this.setQuick(null);
    await store.deleteQuick();
    if (old) forgetPasskey(old.credentialId);
  }

  private async saveQuick(passkey: PendingQuick, prf: Uint8Array<ArrayBuffer>): Promise<void> {
    if (!this.vault) {
      prf.fill(0);
      forgetPasskey(passkey.credentialId);
      throw new VaultError("no-vault"); // 認証の間に自動ロックした
    }
    const old = this.quickData;
    const data = await wrapCredentials(this.vault.copyPasswordHash(), prf, passkey);
    // 登録し直しても、マスターパスワードを入力した日時は進めない
    await this.storeQuick({ ...data, masterAt: this.masterAt });
    if (old) forgetPasskey(old.credentialId);
  }

  private async storeQuick(data: QuickUnlockData): Promise<void> {
    await store.saveQuick(data);
    this.setQuick(data);
  }

  private setQuick(data: QuickUnlockData | null): void {
    this.quickData = data;
    this.set({ quick: data && { createdAt: data.createdAt, masterAt: data.masterAt } });
  }

  /**
   * .kdbx を読み込み、この端末の保管庫にする（既存の保管庫は置き換わる）。
   * 開けることを確かめ、書き込みが終わるまで、いまの保管庫には触れない。
   */
  async importFile(
    bytes: ArrayBuffer,
    password?: string,
  ): Promise<{ upgraded: boolean; count: number; master: "kept" | "file" }> {
    const incoming = await Vault.open(bytes, await this.credentialsFor(password), "file");
    const { upgraded } = incoming.adopt();
    // 端末に保管庫がなければ、ファイルのパスワードが、そのままマスターパスワードになる
    let master = "file" as "same" | "kept" | "file";
    const replace = async () => {
      // 待っている間にロックされたら、何も変えずに止める
      const old = this.opened;
      const check = () => {
        if (!old || this.opened !== old) throw new VaultError("locked");
      };
      check();
      if (this.dirty) {
        this.dirty = false;
        await this.write(old!).catch((e: unknown) => {
          this.dirty = true;
          throw e;
        });
      }
      await store.takeSnapshot(); // 読み込み直しを、後から取り消せるようにする
      master = await this.keepMaster(old!, incoming);
      const bytes = await incoming.toBytes();
      check();
      // 復元した内容で Drive の正本を黙って上書きしないよう、つながりを切る。つなぎ直すときに選んでもらう
      const savedAt = await this.commit(bytes, incoming.inflatedSize, null);
      old!.dispose();
      this.vault = incoming;
      this.dirty = false;
      // 書き込みの間にロックされていたら、復元は済んでいるが、開いた状態には戻さない
      if (this.snapshot.phase === "unlocked") this.start(incoming, savedAt);
    };
    try {
      if (this.vault) await this.exclusive(replace);
      else {
        await this.withTab(async () => {
          if (await store.loadVault()) throw new VaultError("busy");
          this.start(incoming, await this.write(incoming));
        });
      }
    } catch (e) {
      if (this.vault !== incoming) incoming.dispose();
      throw e;
    }
    if (password !== undefined) {
      // 入力されたのがファイルだけのパスワードなら、マスターパスワードを確かめたことにはしない
      if (master !== "kept") this.masterAt = Date.now();
      // 保管庫を入れ替えたので、登録し直してもらう（ファイルのパスワードになった場合、包んであるのは前の資格情報）
      if (this.quickData) await this.dropQuick();
    }
    return { upgraded, count: this.snapshot.items.length, master: master === "file" ? "file" : "kept" };
  }

  /**
   * 復元では、内容だけを置き換える。マスターパスワードは、いまのものを保ち、やめたパスワードの記録も引き継ぐ。
   * そうしないと、変える前のバックアップや写しに戻したとき、やめたパスワードに戻ってしまう。
   * ファイルの側がいまのパスワードをやめているとき（この端末が、変更をまだ受け取っていない）だけ、ファイルに合わせる。
   */
  private async keepMaster(current: Vault, incoming: Vault): Promise<"same" | "kept" | "file"> {
    const mine = current.copyPasswordHash();
    const theirs = incoming.copyPasswordHash();
    try {
      const same = sameBytes(mine.buffer, theirs.buffer);
      const follow = !same && !(await current.isRetired(theirs)) && (await incoming.isRetired(mine));
      incoming.inheritRetired(current);
      if (same) return "same";
      if (follow) return "file";
      incoming.keepMasterOf(current, await credentialsFromHash(mine));
      return "kept";
    } finally {
      mine.fill(0);
      theirs.fill(0);
    }
  }

  /** 画面はすぐにロックし、進行中の保存が終わってから鍵とデータを消す。 */
  lock(): Promise<void> {
    this.closing ??= this.close().finally(() => (this.closing = null));
    return this.closing;
  }

  private async close(): Promise<void> {
    if (!this.vault || this.snapshot.phase !== "unlocked") return;
    this.set({ phase: "locked", items: EMPTY });
    try {
      await this.settle();
    } finally {
      this.vault?.dispose();
      this.vault = null;
      this.previousHash?.fill(0);
      this.previousHash = null;
      this.releaseTab?.();
      this.releaseTab = null;
    }
  }

  /** 進行中と未保存の書き込みが終わるのを待つ。失敗が続くときは待ち続けない。 */
  private async settle(): Promise<void> {
    for (let i = 0; i < 3 && (this.saving || this.dirty); i++) {
      if (!this.saving) this.persist();
      await this.saving;
    }
  }

  /** この端末のデータをすべて消す。 */
  async eraseDevice(): Promise<void> {
    this.dirty = false;
    await this.saving;
    this.vault?.dispose();
    this.vault = null;
    this.previousHash?.fill(0);
    this.previousHash = null;
    this.masterAt = 0;
    const quick = this.quickData;
    await store.clear();
    this.linkData = null;
    this.note = null;
    this.rev = 0;
    this.publishSync();
    this.setQuick(null);
    if (quick) forgetPasskey(quick.credentialId);
    this.releaseTab?.();
    this.releaseTab = null;
    this.set({ phase: "setup", items: EMPTY, saveState: "saved", savedAt: 0 });
  }

  /* ---------- 項目 ---------- */

  /** ロックした後は、書き込みの完了を待っている間でも中身を渡さない。 */
  private get opened(): Vault | null {
    return this.snapshot.phase === "unlocked" ? this.vault : null;
  }
  detail = (id: string): ItemDetail | null => this.opened?.detail(id) ?? null;
  draft = (id: string): ItemDraft | null => this.opened?.draft(id) ?? null;
  readField = (id: string, key: string): string => this.opened?.readField(id, key) ?? "";

  trash = (): TrashedItem[] => this.opened?.trash() ?? [];
  history = (id: string): HistoryVersion[] => this.opened?.history(id) ?? [];
  readHistoryField = (id: string, at: number, key: string): string =>
    this.opened?.readHistoryField(id, at, key) ?? "";

  saveItem = (id: string | null, draft: ItemDraft): string => this.change((v) => v.save(id, draft));
  setFavorite = (id: string, on: boolean): void => this.change((v) => v.setFavorite(id, on));
  duplicate = (id: string): string => this.change((v) => v.duplicate(id));
  remove = (id: string): void => this.change((v) => v.remove(id));
  restore = (id: string): void => this.change((v) => v.restore(id));
  revert = (id: string, at: number): void => this.change((v) => v.revert(id, at));
  purge = (id?: string): void => this.change((v) => v.purge(id));

  /* ---------- 保存 ---------- */

  /** 保存済みの暗号化ファイルをそのまま返す。未保存の変更があれば書き終わるのを待つ。 */
  async exportFile(): Promise<SizedVault> {
    await this.flush();
    const saved = await store.loadVault();
    if (!saved) throw new VaultError("no-vault");
    return this.sized(saved);
  }
  private sized(saved: StoredVault): SizedVault {
    return { ...saved, inflated: this.sizes.get(saved.rev) ?? this.inflatedSize };
  }

  /** いまの保管庫の、展開後の大きさ。 */
  get inflatedSize(): number {
    return this.vault?.inflatedSize ?? 0;
  }

  retrySave = (): void => this.persist();

  get info(): { format: string; kdf: KdfInfo } | null {
    return this.vault && { format: this.vault.formatVersion, kdf: this.vault.kdf };
  }

  private change<T>(fn: (v: Vault) => T): T {
    const vault = this.opened;
    if (!vault) throw new VaultError("no-vault");
    const result = fn(vault);
    this.dirty = true;
    this.publishItems();
    this.persist();
    return result;
  }

  private publishItems(): void {
    if (this.opened) this.set({ items: this.opened.list() });
  }

  /** 保存は直列に行い、保存中に来た変更は次の1回にまとめる。 */
  private persist(): void {
    if (!this.vault || this.saving || !this.dirty) return;
    this.set({ saveState: "saving" });
    this.saving = (async () => {
      try {
        while (this.dirty && this.vault) {
          this.dirty = false;
          this.set({ savedAt: await this.write(this.vault) });
        }
      } catch {
        this.dirty = true; // 変更はメモリに残っている。再試行できる
      }
      this.saving = null;
      this.publishSync();
      this.set({ saveState: this.dirty ? "error" : "saved" });
    })();
  }

  private async write(vault: Vault, link?: SyncLink): Promise<number> {
    const bytes = await vault.toBytes();
    return this.commit(bytes, vault.inflatedSize, link);
  }

  /** from が null なら、つながりを同時に切る。 */
  private async commit(bytes: ArrayBuffer, inflated: number, from?: SyncLink | null): Promise<number> {
    const savedAt = Date.now();
    const link = from && this.withAccount(from);
    await store.saveVault({ bytes, savedAt, rev: this.rev + 1 }, link, this.note);
    this.rev += 1;
    this.sizes.set(this.rev, inflated);
    this.sizes.delete(this.rev - 3);
    if (link !== undefined) this.linkData = link;
    return savedAt;
  }

  /** 保存と重ならないように、保管庫の差し替えを行う。終わるまで persist は待つ。 */
  private async exclusive(fn: () => Promise<void>): Promise<void> {
    while (this.saving) await this.saving;
    const work = fn();
    this.saving = work.then(
      () => {},
      () => {},
    );
    this.set({ saveState: "saving" });
    try {
      await work;
    } finally {
      this.saving = null;
      this.publishSync();
      if (this.dirty) this.persist();
      else this.set({ saveState: "saved" });
    }
  }

  /* ---------- 同期（進行は SyncController が受け持つ） ---------- */

  get link(): SyncLink | null {
    return this.linkData;
  }

  async setLink(link: Omit<SyncLink, "syncedAt"> | null): Promise<void> {
    const next = link && this.withAccount({ ...link, syncedAt: Date.now() });
    await store.saveLink(next);
    this.linkData = next;
    this.publishSync();
  }

  /** 同じ正本とのつながりを書き直すときは、覚えたアカウントを引き継ぐ。 */
  private withAccount(link: SyncLink): SyncLink {
    const known = this.linkData;
    if (link.account || !known?.account || known.fileId !== link.fileId) return link;
    return { ...link, account: known.account };
  }

  /** 同期できたアカウントを覚える。最終同期時刻は動かさない。 */
  async setAccount(account: string): Promise<void> {
    if (!this.linkData) return;
    this.linkData = { ...this.linkData, account };
    await store.saveLink(this.linkData);
  }

  /** これから正本を、この端末の内容で置き換える。ほかの端末に、置き換えとして伝わるようにする。 */
  markReset(): void {
    if (!this.opened) throw new VaultError("locked");
    this.change((v) => v.markReset());
  }

  get notice(): AbsorbNote | null {
    return this.note;
  }
  /** 利用者が知らせを閉じた。 */
  async clearNotice(): Promise<void> {
    this.note = null;
    await store.saveNotice(null).catch(() => {});
  }
  /**
   * 知らせを出す。まだ閉じていない、より重い知らせは残す（D-38）。
   * 保存は、次の保管庫の書き込みと一緒に行う（commit）。必ずその前に呼ぶこと（D-39）。
   */
  private raiseNotice(note: AbsorbNote): void {
    if (!this.note || NOTICE_WEIGHT[note] >= NOTICE_WEIGHT[this.note]) this.note = note;
  }

  /** 未保存の変更をすべて書き終える。 */
  async flush(): Promise<void> {
    await this.settle();
    if (this.dirty) throw new VaultError("storage");
  }

  /** まだ正本に送っていない内容があれば、その暗号化済みのバイト列を返す。 */
  async unsynced(): Promise<SizedVault | null> {
    await this.flush();
    const saved = await store.loadVault();
    return saved && saved.rev !== this.linkData?.syncedRev ? this.sized(saved) : null;
  }

  /**
   * Drive の正本を手元に取り込む。受け入れ方の表は docs/decisions.md の D-40。
   *  sync: 定期の同期。利用者に確かめずに従うのは、この端末のいまのパスワードを知る人が書いた正本だけ
   *  combine: 統合する / use-drive: 手元を捨てて正本を使う
   * accept は、記録のないパスワードの正本に従ってよいと、利用者が確かめたとき（combine と use-drive だけ）。
   */
  async absorb(
    bytes: ArrayBuffer,
    how: "sync" | "combine" | "use-drive",
    password: string | undefined,
    from: { fileId: string; revision: string },
    { accept = false }: { accept?: boolean } = {},
  ): Promise<void> {
    if (!this.opened) throw new VaultError("locked");
    const remote = await this.openRemote(bytes, password);
    let passwordChanged = false;
    try {
      const { upgraded } = remote.adopt();
      await this.exclusive(async () => {
        const local = this.opened;
        if (!local) throw new VaultError("locked");
        const oldHash = local.copyPasswordHash();
        const newHash = remote.copyPasswordHash();
        try {
          const sameOrigin = local.sharesOrigin(remote);
          const author = await this.authorOf(local, oldHash, remote, newHash);
          if (author === "retired") {
            if (how !== "sync" || !sameOrigin) throw new VaultError("retired-key");
            return await this.resend(local, from);
          }
          if (author === "unknown") {
            if (how === "sync") throw new VaultError("unknown-key");
            if (!accept) throw new VaultError("confirm-key");
          }

          const differs = author !== "same";
          const changed = this.dirty || this.rev !== this.linkData?.syncedRev;
          const now = Date.now();
          // ほかの端末が「この端末の保管庫を使う」で置き換えたか。古い版に残っている印は数えない
          const reset = remote.hasResetUnknownTo(local, this.linkData?.syncedAt ?? 0);
          if (how === "sync" && !sameOrigin && !reset) throw new VaultError("other-vault");

          // 置き換えてよいのは、利用者が選んだとき（この端末で、またはほかの端末で）と、
          // 置き換えても手元の内容を失わないときだけ
          const covered = remote.covers(local);
          const replace = how === "use-drive" || (how === "sync" && !changed && (covered || reset));
          const noticeBefore = this.note;
          const restoreNotice = () => {
            if (this.note) this.note = noticeBefore; // 待っている間に利用者が閉じたなら、閉じたまま
          };
          if (replace) {
            if (how === "use-drive") {
              await store.takeSnapshot();
              this.dirty = false;
            } else if (!covered) {
              await store.takeSnapshot();
              this.raiseNotice("replaced");
            }
            const link = { ...from, syncedRev: this.rev + 1, syncedAt: now };
            // 正本と同じバイト列を、そのまま置く
            const savedAt = await this.commit(bytes, remote.inflatedSize, link).catch((e: unknown) => {
              restoreNotice(); // 置き換えられなかった
              throw e;
            });
            this.set({ savedAt });
            if (!this.dirty) {
              // 資格情報が変わるなら、これまでのパスワードを、やめたものとして残す
              // それより前にやめたものの記録も引き継ぐ
              let record = differs && !(await remote.isRetired(oldHash));
              if (record) await remote.retire(oldHash);
              if (remote.inheritRetired(local)) record = true;
              this.vault = remote;
              local.dispose();
              this.dirty = upgraded || record;
              passwordChanged = differs;
              this.publishItems();
              return;
            }
            restoreNotice(); // 書き込みの間に編集があった。手元に正本を統合する（置き換えてはいないので、知らせない）
          } else {
            await store.takeSnapshot();
            // 未同期の変更があるときは、ふつうの統合なので知らせない
            if (!changed && how === "sync") this.raiseNotice("recovered");
          }
          try {
            if (sameOrigin) local.merge(remote);
            // もとが別なら正本を土台にする。ほかの端末から見て、正本の項目が別物に変わらないようにするため
            else remote.merge(local);
          } catch (e) {
            restoreNotice(); // 統合していない
            throw e;
          }
          if (sameOrigin) {
            if (differs) {
              await local.retire(oldHash);
              local.setCredentials(await credentialsFromHash(newHash));
            }
          } else {
            if (differs) await remote.retire(oldHash);
            this.vault = remote;
            local.dispose();
          }
          passwordChanged = differs;
          this.publishItems();
          this.dirty = false;
          try {
            await this.writeUnsynced(this.vault ?? remote, from);
          } catch (e) {
            this.dirty = true;
            throw e;
          }
        } finally {
          oldHash.fill(0);
          newHash.fill(0);
        }
      });
    } finally {
      if (this.vault !== remote) remote.dispose(); // 途中で失敗しても、復号した正本を残さない
    }
    if (passwordChanged && password !== undefined) this.masterAt = Date.now();
    // 包んであるのは前のマスターパスワードの資格情報なので、登録し直してもらう
    if (passwordChanged && this.quickData) await this.dropQuick();
  }

  /**
   * 正本を書いた人が、どのパスワードを知っていたか。
   *  same: この端末のいまのパスワード / inherited: それをやめて、新しいものに変えた（記録は、いまのパスワードを知らないと作れない）
   *  retired: この端末がやめたパスワード / unknown: どれでもない
   */
  private async authorOf(
    local: Vault,
    oldHash: Uint8Array<ArrayBuffer>,
    remote: Vault,
    newHash: Uint8Array<ArrayBuffer>,
  ): Promise<"same" | "retired" | "inherited" | "unknown"> {
    if (sameBytes(oldHash.buffer, newHash.buffer)) return "same";
    if (await local.isRetired(newHash)) return "retired";
    if (await remote.isRetired(oldHash)) return "inherited";
    return "unknown";
  }

  /**
   * やめたパスワードの正本は、それを知る相手が作ったものかもしれないので、取り込まない。
   * 知らせを出し、この端末の内容を送り直す。置き換えの印は付けない（ほかの端末の変更は、統合で戻る）。
   */
  private async resend(local: Vault, from: { fileId: string; revision: string }): Promise<void> {
    const noticeBefore = this.note;
    this.raiseNotice("old-password");
    this.dirty = false;
    try {
      await this.writeUnsynced(local, from);
    } catch (e) {
      this.dirty = true;
      if (this.note) this.note = noticeBefore; // 次の同期で、もう一度行う
      throw e;
    }
  }

  /** 見た正本の版を覚え、syncedRev を古いままにして、いまの内容が「未同期」になるように書く。続けて送られる。 */
  private async writeUnsynced(vault: Vault, from: { fileId: string; revision: string }): Promise<void> {
    const link = { ...from, syncedRev: -1, syncedAt: this.linkData?.syncedAt ?? Date.now() };
    this.set({ savedAt: await this.write(vault, link) });
  }

  private credentialsFor(password: string | undefined) {
    if (password !== undefined) return credentialsFromPassword(password);
    if (!this.opened) throw new VaultError("locked");
    return credentialsFromHash(this.opened.copyPasswordHash());
  }

  /** いまの資格情報で開く。この端末で変えた直後なら、正本はまだ前のパスワードなので、それも試す。 */
  private async openRemote(bytes: ArrayBuffer, password: string | undefined): Promise<Vault> {
    try {
      return await Vault.open(bytes, await this.credentialsFor(password), "drive");
    } catch (e) {
      const previous = this.previousHash;
      if (password !== undefined || !previous || !(e instanceof VaultError && e.code === "wrong-password"))
        throw e;
      return Vault.open(bytes, await credentialsFromHash(new Uint8Array(previous)), "drive");
    }
  }

  /* ---------- マスターパスワードの変更 ---------- */

  /**
   * マスターパスワードを変える。終わったら、この端末のクイック解錠は登録し直しになる。
   * ほかの端末では、次の同期で新しいパスワードを尋ねる。
   */
  async changeMaster(current: string, next: string): Promise<void> {
    if (checkMasterPassword(next) === "too-short") throw new VaultError("invalid-input");
    const [given, fresh] = await Promise.all([
      credentialsFromPassword(current),
      credentialsFromPassword(next),
    ]);
    await this.exclusive(async () => {
      const vault = this.opened;
      if (!vault) throw new VaultError("locked");
      const hash = vault.copyPasswordHash();
      const matches = sameBytes(hash.buffer, given.passwordHash!.getBinary().slice().buffer);
      wipe(given.passwordHash);
      if (!matches) {
        hash.fill(0);
        wipe(fresh.passwordHash);
        throw new VaultError("wrong-password");
      }
      // やめたパスワードに戻すと、ほかの端末がそれを「やめたもの」として受け取らず、同期がそろわなくなる
      const next = new Uint8Array(fresh.passwordHash!.getBinary());
      const reused = await vault.isRetired(next);
      next.fill(0);
      if (reused) {
        hash.fill(0);
        wipe(fresh.passwordHash);
        throw new VaultError("reused-key");
      }
      await vault.changePassword(fresh);
      this.previousHash?.fill(0);
      this.previousHash = hash;
      this.dirty = false;
      try {
        this.set({ savedAt: await this.write(vault) });
      } catch (e) {
        this.dirty = true; // パスワードはもう変わっている。保存は再試行できる
        throw e;
      }
    });
    this.masterAt = Date.now();
    if (this.quickData) await this.dropQuick();
  }

  /* ---------- 取り込み ---------- */

  /** まとめて登録する。直前の写しを取る。duplicates は、登録済みの項目と重なったときの扱い。 */
  async importItems(
    drafts: readonly ItemDraft[],
    duplicates: "skip" | "both" | "overwrite",
  ): Promise<{ added: number; updated: number; skipped: number }> {
    await this.flush();
    await store.takeSnapshot();
    return this.change((vault) => {
      const find = duplicateFinder(vault.list());
      const tag = importTag();
      const result = { added: 0, updated: 0, skipped: 0 };
      for (const draft of drafts) {
        const id = duplicates === "both" ? undefined : find(draft);
        if (id === undefined) {
          vault.save(null, { ...draft, tags: [...draft.tags, tag] });
          result.added++;
        } else if (duplicates === "skip") result.skipped++;
        else {
          vault.overwrite(id, { ...draft, tags: [...draft.tags, tag] });
          result.updated++;
        }
      }
      return result;
    });
  }

  /* ---------- 写し ---------- */

  listSnapshots = async (): Promise<{ takenAt: number; savedAt: number }[]> =>
    (await store.loadSnapshots()).map(({ takenAt, savedAt }) => ({ takenAt, savedAt }));

  /** 写しの内容に戻す。パスワードが今と違う写しは、password がないと wrong-password になる。 */
  async restoreSnapshot(
    takenAt: number,
    password?: string,
  ): Promise<{ count: number; master: "kept" | "file" }> {
    const found = (await store.loadSnapshots()).find((s) => s.takenAt === takenAt);
    if (!found) throw new VaultError("no-vault");
    return this.importFile(found.bytes, password);
  }

  /** まだ保管庫のない端末に、Drive の正本を置いて開く。 */
  async adoptFirst(
    bytes: ArrayBuffer,
    password: string,
    from: { fileId: string; revision: string },
  ): Promise<void> {
    await this.withTab(async () => {
      if (await store.loadVault()) throw new VaultError("busy");
      const vault = await Vault.open(bytes, await credentialsFromPassword(password), "drive");
      await this.commit(bytes, vault.inflatedSize, {
        ...from,
        syncedRev: this.rev + 1,
        syncedAt: Date.now(),
      });
      this.masterAt = Date.now();
      this.open(vault, { bytes, savedAt: Date.now(), rev: this.rev });
    });
  }

  private publishSync(): void {
    const link = this.linkData;
    this.set({
      sync: link && { pending: this.dirty || this.rev !== link.syncedRev, syncedAt: link.syncedAt },
    });
  }

  /** 保存済みの保管庫を開く。鍵導出が標準より弱ければ、引き上げて保存し直す。 */
  private open(vault: Vault, saved: StoredVault): void {
    const { upgraded } = vault.adopt();
    this.rev = saved.rev;
    this.sizes.set(saved.rev, vault.inflatedSize);
    this.publishSync();
    this.start(vault, saved.savedAt);
    if (upgraded) {
      this.dirty = true;
      this.persist();
    }
  }

  private start(vault: Vault, savedAt: number): void {
    this.vault = vault;
    this.dirty = false;
    this.set({ phase: "unlocked", items: vault.list(), saveState: "saved", savedAt });
  }

  /**
   * 同じ端末で保管庫を開けるタブを1つに限る。2つのタブで編集すると、
   * 後から保存した側が、もう一方の変更を消してしまうため。
   */
  private async withTab(fn: () => Promise<void>): Promise<void> {
    const release = await acquireTab();
    try {
      await fn();
      this.releaseTab = release;
    } catch (e) {
      release();
      throw e;
    }
  }

  private set(patch: Partial<SessionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const fn of this.listeners) fn();
  }
}

function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  const [x, y] = [new Uint8Array(a), new Uint8Array(b)];
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

function acquireTab(): Promise<() => void> {
  if (!globalThis.navigator?.locks) return Promise.resolve(() => {});
  return new Promise((resolve, reject) => {
    navigator.locks
      .request("vault-open", { ifAvailable: true }, (lock) => {
        if (!lock) {
          reject(new VaultError("busy"));
          return;
        }
        return new Promise<void>((release) => resolve(release));
      })
      .catch(reject);
  });
}
