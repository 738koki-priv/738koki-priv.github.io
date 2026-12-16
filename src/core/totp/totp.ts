/** 時刻によるワンタイムパスワード（RFC 6238）。 */

export interface Totp {
  secret: Uint8Array<ArrayBuffer>;
  algorithm: "SHA-1" | "SHA-256" | "SHA-512";
  digits: 6 | 8;
  period: number;
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function decodeBase32(input: string): Uint8Array<ArrayBuffer> | null {
  const s = input.toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "");
  if (!s || /[^A-Z2-7]/.test(s)) return null;
  const out = new Uint8Array(Math.floor((s.length * 5) / 8));
  let [buffer, bits, at] = [0, 0, 0];
  for (const c of s) {
    buffer = ((buffer << 5) | BASE32.indexOf(c)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (buffer >> bits) & 0xff;
    }
  }
  return out.length ? out : null;
}

/** otpauth:// URI を読む。対応していないもの（回数方式、Steam など）は null。 */
export function parseOtpauth(uri: string): Totp | null {
  let url: URL;
  try {
    url = new URL(uri.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "otpauth:" || !/^otpauth:\/\/totp(\/|\?|$)/i.test(uri.trim())) return null;
  const p = url.searchParams;
  const secret = decodeBase32(p.get("secret") ?? "");
  const algorithm = {
    SHA1: "SHA-1",
    SHA256: "SHA-256",
    SHA512: "SHA-512",
  }[(p.get("algorithm") ?? "SHA1").toUpperCase().replace("-", "")] as Totp["algorithm"] | undefined;
  const digits = Number(p.get("digits") ?? 6);
  const period = Number(p.get("period") ?? 30);
  if (!secret || !algorithm || (digits !== 6 && digits !== 8) || p.has("encoder")) return null;
  if (!Number.isInteger(period) || period < 1 || period > 3600) return null;
  return { secret, algorithm, digits, period };
}

/**
 * 入力を otpauth:// URI にそろえる。Base32 の秘密鍵だけでも受け付ける。読めなければ null。
 * 保存は必ず URI で行う（KeePassXC と同じ流儀）。
 */
export function toOtpauth(input: string, title: string, account: string): string | null {
  const value = input.trim();
  if (/^otpauth:/i.test(value)) return parseOtpauth(value) ? value : null;
  if (!decodeBase32(value)) return null;
  const issuer = title.replaceAll(":", " ").trim() || "保管庫";
  const label = encodeURIComponent(account ? `${issuer}:${account}` : issuer);
  const secret = value.toUpperCase().replace(/[\s=-]/g, "");
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;
}

export async function totpCode(t: Totp, now: number = Date.now()): Promise<string> {
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(Math.floor(now / 1000 / t.period)));
  const key = await crypto.subtle.importKey("raw", t.secret, { name: "HMAC", hash: t.algorithm }, false, [
    "sign",
  ]);
  const mac = new DataView(await crypto.subtle.sign("HMAC", key, counter.buffer));
  const offset = mac.getUint8(mac.byteLength - 1) & 0xf;
  const value = (mac.getUint32(offset) & 0x7fffffff) % 10 ** t.digits;
  return String(value).padStart(t.digits, "0");
}

export const secondsLeft = (t: Totp, now: number = Date.now()): number =>
  t.period - (Math.floor(now / 1000) % t.period);
