import { describe, expect, it } from "vitest";
import { credentialsFromHash, credentialsFromPassword } from "../../src/core/unlock/master-password";
import { kdbxweb } from "../../src/core/vault/engine";
import { ITEM_TYPES } from "../../src/core/vault/schema";
import { matches } from "../../src/core/vault/search";
import { HISTORY_MAX, Vault } from "../../src/core/vault/vault";
import { PASSWORD, draft, newVault, reopen } from "../helpers";

const raw = (v: Vault) => (v as unknown as { db: kdbxweb.Kdbx }).db;
const entry = (v: Vault, i = 0) => raw(v).getDefaultGroup().entries[i]!;

describe("ファイルの設定", () => {
  it("KDBX4・Argon2id・ごみ箱有効・履歴10件で作る", async () => {
    const v = await reopen(await newVault());
    expect(v.formatVersion).toBe("KDBX 4.0");
    expect(v.kdf).toEqual({ name: "Argon2id", memoryMiB: 128, iterations: 6, parallelism: 2 });
    expect(raw(v).meta.recycleBinEnabled).toBe(true);
    expect(raw(v).meta.historyMaxItems).toBe(10);
  });

  it("パスワードが違えば wrong-password になる", async () => {
    await expect(reopen(await newVault(), "wrong password!!")).rejects.toMatchObject({
      code: "wrong-password",
    });
  });

  it("KDBX でないファイルと壊れたファイルを区別する", async () => {
    const creds = await credentialsFromPassword(PASSWORD);
    await expect(
      Vault.open(new TextEncoder().encode("name,url\na,b,c,d,e").buffer, creds),
    ).rejects.toMatchObject({
      code: "not-kdbx",
    });
    const bytes = await (await newVault()).toBytes();
    await expect(
      Vault.open(bytes.slice(0, bytes.byteLength - 40), await credentialsFromPassword(PASSWORD)),
    ).rejects.toMatchObject({ code: "corrupt" });
  });

  it("弱い鍵導出と KDBX3 は取り込み時に引き上げ、強い設定は変えない", async () => {
    const weak = await newVault();
    raw(weak).setVersion(3);
    const opened = await reopen(weak);
    expect(opened.adopt().upgraded).toBe(true);
    expect((await reopen(opened)).kdf.name).toBe("Argon2id");

    const setKdf = (v: Vault, m: number, i: number) => {
      const { ValueType } = kdbxweb.VarDictionary;
      const p = raw(v).header.kdfParameters!;
      p.set("M", ValueType.UInt64, kdbxweb.Int64.from(m * 1024 * 1024));
      p.set("I", ValueType.UInt64, kdbxweb.Int64.from(i));
    };
    const v = await newVault();
    setKdf(v, 64, 3); // M1 の標準
    expect(v.adopt().upgraded).toBe(true);
    expect(v.kdf).toMatchObject({ memoryMiB: 128, iterations: 6 });
    setKdf(v, 64, 20); // KeePassXC でよくある設定。計算量は標準より多い
    expect(v.adopt().upgraded).toBe(false);
    expect(v.kdf).toMatchObject({ memoryMiB: 64, iterations: 20 });
  });

  it("パスワードのハッシュだけから資格情報を復元できる", async () => {
    const hash = (await credentialsFromPassword(PASSWORD)).passwordHash!.getBinary();
    const creds = await credentialsFromHash(new Uint8Array(hash));
    await expect(Vault.open(await (await newVault()).toBytes(), creds)).resolves.toBeInstanceOf(Vault);
  });
});

describe("タイプ別項目と KDBX の相互変換", () => {
  it.each(ITEM_TYPES.map((t) => [t.id, t] as const))("%s の全フィールドが往復する", async (_, type) => {
    const v = await newVault();
    const values = Object.fromEntries(type.fields.map((f) => [f.key, `値 ${f.key} <&>"' 🔑\n2行目\tタブ`]));
    const id = v.save(
      null,
      draft({ type: type.id, title: "見出し", values, tags: ["仕事"], favorite: true }),
    );
    const r = await reopen(v);
    expect(r.draft(id)).toEqual({
      type: type.id,
      title: "見出し",
      tags: ["仕事"],
      favorite: true,
      values,
      extras: [],
    });
    for (const f of type.fields) {
      expect(entry(r).fields.get(f.key) instanceof kdbxweb.ProtectedValue, f.key).toBe(!!f.protected);
    }
    expect(entry(r).fields.get("ItemType")).toBe(type.id);
  });

  it("ItemType のない項目は login とみなし、編集しても ItemType を足さない", async () => {
    const v = await newVault();
    const id = v.save(null, draft());
    entry(v).fields.delete("ItemType");
    expect(v.detail(id)?.type).toBe("login");
    v.save(id, { ...v.draft(id)!, title: "変更" });
    expect(entry(v).fields.has("ItemType")).toBe(false);
  });

  it("任意項目・未知のフィールド・添付を失わない", async () => {
    const v = await newVault();
    const id = v.save(null, draft({ extras: [{ key: "秘密の質問", value: "答え", protected: true }] }));
    entry(v).fields.set("KPEX_UNKNOWN", "{}");
    entry(v).binaries.set("a.txt", await raw(v).createBinary(new TextEncoder().encode("添付").buffer));
    const r = await reopen(v);
    r.save(id, { ...r.draft(id)!, title: "変更" });
    const d = (await reopen(r)).detail(id)!;
    expect(d.extras.map((f) => [f.key, f.protected, f.value])).toEqual([
      ["秘密の質問", true, null],
      ["KPEX_UNKNOWN", false, "{}"],
    ]);
    expect(d.attachments).toEqual(["a.txt"]);
  });

  it("タイプを変えてもフィールドを保持する", async () => {
    const v = await newVault();
    const id = v.save(null, draft({ type: "card", values: { CardNumber: "4111", Expiry: "01/30" } }));
    const d = v.draft(id)!;
    v.save(id, {
      ...d,
      type: "note",
      values: {},
      extras: Object.entries(d.values)
        .filter(([, value]) => value)
        .map(([key, value]) => ({ key, value, protected: false })),
    });
    expect(v.detail(id)!.extras.map((f) => [f.key, f.label, f.protected])).toEqual([
      ["CardNumber", "カード番号", true],
      ["Expiry", "有効期限", false],
    ]);
  });

  it("名前の重複した任意項目と、空のタイトルを拒む", async () => {
    const v = await newVault();
    const dup = { key: "UserName", value: "x", protected: false };
    expect(() => v.save(null, draft({ extras: [dup] }))).toThrow();
    expect(() => v.save(null, draft({ title: "  " }))).toThrow();
    expect(v.list()).toHaveLength(0);
  });

  it("XML に書けない文字が混ざっても、保存したファイルを開ける", async () => {
    const v = await newVault();
    const id = v.save(null, draft({ title: "a\u0000b￾\uD800c", values: { Notes: "x\u000By" } }));
    expect((await reopen(v)).detail(id)).toMatchObject({ title: "ab�c" });
  });

  it("コロンを含むタグを割らない", async () => {
    const v = await newVault();
    const id = v.save(null, draft({ tags: ["env:prod", "a,b"] }));
    expect((await reopen(v)).detail(id)!.tags).toEqual(["env:prod", "a b"]);
  });
});

describe("編集・消去", () => {
  it("変更前の内容を履歴に残し、10件で頭打ちにする", async () => {
    const v = await newVault();
    const id = v.save(null, draft({ values: { Password: "p0" } }));
    for (let i = 1; i <= HISTORY_MAX + 3; i++) v.save(id, { ...v.draft(id)!, values: { Password: `p${i}` } });
    const { history } = entry(await reopen(v));
    expect(history).toHaveLength(HISTORY_MAX);
    expect((history.at(-1)!.fields.get("Password") as kdbxweb.ProtectedValue).getText()).toBe("p12");
  });

  it("変更がなければ履歴も更新日時も動かさない", async () => {
    const v = await newVault();
    const id = v.save(null, draft({ tags: ["x"], values: { Password: "p" } }));
    v.save(id, v.draft(id)!);
    expect(entry(v).history).toHaveLength(0);
  });

  it("消去はごみ箱への移動で、元のグループへ戻せる", async () => {
    const v = await newVault();
    const group = raw(v).createGroup(raw(v).getDefaultGroup(), "仕事");
    const id = v.save(null, draft());
    raw(v).move(entry(v), group);
    expect(v.detail(id)!.groupPath).toBe("仕事");
    v.remove(id);
    expect(v.list()).toHaveLength(0);
    expect(v.detail(id)).toBeNull();
    expect(raw(v).deletedObjects).toHaveLength(0);
    v.restore(id);
    expect(v.detail(id)!.groupPath).toBe("仕事");
  });

  it("ごみ箱が無効なファイルでも、消去で完全に消さない", async () => {
    const v = await newVault();
    raw(v).meta.recycleBinEnabled = false;
    const id = v.save(null, draft());
    v.remove(id);
    v.restore(id);
    expect(v.list()).toHaveLength(1);
  });

  it("複製は別の項目になり、履歴を引き継がない", async () => {
    const v = await newVault();
    const id = v.save(null, draft({ values: { Password: "p" } }));
    v.save(id, { ...v.draft(id)!, values: { Password: "q" } });
    const copy = v.duplicate(id);
    expect(copy).not.toBe(id);
    expect(v.readField(copy, "Password")).toBe("q");
    expect(entry(v, 1).history).toHaveLength(0);
    v.save(copy, { ...v.draft(copy)!, values: { Password: "r" } });
    expect(v.readField(id, "Password")).toBe("q");
  });

  it("dispose で資格情報と保護フィールドをゼロ埋めする", async () => {
    const v = await newVault();
    v.save(null, draft({ values: { Password: "p@ss" } }));
    const pw = entry(v).fields.get("Password") as kdbxweb.ProtectedValue;
    const hash = raw(v).credentials.passwordHash!;
    v.dispose();
    for (const x of [pw, hash]) expect([...x.value, ...x.salt].every((b) => b === 0)).toBe(true);
  });
});

describe("検索", () => {
  it("全角半角・大小文字を区別せず、保護フィールドは対象にしない", async () => {
    const v = await newVault();
    v.save(
      null,
      draft({
        title: "ＧｉｔＨｕｂ カタカナ",
        values: { Password: "secretpw", otp: "otpauth://totp/x?secret=ABC", UserName: "Foo@example.com" },
        tags: ["開発"],
        extras: [
          { key: "部署", value: "Plant", protected: false },
          { key: "質問", value: "himitsu", protected: true },
        ],
      }),
    );
    const { searchText } = v.list()[0]!;
    for (const q of ["github", "ｶﾀｶﾅ", "FOO@", "開発", "plant", "github 開発"])
      expect(matches(searchText, q), q).toBe(true);
    for (const q of ["secretpw", "otpauth", "himitsu", "login", "github なし"])
      expect(matches(searchText, q), q).toBe(false);
  });
});
