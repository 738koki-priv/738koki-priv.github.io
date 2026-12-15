/**
 * kdbxweb の初期設定と、鍵導出の設定。（セキュリティレビュー対象）
 * kdbxweb を使う側は必ずこのファイル経由で import する。
 */
import * as kdbxweb from "kdbxweb";
import { VaultError } from "../errors";
import { runArgon2 } from "./argon2";

/**
 * 標準の Argon2 パラメータ。iPhone 実機で、以前の標準（64 MiB・3回）が 0.11 秒だったため、
 * 計算量を4倍にしてある（docs/decisions.md D-02）。値を変えると、既存の保管庫は次の解錠時に移行する。
 */
export const KDF_DEFAULT = { memoryMiB: 128, iterations: 6, parallelism: 2 } as const;
/** 仕様の下限。 */
const KDF_MINIMUM = { memoryMiB: 64, iterations: 2 } as const;
/** 取り込むファイルが要求できるメモリの上限。巨大な値でタブを落とされないようにする。 */
const KDF_MAX_MEMORY_MIB = 1024;

const MIB = 1024 * 1024;
const { ValueType } = kdbxweb.VarDictionary;
const { KdfId } = kdbxweb.Consts;

kdbxweb.CryptoEngine.setArgon2Impl(
  async (password, salt, memory, iterations, length, parallelism, type, version) => {
    if (version !== 0x13) throw new VaultError("unsupported", "argon2 version");
    if (memory > KDF_MAX_MEMORY_MIB * 1024) throw new VaultError("unsupported", "argon2 memory");
    const hash = await runArgon2({
      password: new Uint8Array(password),
      salt: new Uint8Array(salt),
      memoryKiB: memory,
      iterations,
      parallelism,
      length,
      type: type === kdbxweb.CryptoEngine.Argon2TypeArgon2d ? "d" : "id",
    });
    return hash.slice().buffer;
  },
);

/*
 * kdbxweb 2.1.1 の読み込みで値が変わる2点を補正する（docs/decisions.md D-03）。
 *  - parse: 本文のタブ文字まで取り除いてしまう
 *  - getTags: コロンを区切りとみなし、"a:b" を2つのタグに割ってしまう
 * 暗号処理には触れていない。
 */
const xmlUtils = kdbxweb.XmlUtils as {
  -readonly [K in keyof typeof kdbxweb.XmlUtils]: (typeof kdbxweb.XmlUtils)[K];
};

xmlUtils.parse = (xml: string): Document => {
  const doc = new DOMParser().parseFromString(stripIllegalXmlChars(xml), "application/xml");
  if (!doc.documentElement || doc.getElementsByTagName("parsererror").length > 0) {
    throw new kdbxweb.KdbxError(kdbxweb.Consts.ErrorCodes.FileCorrupt, "bad xml");
  }
  return doc;
};

xmlUtils.getTags = (node: Node): string[] =>
  (node.textContent ?? "")
    .split(/[;,]/)
    .map((t) => t.trim())
    .filter(Boolean);

/** XML に書けない文字。1文字でも混ざると、保存したファイルが二度と開けなくなる。 */
export function stripIllegalXmlChars(s: string): string {
  return s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "").toWellFormed();
}

export interface KdfInfo {
  name: "Argon2id" | "Argon2d" | "AES-KDF" | "不明";
  memoryMiB?: number;
  iterations?: number;
  parallelism?: number;
}

export function readKdf(db: kdbxweb.Kdbx): KdfInfo {
  const p = db.header.kdfParameters;
  const uuid = p?.get("$UUID");
  if (!p || !(uuid instanceof ArrayBuffer)) return { name: "AES-KDF" };
  const id = kdbxweb.ByteUtils.bytesToBase64(uuid);
  if (id === KdfId.Aes) return { name: "AES-KDF" };
  const num = (key: string): number => {
    const v = p.get(key);
    return v instanceof kdbxweb.Int64 ? v.value : Number(v ?? 0);
  };
  return {
    name: id === KdfId.Argon2id ? "Argon2id" : id === KdfId.Argon2d ? "Argon2d" : "不明",
    memoryMiB: num("M") / MIB,
    iterations: num("I"),
    parallelism: num("P"),
  };
}

export function applyDefaultKdf(db: kdbxweb.Kdbx): void {
  db.setKdf(KdfId.Argon2id);
  const p = db.header.kdfParameters;
  if (!p) throw new VaultError("corrupt", "no kdf parameters");
  p.set("M", ValueType.UInt64, kdbxweb.Int64.from(KDF_DEFAULT.memoryMiB * MIB));
  p.set("I", ValueType.UInt64, kdbxweb.Int64.from(KDF_DEFAULT.iterations));
  p.set("P", ValueType.UInt32, KDF_DEFAULT.parallelism);
}

/**
 * 形式が古いか、鍵導出が標準より弱ければ、標準に引き上げる。
 * 強さは「メモリ×反復」で比べる。標準以上に強い設定は変えない。
 */
export function upgradeIfWeak(db: kdbxweb.Kdbx): boolean {
  const oldFormat = db.versionMajor < 4;
  if (oldFormat) db.upgrade();
  const { name, memoryMiB = 0, iterations = 0 } = readKdf(db);
  const weak =
    !name.startsWith("Argon2") ||
    memoryMiB < KDF_MINIMUM.memoryMiB ||
    iterations < KDF_MINIMUM.iterations ||
    memoryMiB * iterations < KDF_DEFAULT.memoryMiB * KDF_DEFAULT.iterations;
  if (oldFormat || weak) applyDefaultKdf(db);
  return oldFormat || weak;
}

/** 既定のパラメータで1回導出し、かかった時間（ミリ秒）を返す。設定画面の計測用。 */
export async function measureKdf(): Promise<number> {
  const start = performance.now();
  await runArgon2({
    password: crypto.getRandomValues(new Uint8Array(32)),
    salt: crypto.getRandomValues(new Uint8Array(32)),
    memoryKiB: KDF_DEFAULT.memoryMiB * 1024,
    iterations: KDF_DEFAULT.iterations,
    parallelism: KDF_DEFAULT.parallelism,
    length: 32,
    type: "id",
  });
  return performance.now() - start;
}

export { kdbxweb };
