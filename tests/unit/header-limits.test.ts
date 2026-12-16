/**
 * セキュリティレビュー（2026-12-16）S-03 の受け入れテスト。tests/unit/ に置く。
 * 修正前（0.5.0）は、「メモリが 1 GiB を超える」と「上限の内側なら断らない」を除いてすべて失敗する。
 *
 * KDBX のヘッダーは鍵がなくても書ける。Drive のファイルを差し替えられる相手は、
 * 終わらない鍵導出を要求するファイルを置ける。鍵導出を始める前に断ることを確かめる。
 * 実際の鍵導出は動かさない（修正前のコードで実行しても、テストが固まらないようにするため）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/core/vault/argon2", () => ({
  runArgon2: vi.fn(async (req: { length: number }) => new Uint8Array(req.length)),
}));

import { runArgon2 } from "../../src/core/vault/argon2";
import { kdbxweb } from "../../src/core/vault/engine";
import { credentialsFromPassword } from "../../src/core/unlock/master-password";
import { Vault } from "../../src/core/vault/vault";
import { PASSWORD } from "../helpers";

const { ValueType } = kdbxweb.VarDictionary;
const { KdfId } = kdbxweb.Consts;
const MIB = 1024 * 1024;
const creds = () => credentialsFromPassword(PASSWORD);
type Source = "device" | "file" | "drive";
/** 第3引数（出どころ）は修正で加わる */
const open = Vault.open as (b: ArrayBuffer, c: kdbxweb.Credentials, source?: Source) => Promise<Vault>;

/**
 * kdbxweb が実際に鍵導出へ進んだかを見る。進んでも計算はさせない。
 * 試すファイルを作り終えてから呼ぶこと（作るときにも鍵導出が要るため）。
 */
function watchLoad() {
  const aes = vi.spyOn(kdbxweb.KeyEncryptorAes, "encrypt").mockRejectedValue(new Error("stopped"));
  vi.mocked(runArgon2).mockClear();
  return { aes, argon2: vi.mocked(runArgon2) };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(runArgon2).mockClear();
});

/** Argon2id の KDBX4（128 MiB・6回・並列2）。params でヘッダーの値を書き換える（ヘッダーのハッシュも合わせる） */
async function argon2File(params: { M?: number; I?: number; P?: number } = {}): Promise<ArrayBuffer> {
  const db = kdbxweb.Kdbx.create(await creds(), "t");
  db.setKdf(KdfId.Argon2id);
  const p = db.header.kdfParameters!;
  p.set("M", ValueType.UInt64, kdbxweb.Int64.from(128 * MIB));
  p.set("I", ValueType.UInt64, kdbxweb.Int64.from(6));
  p.set("P", ValueType.UInt32, 2);
  const bytes = new Uint8Array(await db.save());
  for (const [key, value] of Object.entries(params)) {
    if (key === "P") setItem(bytes, key, 0x04, 4, BigInt(value));
    else setItem(bytes, key, 0x05, 8, BigInt(value));
  }
  return fixHeaderHash(bytes);
}

/** AES-KDF の KDBX4 */
async function aesFile(rounds: number): Promise<ArrayBuffer> {
  const db = kdbxweb.Kdbx.create(await creds(), "t");
  db.setKdf(KdfId.Aes);
  db.header.kdfParameters!.set("R", ValueType.UInt64, kdbxweb.Int64.from(6000));
  const bytes = new Uint8Array(await db.save());
  setItem(bytes, "R", 0x05, 8, BigInt(rounds));
  return fixHeaderHash(bytes);
}

/** KDBX3（AES-KDF）。回数はヘッダーの項目 6 */
async function kdbx3File(rounds: number): Promise<ArrayBuffer> {
  const db = kdbxweb.Kdbx.create(await creds(), "t");
  db.setVersion(3);
  db.header.keyEncryptionRounds = 6000;
  const bytes = new Uint8Array(await db.save());
  const view = new DataView(bytes.buffer);
  for (let at = 12; at < bytes.length;) {
    const [id, size] = [view.getUint8(at), view.getUint16(at + 1, true)];
    if (id === 6) view.setBigUint64(at + 3, BigInt(rounds), true);
    if (id === 0) break;
    at += 3 + size;
  }
  return bytes.buffer;
}

/** VarDictionary の項目（種類 1バイト、名前の長さ 4バイト、名前、値の長さ 4バイト、値）を探して書き換える */
function setItem(bytes: Uint8Array, key: string, type: number, size: number, value: bigint): void {
  const pattern = [type, 1, 0, 0, 0, key.charCodeAt(0), size, 0, 0, 0];
  const at = bytes.findIndex((_, i) => pattern.every((b, j) => bytes[i + j] === b));
  if (at < 0) throw new Error(`no ${key}`);
  const view = new DataView(bytes.buffer);
  if (size === 8) view.setBigUint64(at + pattern.length, value, true);
  else view.setUint32(at + pattern.length, Number(value), true);
}

/** KDBX4 は、ヘッダーの直後にヘッダーの SHA-256 を置く。鍵は要らないので、相手も合わせられる */
async function fixHeaderHash(bytes: Uint8Array): Promise<ArrayBuffer> {
  const context = new kdbxweb.KdbxContext({ kdbx: new kdbxweb.Kdbx() });
  const end = kdbxweb.KdbxHeader.read(new kdbxweb.BinaryStream(bytes.buffer as ArrayBuffer), context).endPos!;
  const hash = await kdbxweb.CryptoEngine.sha256(bytes.slice(0, end).buffer);
  bytes.set(new Uint8Array(hash), end);
  return bytes.buffer as ArrayBuffer;
}

describe("S-03 鍵導出を始める前に、ヘッダーを確かめる", () => {
  it.each([
    ["反復回数が多すぎる（40億回）", { I: 4_000_000_000 }],
    ["反復回数が上限（1000回）を超える", { M: 1 * MIB, I: 1001 }],
    ["メモリが 1 GiB を超える", { M: 2048 * MIB }],
    ["並列数が多すぎる", { P: 1_000_000 }],
    ["メモリ×反復が上限（16384）を超える", { I: 129 }],
    ["メモリ×反復が上限を大きく超える", { M: 1024 * MIB, I: 64 }],
  ])("Argon2: %s ファイルは、計算せずに断る", async (_, params) => {
    const bytes = await argon2File(params);
    const watch = watchLoad();
    for (const source of ["drive", "file", "device"] as const) {
      await expect(open(bytes, await creds(), source)).rejects.toMatchObject({ code: "unsupported" });
    }
    expect(watch.argon2).not.toHaveBeenCalled();
  });

  it("AES-KDF: 回数が多すぎるファイルは、計算せずに断る", async () => {
    const files = [await aesFile(1e15), await kdbx3File(1e15)];
    const watch = watchLoad();
    for (const bytes of files) {
      await expect(open(bytes, await creds(), "file")).rejects.toMatchObject({ code: "unsupported" });
    }
    expect(watch.aes).not.toHaveBeenCalled();
  });

  it("Drive から届いたファイルは、KDBX4 と Argon2 のものだけを受け付ける", async () => {
    const files = [await aesFile(6000), await kdbx3File(6000)];
    const watch = watchLoad();
    for (const bytes of files) {
      await expect(open(bytes, await creds(), "drive")).rejects.toMatchObject({ code: "unsupported" });
    }
    expect(watch.aes).not.toHaveBeenCalled();
  });

  it("大きすぎるファイルは開かない", async () => {
    const big = new Uint8Array(32 * MIB + 1);
    big.set(new Uint8Array(await argon2File()));
    const watch = watchLoad();
    await expect(open(big.buffer, await creds(), "drive")).rejects.toMatchObject({ code: "too-large" });
    await expect(open(big.buffer, await creds(), "file")).rejects.toMatchObject({ code: "too-large" });
    expect(watch.argon2).not.toHaveBeenCalled();
  });

  it("上限の内側なら断らない（KeePass 系の設定を読み込めること）", async () => {
    // このテストでは鍵導出を偽物にしているので、開けるところまで進めば「断られていない」と分かる
    for (const source of ["drive", "file", "device"] as const) {
      await expect(open(await argon2File(), await creds(), source)).resolves.toBeInstanceOf(Vault);
      await expect(
        open(await argon2File({ M: 1024 * MIB, I: 16, P: 64 }), await creds(), source),
      ).rejects.toMatchObject({ code: "wrong-password" }); // ヘッダーを書き換えたので鍵は合わない。計算には進んでいる
    }
    expect(vi.mocked(runArgon2).mock.calls.at(-1)![0]).toMatchObject({
      memoryKiB: 1024 * 1024,
      iterations: 16,
      parallelism: 64,
    });
    // 利用者が選んだファイルなら、AES-KDF と KDBX3 も読み込む
    const files = [await aesFile(100_000_000), await kdbx3File(100_000_000)];
    const watch = watchLoad();
    for (const bytes of files) {
      await expect(open(bytes, await creds(), "file")).rejects.toMatchObject({ code: "corrupt" });
    }
    expect(watch.aes).toHaveBeenCalledTimes(2);
  });
});
