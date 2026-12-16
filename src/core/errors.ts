export type VaultErrorCode =
  | "wrong-password"
  | "not-kdbx"
  | "corrupt"
  | "unsupported"
  | "too-large"
  | "retired-key"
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
