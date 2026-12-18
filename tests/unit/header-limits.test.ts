/**
 * セキュリティレビュー（2026-12-16）S-03 の受け入れテスト。tests/unit/ に置く。
 * 修正前（0.5.0）は、「メモリが 1 GiB を超える」と「上限の内側なら断らない」を除いてすべて失敗する。
 *
 * KDBX のヘッダーは鍵がなくても書ける。Drive のファイルを差し替えられる相手は、
 * 終わらない鍵導出を要求するファイルを置ける。鍵導出を始める前に断ることを確かめる。
 * 実際の鍵導出は動かさない（修正前のコードで実行しても、テストが固まらないようにするため）。
 */
import { gunzipSync, gzipSync, strFromU8, strToU8 } from "fflate";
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

/**
 * 2回目のレビュー（2026-12-17）F-C の受け入れテスト。
 * 中身を暗号化する直前に差し替えて、有効なパスワードで開ける「小さいのに展開すると巨大な」ファイルを作る。
 */
describe("F-C 展開後の大きさに上限を設ける", () => {
  const LIMIT = 64 * MIB;
  const all = ["drive", "file", "device"] as const;

  /** gzip の末尾にある、展開後の大きさの申告を書き換える */
  const declare = (gz: Uint8Array, size: number): Uint8Array => {
    new DataView(gz.buffer, gz.byteOffset + gz.length - 4).setUint32(0, size, true);
    return gz;
  };

  async function fileWithBody(body: (gz: Uint8Array) => Uint8Array, version: 3 | 4 = 4) {
    const db = kdbxweb.Kdbx.create(await creds(), "t");
    if (version === 3) db.setVersion(3);
    else db.setKdf(KdfId.Argon2id);
    if (version === 3) db.header.keyEncryptionRounds = 1;
    const swap = (data: ArrayBuffer) => body(new Uint8Array(data)).slice().buffer as ArrayBuffer;
    if (version === 3) {
      const blocks = kdbxweb.HashedBlockTransform as { encrypt(d: ArrayBuffer): Promise<ArrayBuffer> };
      const { encrypt } = blocks;
      blocks.encrypt = (d) => encrypt(swap(d));
      return db.save().finally(() => (blocks.encrypt = encrypt));
    }
    const format = kdbxweb.KdbxFormat.prototype as unknown as {
      encryptData(d: ArrayBuffer, k: ArrayBuffer): Promise<ArrayBuffer>;
    };
    const { encryptData } = format;
    format.encryptData = function (d, k) {
      return encryptData.call(this, swap(d), k);
    };
    return db.save().finally(() => (format.encryptData = encryptData));
  }
  async function refused(bytes: ArrayBuffer, sources: readonly Source[]) {
    expect(bytes.byteLength).toBeLessThan(MIB);
    for (const source of sources) {
      await expect(open(bytes, await creds(), source)).rejects.toMatchObject({ code: "too-large" });
    }
  }

  it.each([
    ["申告どおりに巨大", (gz: Uint8Array) => gz],
    ["申告だけが小さい", (gz: Uint8Array) => declare(gz, 10)],
  ])("KDBX4: 展開後が上限を超えるファイルを断る（%s）", async (_, forge) => {
    const bomb = forge(gzipSync(new Uint8Array(LIMIT + 1)));
    await refused(await fileWithBody(() => bomb), all);
  });

  it("KDBX4: 中身は小さくても、巨大だと申告するファイルを断る（申告ぶんの領域が確保されるため）", async () => {
    await refused(await fileWithBody((gz) => declare(gz, 0xffff_ffff)), all);
  });

  it("KDBX3: 展開後が上限を超えるファイルを断る", async () => {
    const bomb = gzipSync(new Uint8Array(LIMIT + 1));
    await refused(await fileWithBody(() => bomb, 3), ["file", "device"]);
  });

  it("XML の中の圧縮された添付も、合計で数える", async () => {
    const half = Buffer.from(gzipSync(new Uint8Array(LIMIT / 2))).toString("base64");
    const binary = (id: number) => `<Binary ID="${id}" Compressed="True">${half}</Binary>`;
    const body = (count: number) => (gz: Uint8Array) => {
      const plain = strFromU8(gunzipSync(gz), true);
      const binaries = Array.from({ length: count }, (_, i) => binary(i)).join("");
      return gzipSync(strToU8(plain.replace("</Meta>", `<Binaries>${binaries}</Binaries></Meta>`), true));
    };
    await expect(open(await fileWithBody(body(1)), await creds(), "file")).resolves.toBeInstanceOf(Vault);
    await refused(await fileWithBody(body(3)), all);
  });

  /** 展開後の大きさを、XML の後ろの空白で増やす */
  const padded = (size: number) => (gz: Uint8Array) => {
    const plain = gunzipSync(gz);
    const out = new Uint8Array(plain.length + size).fill(0x20);
    out.set(plain);
    return gzipSync(out);
  };
  const opens = async (bytes: ArrayBuffer, source: Source) =>
    expect(open(bytes, await creds(), source)).resolves.toBeInstanceOf(Vault);

  it("Drive から届いたものは 8 MiB まで。端末に保存したものと、選んだファイルは 64 MiB まで", async () => {
    const large = await fileWithBody(padded(8 * MIB));
    await refused(large, ["drive"]);
    await opens(large, "file");
    await opens(large, "device");
    await refused(large, ["drive"]); // 前の読み込みの上限を引きずらない
  });

  it("上限の内側なら、続けて開いても断らない", async () => {
    const large = await fileWithBody(padded(40 * MIB));
    const small = await fileWithBody(padded(5 * MIB));
    for (let i = 0; i < 2; i++) {
      await opens(large, "device");
      await opens(small, "drive");
    }
    await opens(await fileWithBody((gz) => gz, 3), "file");
  });
});

/** 3回目のレビュー（2026-12-17）G-5・G-8 の受け入れテスト。 */
describe("G-5・G-8 上限の数え方", () => {
  /** 約 size の大きさの保管庫。gzip で圧縮するか、しないか */
  async function sized(size: number, compress: boolean, version: 3 | 4 = 4): Promise<ArrayBuffer> {
    const db = kdbxweb.Kdbx.create(await creds(), "t");
    if (version === 3) {
      db.setVersion(3);
      db.header.keyEncryptionRounds = 1;
    } else db.setKdf(KdfId.Argon2id);
    const { GZip, None } = kdbxweb.Consts.CompressionAlgorithm;
    db.header.compression = compress ? GZip : None;
    db.createEntry(db.getDefaultGroup()).fields.set("Notes", "x".repeat(size));
    return db.save();
  }
  const opens = async (bytes: ArrayBuffer, source: Source) =>
    expect(open(bytes, await creds(), source)).resolves.toBeDefined();
  const refuses = async (bytes: ArrayBuffer, source: Source) =>
    expect(open(bytes, await creds(), source)).rejects.toMatchObject({
      code: "too-large",
      message: "inflated",
    });

  it("圧縮していない本文にも、Drive の上限が効く", async () => {
    const large = await sized(9 * MIB, false);
    await refuses(large, "drive");
    await opens(large, "file");
    await opens(await sized(5 * MIB, false), "drive");
  });

  it("KDBX3 の圧縮していない本文にも、上限が効く", async () => {
    const { MAX_INFLATED_BYTES } = await import("../../src/core/vault/engine");
    const before = MAX_INFLATED_BYTES.file;
    const bytes = await sized(2 * MIB, false, 3);
    await opens(bytes, "file");
    MAX_INFLATED_BYTES.file = MIB;
    await refuses(bytes, "file").finally(() => (MAX_INFLATED_BYTES.file = before));
  });

  it("上限の違う読み込みが重なっても、取り違えない", async () => {
    const large = await sized(9 * MIB, true);
    for (let i = 0; i < 3; i++) {
      await Promise.all([opens(large, "device"), refuses(large, "drive"), opens(large, "file")]);
    }
  });

  it("モジュールを読み直しても、包みが重ならず、出どころの上限が当たる", async () => {
    const large = await sized(9 * MIB, true);
    for (let i = 0; i < 2; i++) {
      vi.resetModules();
      const fresh = await import("../../src/core/vault/vault");
      const { VaultError: FreshError } = await import("../../src/core/errors");
      await expect(fresh.Vault.open(large, await creds(), "device")).resolves.toBeInstanceOf(fresh.Vault);
      await expect(fresh.Vault.open(large, await creds(), "drive")).rejects.toBeInstanceOf(FreshError);
      await expect(fresh.Vault.open(large, await creds(), "drive")).rejects.toMatchObject({
        code: "too-large",
      });
    }
    await opens(large, "device"); // 先に読み込んだほうも、自分の上限のまま
  });
});
