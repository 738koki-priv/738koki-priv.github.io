export type VaultErrorCode =
  | "wrong-password"
  | "not-kdbx"
  | "corrupt"
  | "unsupported"
  | "busy"
  | "no-vault"
  | "storage"
  | "invalid-input";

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
