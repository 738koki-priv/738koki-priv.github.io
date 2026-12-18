export type VaultErrorCode =
  | "wrong-password"
  | "not-kdbx"
  | "corrupt"
  | "unsupported"
  | "too-large"
  /** 展開後の大きさが Drive の上限を超えるので、送らない（D-41） */
  | "too-large-to-send"
  | "retired-key"
  /** 定期の同期で、正本がこの保管庫に記録のないパスワードのものだった（D-40） */
  | "unknown-key"
  /** 定期の同期で、正本が別の保管庫に置き換わっていた（D-29） */
  | "other-vault"
  /** つなぎ直しで、正本が記録のないパスワードのものだった。利用者に確かめてから進める（D-40） */
  | "confirm-key"
  | "reused-key"
  | "busy"
  | "no-vault"
  | "storage"
  | "invalid-input"
  | "locked"
  | "bad-table"
  | "no-header"
  | "no-rows"
  | "quick-cancelled"
  | "quick-unsupported"
  | "quick-broken";

/** 画面に出す文言は code から決める。message に機密値を入れないこと。 */
export class VaultError extends Error {
  constructor(
    readonly code: VaultErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = "VaultError";
  }
}

/** too-large のうち、ファイルではなく、展開した中身が上限を超えたもの。画面の文言を分けるために使う */
export const INFLATED = "inflated";
export const isInflated = (e: unknown): boolean =>
  e instanceof VaultError && e.code === "too-large" && e.message === INFLATED;
