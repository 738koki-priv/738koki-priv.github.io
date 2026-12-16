import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VaultError } from "../../src/core/errors";
import { Session } from "../../src/core/session/session";
import { store } from "../../src/core/storage/store";
import * as passkey from "../../src/core/unlock/passkey";
import { needsMasterPassword, unwrapCredentials, wrapCredentials } from "../../src/core/unlock/quick-unlock";
import { KDF_DEFAULT, kdbxweb } from "../../src/core/vault/engine";
import { PASSWORD, draft, newVault } from "../helpers";

const bytes = (fill: number, n = 32) => new Uint8Array(n).fill(fill);

describe("資格情報の包みと取り出し", () => {
  const key = { credentialId: bytes(9, 16).buffer, prfSalt: bytes(8) };

  it("同じ PRF 出力でだけ取り出せる", async () => {
    const data = await wrapCredentials(bytes(1), bytes(2), key);
    expect(await unwrapCredentials(data, bytes(2))).toEqual(bytes(1));
    await expect(unwrapCredentials(data, bytes(3))).rejects.toMatchObject({ code: "quick-broken" });
  });

  it("改ざんと、知らない形式バージョンを拒む", async () => {
    const data = await wrapCredentials(bytes(1), bytes(2), key);
    const tampered = new Uint8Array(data.ciphertext.slice(0));
    tampered[0]! ^= 1;
    await expect(unwrapCredentials({ ...data, ciphertext: tampered.buffer }, bytes(2))).rejects.toMatchObject(
      { code: "quick-broken" },
    );
    await expect(unwrapCredentials({ ...data, version: 2 }, bytes(2))).rejects.toMatchObject({
      code: "quick-broken",
    });
  });

  it("毎回違う IV を使い、入力をゼロ埋めし、平文を残さない", async () => {
    const [secret, prf] = [bytes(1), bytes(2)];
    const a = await wrapCredentials(secret, prf, key);
    const b = await wrapCredentials(bytes(1), bytes(2), key);
    expect(a.iv).toHaveLength(12);
    expect(a.iv).not.toEqual(b.iv);
    expect([...secret, ...prf].every((x) => x === 0)).toBe(true);
    expect(new Uint8Array(a.ciphertext)).toHaveLength(32 + 16);
  });

  it("マスターパスワードを求める日数を判定する", async () => {
    const data = await wrapCredentials(bytes(1), bytes(2), key, 0);
    const day = 86_400_000;
    expect(needsMasterPassword(data, 30, 30 * day - 1)).toBe(false);
    expect(needsMasterPassword(data, 30, 30 * day)).toBe(true);
  });
});

describe("Session のクイック解錠", () => {
  let n = 0;
  const outputs = new Map<string, number>();
  const idKey = (id: ArrayBuffer) => new Uint8Array(id).join();
  const create = vi.spyOn(passkey, "createPasskey");
  const evaluate = vi.spyOn(passkey, "evaluatePrf");
  const forget = vi.spyOn(passkey, "forgetPasskey");

  beforeEach(async () => {
    await store.clear();
    outputs.clear();
    create.mockImplementation(async () => {
      const credentialId = bytes(++n, 16).buffer;
      outputs.set(idKey(credentialId), n);
      return { credentialId, prf: bytes(n) };
    });
    evaluate.mockImplementation(async (id) => bytes(outputs.get(idKey(id)) ?? 0));
    forget.mockImplementation(() => {});
  });
  afterEach(() => void vi.clearAllMocks());

  const ready = async () => {
    const s = new Session();
    await s.boot();
    await s.create(PASSWORD);
    expect(await s.registerQuick("テスト")).toBeNull();
    return s;
  };

  it("登録して開ける。再読み込みの後も開ける", async () => {
    const s = await ready();
    s.saveItem(null, draft({ title: "A" }));
    await s.lock();
    await s.unlockQuick();
    expect(s.getSnapshot()).toMatchObject({ phase: "unlocked", items: [{ title: "A" }] });
    await s.lock();
    const t = new Session();
    await t.boot();
    await t.unlockQuick();
    expect(t.getSnapshot().phase).toBe("unlocked");
    await t.lock();
  });

  it("ロック中や未登録では登録も解錠もできない", async () => {
    const s = new Session();
    await s.boot();
    await expect(s.registerQuick("x")).rejects.toMatchObject({ code: "no-vault" });
    await expect(s.unlockQuick()).rejects.toThrow();
  });

  it("作成時に PRF が返らず、続きの認証も取り消されたら、もう一度の操作で完了できる", async () => {
    const s = new Session();
    await s.create(PASSWORD);
    create.mockImplementationOnce(async () => {
      outputs.set(idKey(bytes(200, 16).buffer), 200);
      return { credentialId: bytes(200, 16).buffer, prf: null };
    });
    evaluate.mockRejectedValueOnce(new VaultError("quick-cancelled"));
    const pending = await s.registerQuick("x");
    expect(s.getSnapshot().quick).toBeNull();
    await s.finishQuick(pending!);
    expect(s.getSnapshot().quick).not.toBeNull();
    s.cancelQuick(pending!); // 登録が済んだ後の片付けで、使うパスキーを消さない
    expect(forget).not.toHaveBeenCalled();
    s.cancelQuick({ ...pending!, credentialId: bytes(201, 16).buffer });
    expect(forget).toHaveBeenCalledOnce();
    await s.lock();
  });

  it("3回続けて失敗したら止め、マスターパスワードで開くと戻る", async () => {
    const s = await ready();
    await s.lock();
    evaluate.mockRejectedValue(new VaultError("quick-cancelled"));
    for (const blocked of [false, false, true]) {
      await expect(s.unlockQuick()).rejects.toMatchObject({ code: "quick-cancelled" });
      expect(s.getSnapshot().quickBlocked).toBe(blocked);
    }
    await expect(s.unlockQuick()).rejects.toThrow();
    expect(evaluate).toHaveBeenCalledTimes(3);
    await s.unlock(PASSWORD);
    expect(s.getSnapshot()).toMatchObject({ quickBlocked: false });
    expect(s.getSnapshot().quick).not.toBeNull();
    await s.lock();
  });

  it("PRF 出力が変わったら登録を捨て、マスターパスワードで復旧できる", async () => {
    const s = await ready();
    await s.lock();
    evaluate.mockResolvedValueOnce(bytes(77));
    await expect(s.unlockQuick()).rejects.toMatchObject({ code: "quick-broken" });
    expect(s.getSnapshot()).toMatchObject({ phase: "locked", quick: null });
    expect(await store.loadQuick()).toBeUndefined();
    expect(forget).toHaveBeenCalledOnce();
    await s.unlock(PASSWORD);
    await s.lock();
  });

  it("クイック解錠用データが消えても、マスターパスワードで復旧できる", async () => {
    const s = await ready();
    await s.lock();
    await store.deleteQuick();
    await expect(s.unlockQuick()).rejects.toMatchObject({ code: "quick-broken" });
    await s.unlock(PASSWORD);
    expect(s.getSnapshot()).toMatchObject({ phase: "unlocked", quick: null });
    await s.lock();
  });

  it("保管庫を置き換えたら、前の登録を捨てる", async () => {
    const s = await ready();
    await s.importFile(await (await newVault()).toBytes(), PASSWORD);
    expect(s.getSnapshot().quick).toBeNull();
    await s.lock();
  });

  it("登録し直すと前のパスキーを片付け、マスターパスワードの日時は進めない", async () => {
    const s = await ready();
    const before = s.getSnapshot().quick!.masterAt;
    await new Promise((r) => setTimeout(r, 5));
    await s.registerQuick("x");
    expect(forget).toHaveBeenCalledOnce();
    expect(s.getSnapshot().quick!.masterAt).toBe(before);
    await s.lock();
    await s.unlockQuick();
    expect(s.getSnapshot().quick!.masterAt).toBe(before);
    await s.lock();
  });

  it("弱い鍵導出の保管庫は、次の解錠で標準に移行する", async () => {
    const s = await ready();
    await s.lock();
    const v = await newVault();
    const db = (v as unknown as { db: kdbxweb.Kdbx }).db;
    db.header.kdfParameters!.set("I", kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(2));
    await store.saveVault({ bytes: await v.toBytes(), savedAt: 1, rev: 1 });
    await s.unlockQuick();
    expect(s.info!.kdf.iterations).toBe(KDF_DEFAULT.iterations);
    await s.lock();
    await s.unlockQuick();
    expect(s.getSnapshot().savedAt).toBeGreaterThan(1);
    await s.lock();
  });
});
