/** マスターパスワードの条件と、保管庫の資格情報への変換。（セキュリティレビュー対象） */
import { kdbxweb } from "../vault/engine";

export const MASTER_MIN = 12;
export const MASTER_RECOMMENDED = 16;

export type MasterCheck = "too-short" | "weak" | "ok";

export function checkMasterPassword(password: string): MasterCheck {
  const length = [...password].length;
  if (length < MASTER_MIN) return "too-short";
  return length < MASTER_RECOMMENDED ? "weak" : "ok";
}

/**
 * 資格情報が持つのはパスワードのハッシュだけで、平文は残らない。
 * JavaScript の文字列は消去できないため、呼び出し側は参照をすぐに捨てること。
 */
export async function credentialsFromPassword(password: string): Promise<kdbxweb.Credentials> {
  const value = kdbxweb.ProtectedValue.fromString(password);
  const credentials = new kdbxweb.Credentials(value);
  await credentials.ready;
  wipe(value);
  return credentials;
}

/** クイック解錠で取り出したハッシュから資格情報を作る。hash の所有権を渡すこと（中身は破棄される）。 */
export async function credentialsFromHash(hash: Uint8Array<ArrayBuffer>): Promise<kdbxweb.Credentials> {
  const credentials = new kdbxweb.Credentials(null);
  await credentials.ready;
  credentials.passwordHash = kdbxweb.ProtectedValue.fromBinary(hash.slice().buffer);
  hash.fill(0);
  return credentials;
}

export function wipe(value: kdbxweb.ProtectedValue | undefined): void {
  value?.value.fill(0);
  value?.salt.fill(0);
}
