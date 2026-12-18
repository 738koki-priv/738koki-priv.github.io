/**
 * セキュリティレビュー（2026-12-16）S-01・S-02・S-03・S-07 の受け入れテスト。tests/unit/ に置く。
 * 修正前（0.5.0）は、「修正前から通る」と書いた2件を除いてすべて失敗する。
 *
 * 想定する相手は「前のマスターパスワード」と「Drive のファイルへの書き込み」を持つ。
 * いまのマスターパスワードは知らない。
 */
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncController as Controller } from "../../src/core/sync/controller";
import type { Session as SessionType } from "../../src/core/session/session";
import { FakeDrive } from "../fake-drive";
import { PASSWORD, draft } from "../helpers";

const NEW = "a brand new master password 2026";
const TOKEN = () => ({ value: "token-1", expiresAt: Date.now() + 3_600_000 });
let drive: FakeDrive;

interface Device {
  session: SessionType;
  sync: Controller;
  titles(): string[];
  /** 保存も同期も終わり、Drive と同じ内容になるのを待つ */
  settled(): Promise<void>;
  /** 同期が止まるのを待つ（尋ねている、失敗した、も含む） */
  quiet(): Promise<void>;
}

async function device(): Promise<Device> {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  const { Session } = await import("../../src/core/session/session");
  const { SyncController } = await import("../../src/core/sync/controller");
  const { store } = await import("../../src/core/storage/store");
  await store.loadVault();
  const session = new Session();
  await session.boot();
  const sync = new SyncController(session, [1, 1]);
  return {
    session,
    sync,
    titles: () =>
      session
        .getSnapshot()
        .items.map((i) => i.title)
        .sort(),
    settled: () =>
      vi.waitFor(
        () => {
          const s = session.getSnapshot();
          expect(s.saveState).toBe("saved");
          expect(s.sync?.pending).toBe(false);
          expect(sync.getSnapshot().status).toBe("idle");
        },
        { timeout: 20_000, interval: 10 },
      ),
    quiet: () =>
      vi.waitFor(
        () => {
          expect(session.getSnapshot().saveState).not.toBe("saving");
          expect(["idle", "error"]).toContain(sync.getSnapshot().status);
        },
        { timeout: 20_000, interval: 10 },
      ),
  };
}

const fileId = () => [...drive.files.keys()][0]!;
const current = () => drive.files.get(fileId())!.bytes;

/** Drive のファイルを password で開き、項目の名前を返す。開けなければ null */
async function read(bytes: Uint8Array, password: string): Promise<string[] | null> {
  const { Vault } = await import("../../src/core/vault/vault");
  const { credentialsFromPassword } = await import("../../src/core/unlock/master-password");
  try {
    const vault = await Vault.open(bytes.slice().buffer, await credentialsFromPassword(password));
    return vault
      .list()
      .map((i) => i.title)
      .sort();
  } catch {
    return null;
  }
}

/**
 * 古い写しを前のパスワードのまま開き、「マスターキーの変更日時」を未来にして Drive に置く。
 * newOrigin を指定すると、もとが別の保管庫に見せかける。
 */
async function plant(oldCopy: Uint8Array, options: { newOrigin?: boolean } = {}): Promise<void> {
  const { kdbxweb } = await import("../../src/core/vault/engine");
  const { credentialsFromPassword } = await import("../../src/core/unlock/master-password");
  const db = await kdbxweb.Kdbx.load(oldCopy.slice().buffer, await credentialsFromPassword(PASSWORD));
  db.meta.keyChanged = new Date(Date.now() + 365 * 86_400_000);
  if (options.newOrigin) db.getDefaultGroup().uuid = kdbxweb.KdbxUuid.random();
  drive.put(new Uint8Array(await db.save()), fileId());
}

/** 保管庫を作って Drive に置き、マスターパスワードを変えて同期し終えた端末と、変える前の Drive の写し */
async function afterPasswordChange(): Promise<{ a: Device; oldCopy: Uint8Array }> {
  const a = await device();
  await a.session.create(PASSWORD);
  a.session.saveItem(null, draft({ title: "古い項目" }));
  await a.sync.connect(TOKEN());
  await a.sync.createInDrive();
  await a.settled();
  const oldCopy = current().slice();
  await a.session.changeMaster(PASSWORD, NEW);
  await a.sync.sync();
  await a.settled();
  expect(await read(current(), NEW)).toEqual(["古い項目"]);
  return { a, oldCopy };
}

beforeEach(() => {
  drive = new FakeDrive();
  vi.stubGlobal("fetch", drive.fetch);
});

describe("S-01 やめたマスターパスワードには戻らない", () => {
  it("同期済みの端末: 前のパスワードの古い版に差し替えられても、いまのパスワードのまま、項目も失わない", async () => {
    const { a, oldCopy } = await afterPasswordChange();
    a.session.saveItem(null, draft({ title: "変更後の項目", values: { Password: "s3cret" } }));
    await a.settled();

    await plant(oldCopy);
    await a.sync.sync();
    await a.settled();

    expect(a.sync.getSnapshot().ask).toBeNull();
    expect(a.titles()).toEqual(["古い項目", "変更後の項目"]);
    // Drive は、いまのパスワードで送り直されている
    expect(await read(current(), NEW)).toEqual(["古い項目", "変更後の項目"]);
    expect(await read(current(), PASSWORD)).toBeNull();
    expect(a.sync.getSnapshot().notice).toBe("old-password");

    a.session.saveItem(null, draft({ title: "その後の項目" }));
    await a.settled();
    expect(await read(current(), PASSWORD)).toBeNull();
    await a.session.lock();
    await expect(a.session.unlock(PASSWORD)).rejects.toMatchObject({ code: "wrong-password" });
    await a.session.unlock(NEW);
    await a.session.lock();
  });

  it("未同期の変更がある端末: 取り込まず、前のパスワードでは送らない", async () => {
    const { a, oldCopy } = await afterPasswordChange();
    await plant(oldCopy);
    a.session.saveItem(null, draft({ title: "変更後の項目", values: { Password: "s3cret" } }));
    await a.settled();

    expect(a.titles()).toEqual(["古い項目", "変更後の項目"]);
    expect(await read(current(), NEW)).toEqual(["古い項目", "変更後の項目"]);
    expect(await read(current(), PASSWORD)).toBeNull();
    await a.session.lock();
  });

  it("開き直した後: 尋ねられて前のパスワードを入れても、いまのパスワードのまま", async () => {
    const { a, oldCopy } = await afterPasswordChange();
    await a.session.lock();
    await a.session.unlock(NEW);
    await a.settled();

    await plant(oldCopy);
    await a.sync.sync();
    await a.quiet();
    expect(a.sync.getSnapshot().ask).toMatchObject({ kind: "password", choice: "sync" });
    await a.sync.answerPassword(PASSWORD);
    await a.settled();

    expect(await read(current(), NEW)).toEqual(["古い項目"]);
    expect(await read(current(), PASSWORD)).toBeNull();
    await a.session.lock();
    await a.session.unlock(NEW);
    await a.session.lock();
  });

  it("別の保管庫に見せかけた、前のパスワードのファイルは取り込まない", async () => {
    const { a, oldCopy } = await afterPasswordChange();
    a.session.saveItem(null, draft({ title: "変更後の項目" }));
    await a.settled();
    const before = current().slice();

    await plant(oldCopy, { newOrigin: true });
    const planted = current().slice();
    await a.sync.sync();
    await a.quiet();

    expect(a.sync.getSnapshot()).toMatchObject({ status: "error", error: "local" });
    expect(a.titles()).toEqual(["古い項目", "変更後の項目"]);
    expect(Buffer.from(current()).equals(Buffer.from(planted))).toBe(true); // 送ってもいない
    expect(await read(before, NEW)).toEqual(["古い項目", "変更後の項目"]);
    await a.session.lock();
    await a.session.unlock(NEW);
    await a.session.lock();
  });

  it("ほかの端末は、新しいパスワードを入れると切り替わり、その後は前のパスワードに戻らない", async () => {
    const a = await device();
    await a.session.create(PASSWORD);
    a.session.saveItem(null, draft({ title: "古い項目" }));
    await a.sync.connect(TOKEN());
    await a.sync.createInDrive();
    await a.settled();
    const oldCopy = current().slice();
    const b = await device();
    await b.sync.connect(TOKEN());
    const { ask } = b.sync.getSnapshot();
    if (ask?.kind !== "choose") throw new Error("no candidates");
    await b.sync.openFirst(ask.files[0]!, PASSWORD);
    await b.settled();

    await a.session.changeMaster(PASSWORD, NEW);
    await a.sync.sync();
    await a.settled();

    // B は前のパスワードのまま。同期すると新しいパスワードを尋ねられ、入れると切り替わる
    await b.sync.sync();
    await b.quiet();
    expect(b.sync.getSnapshot().ask).toMatchObject({ kind: "password", choice: "sync" });
    await b.sync.answerPassword(NEW);
    await b.settled();
    expect(b.sync.getSnapshot().notice ?? null).toBeNull(); // ふつうの変更では知らせない

    // その後に前のパスワードの古い版が置かれても、B も戻らない
    await plant(oldCopy);
    await b.sync.sync();
    await b.quiet();
    if (b.sync.getSnapshot().ask?.kind === "password") await b.sync.answerPassword(PASSWORD);
    await b.settled();
    expect(await read(current(), PASSWORD)).toBeNull();
    expect(await read(current(), NEW)).toEqual(["古い項目"]);
    await b.session.lock();
    await b.session.unlock(NEW);
    await b.session.lock();
  });
});

describe("S-01 やめたマスターパスワードには変えられない", () => {
  it("前に使ったものを新しいパスワードにしようとすると断る", async () => {
    const a = await device();
    await a.session.create(PASSWORD);
    await a.session.changeMaster(PASSWORD, NEW);
    await expect(a.session.changeMaster(NEW, PASSWORD)).rejects.toMatchObject({ code: "reused-key" });
    await a.session.lock();
    await expect(a.session.unlock(PASSWORD)).rejects.toMatchObject({ code: "wrong-password" });
    await a.session.unlock(NEW);
    await a.session.lock();
  });
});

describe("S-02 同期済みの内容を、黙って失わない", () => {
  it("正本が古い版に戻されたら、置き換えずに統合し、写しを取り、送り直して知らせる", async () => {
    const a = await device();
    await a.session.create(PASSWORD);
    a.session.saveItem(null, draft({ title: "古い項目" }));
    await a.sync.connect(TOKEN());
    await a.sync.createInDrive();
    await a.settled();
    const oldCopy = current().slice();
    a.session.saveItem(null, draft({ title: "後から入れた項目" }));
    await a.settled();

    drive.put(oldCopy, fileId()); // Drive の「版を管理」で前の版に戻したのと同じ
    await a.sync.sync();
    await a.settled();

    expect(a.titles()).toEqual(["古い項目", "後から入れた項目"]);
    expect(await read(current(), PASSWORD)).toEqual(["古い項目", "後から入れた項目"]);
    expect(await a.session.listSnapshots()).toHaveLength(1);
    expect(a.sync.getSnapshot().notice).toBe("recovered");
    a.sync.dismissNotice();
    expect(a.sync.getSnapshot().notice).toBeNull();
    await a.session.lock();
  });

  it("ほかの端末の上書きで欠けた変更も、次の同期で戻る", async () => {
    const a = await device();
    await a.session.create(PASSWORD);
    a.session.saveItem(null, draft({ title: "共通" }));
    await a.sync.connect(TOKEN());
    await a.sync.createInDrive();
    await a.settled();
    const base = current().slice();
    a.session.saveItem(null, draft({ title: "A の変更" }));
    await a.settled();

    // B が、A の変更を取り込まないまま上書きした（版の確認と送信の間に A が送った場合に起こる）
    const { Vault } = await import("../../src/core/vault/vault");
    const { credentialsFromPassword } = await import("../../src/core/unlock/master-password");
    const other = await Vault.open(base.slice().buffer, await credentialsFromPassword(PASSWORD));
    other.save(null, draft({ title: "B の変更" }));
    drive.put(new Uint8Array(await other.toBytes()), fileId());

    await a.sync.sync();
    await a.settled();
    expect(a.titles()).toEqual(["A の変更", "B の変更", "共通"]);
    expect(await read(current(), PASSWORD)).toEqual(["A の変更", "B の変更", "共通"]);
    await a.session.lock();
  });

  it("ほかの端末が「この端末の保管庫を使う」で置き換えたら、写しを取ってその内容にし、知らせる", async () => {
    const a = await device();
    await a.session.create(PASSWORD);
    a.session.saveItem(null, draft({ title: "共通" }));
    await a.sync.connect(TOKEN());
    await a.sync.createInDrive();
    await a.settled();
    const backup = (await a.session.exportFile()).bytes.slice(0);
    a.session.saveItem(null, draft({ title: "取り消したい項目" }));
    await a.settled();
    const b = await device();
    await b.sync.connect(TOKEN());
    const found = b.sync.getSnapshot().ask;
    if (found?.kind !== "choose") throw new Error("no candidates");
    await b.sync.openFirst(found.files[0]!, PASSWORD);
    await b.settled();
    expect(b.titles()).toEqual(["共通", "取り消したい項目"]);

    // A がバックアップから復元し、つなぎ直して「この端末の保管庫を使う」を選ぶ
    await a.session.importFile(backup, PASSWORD);
    await a.sync.connect(TOKEN());
    const again = a.sync.getSnapshot().ask;
    if (again?.kind !== "choose") throw new Error("no candidates");
    await a.sync.link(again.files[0]!, "use-device");
    await a.settled();
    expect(await read(current(), PASSWORD)).toEqual(["共通"]);

    await b.sync.sync();
    await b.settled();
    expect(b.titles()).toEqual(["共通"]);
    expect(b.sync.getSnapshot().notice).toBe("replaced");
    expect(await b.session.listSnapshots()).toHaveLength(1);
    expect(await read(current(), PASSWORD)).toEqual(["共通"]); // B が送り直して元に戻すこともない
    await a.session.lock();
  });

  // 修正前から通る。S-02 の修正で、ふつうの同期を壊さないことを確かめる
  it("ふつうの同期では、写しも知らせも増やさず、送り合わない", async () => {
    const a = await device();
    await a.session.create(PASSWORD);
    a.session.saveItem(null, draft({ title: "共通" }));
    // この端末で作ったまま読み直していない項目。パスワードが空のものと、パスワードのないタイプ
    a.session.saveItem(null, draft({ title: "A だけ", values: { UserName: "u" } }));
    a.session.saveItem(null, draft({ type: "note", title: "A のメモ", values: { SecureText: "本文" } }));
    await a.sync.connect(TOKEN());
    await a.sync.createInDrive();
    await a.settled();
    const b = await device();
    await b.sync.connect(TOKEN());
    const { ask } = b.sync.getSnapshot();
    if (ask?.kind !== "choose") throw new Error("no candidates");
    await b.sync.openFirst(ask.files[0]!, PASSWORD);
    await b.settled();

    const id = b.session.getSnapshot().items.find((i) => i.title === "共通")!.id;
    b.session.saveItem(null, draft({ title: "B" }));
    b.session.saveItem(id, { ...b.session.draft(id)!, values: { Password: "changed" } });
    await b.settled();
    b.session.remove(b.session.getSnapshot().items.find((i) => i.title === "B")!.id);
    await b.settled();
    b.session.purge();
    await b.settled();

    drive.log = [];
    await a.sync.sync();
    await a.settled();
    expect(a.titles()).toEqual(["A だけ", "A のメモ", "共通"]);
    expect(a.session.readField(id, "Password")).toBe("changed");
    expect(a.sync.getSnapshot().notice ?? null).toBeNull();
    expect(await a.session.listSnapshots()).toHaveLength(0);
    expect(
      a.session.history(a.session.getSnapshot().items.find((i) => i.title === "A だけ")!.id),
    ).toHaveLength(0);
    for (const d of [a, b, a]) await d.sync.sync();
    expect(drive.log.filter((l) => l.includes("upload"))).toEqual([]);
    await a.session.lock();
  });
});

describe("S-07 復元しても、やめたマスターパスワードには戻らない", () => {
  it("変える前のバックアップから復元しても、いまのパスワードのまま。やめた記録も引き継ぐ", async () => {
    const a = await device();
    await a.session.create(PASSWORD);
    a.session.saveItem(null, draft({ title: "古い項目" }));
    const backup = (await a.session.exportFile()).bytes.slice(0); // 前のパスワードのバックアップ
    await a.session.changeMaster(PASSWORD, NEW);
    a.session.saveItem(null, draft({ title: "新しい項目" }));

    await a.session.importFile(backup, PASSWORD); // 入力するのは、そのファイルのパスワード
    expect(a.titles()).toEqual(["古い項目"]);
    await a.session.lock();
    await expect(a.session.unlock(PASSWORD)).rejects.toMatchObject({ code: "wrong-password" });
    await a.session.unlock(NEW);
    expect(a.titles()).toEqual(["古い項目"]);
    // 復元した保管庫も、前のパスワードを「やめたもの」として覚えている
    await expect(a.session.changeMaster(NEW, PASSWORD)).rejects.toMatchObject({ code: "reused-key" });
    await a.session.lock();
  });

  it("前のパスワードのバックアップから復元して置き換えると、ほかの端末も、尋ねられずにその内容になる", async () => {
    const a = await device();
    await a.session.create(PASSWORD);
    a.session.saveItem(null, draft({ title: "共通" }));
    await a.sync.connect(TOKEN());
    await a.sync.createInDrive();
    await a.settled();
    const backup = (await a.session.exportFile()).bytes.slice(0); // 前のパスワードのバックアップ
    const b = await device();
    await b.sync.connect(TOKEN());
    const found = b.sync.getSnapshot().ask;
    if (found?.kind !== "choose") throw new Error("no candidates");
    await b.sync.openFirst(found.files[0]!, PASSWORD);
    await b.settled();

    await a.session.changeMaster(PASSWORD, NEW);
    a.session.saveItem(null, draft({ title: "取り消したい項目" }));
    await a.sync.sync();
    await a.settled();
    await b.sync.sync();
    await b.quiet();
    await b.sync.answerPassword(NEW);
    await b.settled();
    expect(b.titles()).toEqual(["共通", "取り消したい項目"]);

    // A が、変える前のバックアップから復元し、つなぎ直して「この端末の保管庫を使う」を選ぶ
    await a.session.importFile(backup, PASSWORD);
    await a.sync.connect(TOKEN());
    const again = a.sync.getSnapshot().ask;
    if (again?.kind !== "choose") throw new Error("no candidates");
    await a.sync.link(again.files[0]!, "use-device");
    await a.settled();
    expect(await read(current(), PASSWORD)).toBeNull(); // 前のパスワードでは送らない
    expect(await read(current(), NEW)).toEqual(["共通"]);

    await b.sync.sync();
    await b.settled(); // パスワードは尋ねられない
    expect(b.titles()).toEqual(["共通"]);
    expect(b.sync.getSnapshot().notice).toBe("replaced");
    await a.session.lock();
    await b.session.lock();
  });

  it("別のパスワードの保管庫から復元しても、いまのパスワードのまま", async () => {
    const other = await device();
    await other.session.create(NEW);
    other.session.saveItem(null, draft({ title: "別の保管庫の項目" }));
    const file = (await other.session.exportFile()).bytes.slice(0);
    await other.session.lock();

    const a = await device();
    await a.session.create(PASSWORD);
    await a.session.importFile(file, NEW);
    expect(a.titles()).toEqual(["別の保管庫の項目"]);
    await a.session.lock();
    await expect(a.session.unlock(NEW)).rejects.toMatchObject({ code: "wrong-password" });
    await a.session.unlock(PASSWORD);
    await a.session.lock();
  });

  // 修正前から通る。この端末が変更をまだ受け取っていないだけのときは、新しいほうに合わせる
  it("新しいマスターパスワードのバックアップから復元したら、そのパスワードになる", async () => {
    const a = await device();
    await a.session.create(PASSWORD);
    a.session.saveItem(null, draft({ title: "共通" }));
    const first = (await a.session.exportFile()).bytes.slice(0);
    const b = await device();
    await b.session.importFile(first, PASSWORD); // 端末に保管庫がなければ、ファイルのパスワードがそのまま使われる
    await b.session.changeMaster(PASSWORD, NEW);
    b.session.saveItem(null, draft({ title: "B で足した項目" }));
    const newer = (await b.session.exportFile()).bytes.slice(0);
    await b.session.lock();

    await a.session.importFile(newer, NEW);
    expect(a.titles()).toEqual(["B で足した項目", "共通"]);
    await a.session.lock();
    await expect(a.session.unlock(PASSWORD)).rejects.toMatchObject({ code: "wrong-password" });
    await a.session.unlock(NEW);
    await a.session.lock();
  });
});

describe("S-03 Drive から届くファイルを、開く前に確かめる", () => {
  it("大きすぎるファイルは、取りに行かない", async () => {
    const a = await device();
    await a.session.create(PASSWORD);
    a.session.saveItem(null, draft({ title: "共通" }));
    await a.sync.connect(TOKEN());
    await a.sync.createInDrive();
    await a.settled();

    drive.put(new Uint8Array(32 * 1024 * 1024 + 1), fileId());
    drive.log = [];
    await a.sync.sync();
    await a.quiet();

    expect(a.sync.getSnapshot()).toMatchObject({ status: "error", error: "local" });
    expect(drive.log).not.toContain("GET media");
    expect(a.titles()).toEqual(["共通"]);
    await a.session.lock();
    await a.session.unlock(PASSWORD);
    await a.session.lock();
  });
});
