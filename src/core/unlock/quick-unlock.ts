/**
 * クイック解錠用データの作成と取り出し。（セキュリティレビュー対象）
 *
 * PRF 出力 → HKDF-SHA-256 → AES-256-GCM の鍵 → 保管庫の資格情報（パスワードのハッシュ）を包む。
 * 平文のマスターパスワードは扱わない。
 */
import { VaultError } from "../errors";

const FORMAT_VERSION = 1;
const HKDF_INFO = "vault/quick-unlock/v1";
const DAY = 86_400_000;
const encoder = new TextEncoder();

/** IndexedDB に置く。PRF 出力がなければ、ここから資格情報は取り出せない。 */
export interface QuickUnlockData {
  version: number;
  credentialId: ArrayBuffer;
  prfSalt: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
  createdAt: number;
  /** 最後にマスターパスワードを入力した日時。忘れないよう、一定の日数ごとに入力を求める */
  masterAt: number;
}

async function deriveKey(prf: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", prf, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(HKDF_INFO) },
    material,
    { name: "AES-GCM", length: 256 },
    false, // 取り出せない鍵にする
    ["encrypt", "decrypt"],
  );
}

/** secret と prf は、終わりしだいゼロ埋めする。 */
export async function wrapCredentials(
  secret: Uint8Array<ArrayBuffer>,
  prf: Uint8Array<ArrayBuffer>,
  passkey: { credentialId: ArrayBuffer; prfSalt: Uint8Array<ArrayBuffer> },
  now: number = Date.now(),
): Promise<QuickUnlockData> {
  try {
    const key = await deriveKey(prf);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, secret);
    return { version: FORMAT_VERSION, ...passkey, iv, ciphertext, createdAt: now, masterAt: now };
  } finally {
    secret.fill(0);
    prf.fill(0);
  }
}

/** 復号できなければ quick-broken。prf は終わりしだいゼロ埋めする。 */
export async function unwrapCredentials(
  data: QuickUnlockData,
  prf: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    if (data.version !== FORMAT_VERSION) throw new VaultError("quick-broken");
    const key = await deriveKey(prf);
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.iv }, key, data.ciphertext),
    );
  } catch {
    throw new VaultError("quick-broken");
  } finally {
    prf.fill(0);
  }
}

export function needsMasterPassword(
  data: Pick<QuickUnlockData, "masterAt">,
  everyDays: number,
  now: number = Date.now(),
): boolean {
  return now - data.masterAt >= everyDays * DAY;
}
