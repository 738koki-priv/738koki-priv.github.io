/**
 * ロック中の自動の再接続（D-36）。画面を出さない認可（prompt=none）のために、画面全体を Google に移す。
 *
 * - 保管庫を開いている間と、開こうとしている間は、決して移らない
 * - 出発の前に「止めている」を保存し、トークンを受け取れたときだけ外す。
 *   戻ってこなかった、または失敗したら、利用者が手動でつなぎ直すまで、二度と自動では試みない
 */
import type { Session, SessionSnapshot } from "../session/session";
import { store } from "../storage/store";

export const RECONNECT_INTERVAL_MS = 5 * 60_000;

export interface ReconnectConditions {
  phase: SessionSnapshot["phase"];
  /** Drive とつながっている（正本を決めてある） */
  linked: boolean;
  hasToken: boolean;
  /** 設定「ロック中に自動でつなぎ直す」 */
  enabled: boolean;
  halted: boolean;
  online: boolean;
  visible: boolean;
  /** ロック画面で入力しているか、開こうとしている */
  held: boolean;
  /** 前に試みた時刻。なければ 0 */
  lastTriedAt: number;
  now: number;
}

/** 自動でつなぎ直してよいか。ひとつでも欠けたら試みない。 */
export function shouldReconnect(c: ReconnectConditions): boolean {
  return (
    c.phase === "locked" &&
    c.linked &&
    !c.hasToken &&
    c.enabled &&
    !c.halted &&
    c.online &&
    c.visible &&
    !c.held &&
    // 時計が戻されていたら、間隔を確かめられないので試みてよい（halted が繰り返しを止める）
    !(c.now >= c.lastTriedAt && c.now - c.lastTriedAt < RECONNECT_INTERVAL_MS)
  );
}

/** ブラウザに頼る部分。テストでは差し替える。 */
export interface ReconnectEnv {
  hasToken(): boolean;
  online(): boolean;
  visible(): boolean;
  lastTriedAt(): number;
  markTried(at: number): void;
  /** 画面全体を認可ページに移し始める */
  depart(account: string | undefined): void;
  /** 始めた移動を取りやめる */
  cancel(): void;
}

export class SilentReconnect {
  private held = false;
  private departing = false;
  private checking = false;

  constructor(
    private readonly session: Session,
    private readonly env: ReconnectEnv,
  ) {
    let before = session.getSnapshot().phase;
    session.subscribe(() => {
      const { phase } = session.getSnapshot();
      const locked = before === "unlocked" && phase === "locked";
      before = phase;
      if (phase === "unlocked") this.stop(); // 移り始めた後に開いたら、取りやめる
      // 書き込みと鍵の片付けが終わってから試みる
      if (locked) queueMicrotask(() => void session.lock().then(() => this.attempt()));
    });
  }

  /** ロック画面で入力しているか、開こうとしている間は true にする。移り始めていたら取りやめる。 */
  hold(on: boolean): void {
    this.held = on;
    if (on) this.stop();
  }

  /** 条件がそろっていれば、認可ページに移り始めて true を返す。 */
  async attempt(): Promise<boolean> {
    if (this.checking || this.departing) return false;
    this.checking = true;
    try {
      const [settings, link, halted] = await Promise.all([
        store.loadSettings(),
        store.loadLink(),
        store.loadReconnectHalted(),
      ]);
      const ready = () => {
        // 起動の直後（読み込み前）は、つながりがあれば、保管庫がありロックしている
        const { phase } = this.session.getSnapshot();
        return shouldReconnect({
          phase: phase === "loading" && link ? "locked" : phase,
          linked: !!link && (phase === "loading" || !!this.session.link),
          enabled: settings.autoReconnect,
          halted,
          held: this.held,
          hasToken: this.env.hasToken(),
          online: this.env.online(),
          visible: this.env.visible(),
          lastTriedAt: this.env.lastTriedAt(),
          now: Date.now(),
        });
      };
      if (!ready()) return false;
      await store.saveReconnectHalted(true);
      if (!ready()) {
        await store.saveReconnectHalted(false); // 書いている間に、利用者が操作を始めた
        return false;
      }
      this.env.markTried(Date.now());
      this.departing = true;
      this.env.depart(link?.account);
      return true;
    } catch {
      return false; // 保存できない端末では、繰り返しを止められないので試みない
    } finally {
      this.checking = false;
    }
  }

  private stop(): void {
    if (!this.departing) return;
    this.departing = false;
    this.env.cancel();
    void store.saveReconnectHalted(false).catch(() => {}); // 失敗したわけではないので、次はまた試みる
  }
}
