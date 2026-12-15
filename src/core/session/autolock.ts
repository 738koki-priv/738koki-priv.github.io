export interface LockLimits {
  idleMs: number;
  backgroundMs: number;
}

/**
 * 自動ロックの判定。背面ではタイマーが止まることがあるため、
 * タイマーだけに頼らず、前面に戻った時点でも経過時間を見て判定する。
 */
export class AutoLock {
  private lastActivity: number;
  private hiddenAt: number | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private limits: LockLimits,
    private readonly onLock: () => void,
    private readonly now: () => number = Date.now,
  ) {
    this.lastActivity = now();
    this.schedule();
  }

  setLimits(limits: LockLimits): void {
    this.limits = limits;
    this.schedule();
  }

  /** 利用者の操作があった。期限を過ぎていたら、操作を受け付けずにロックする。 */
  activity(): void {
    if (this.check()) return;
    this.lastActivity = this.now();
  }

  hidden(): void {
    this.hiddenAt ??= this.now();
    this.schedule();
  }

  visible(): void {
    if (this.check()) return;
    this.hiddenAt = null;
    this.schedule();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  private deadline(): number {
    const idle = this.lastActivity + this.limits.idleMs;
    return this.hiddenAt === null ? idle : Math.min(idle, this.hiddenAt + this.limits.backgroundMs);
  }

  private check(): boolean {
    if (this.now() < this.deadline()) return false;
    this.stop();
    this.onLock();
    return true;
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => {
        if (!this.check()) this.schedule();
      },
      Math.max(0, this.deadline() - this.now()),
    );
  }
}
