/**
 * 2回目のレビュー（2026-12-17）F-A・F-B の受け入れテスト。
 * 前のマスターパスワードと Drive への書き込みを持つ相手が、正本の Meta を細工しても、手元の記録は変わらない。
 */
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, expect, it, vi } from "vitest";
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

type Db = Awaited<ReturnType<typeof import("../../src/core/vault/engine").kdbxweb.Kdbx.load>>;

/** 古い写しを前のパスワードで開き、細工して Drive に置く */
async function plant(oldCopy: Uint8Array, tamper: (db: Db) => void): Promise<void> {
  const { kdbxweb } = await import("../../src/core/vault/engine");
  const { credentialsFromPassword } = await import("../../src/core/unlock/master-password");
  const db = await kdbxweb.Kdbx.load(oldCopy.slice().buffer, await credentialsFromPassword(PASSWORD));
  tamper(db);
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

const FUTURE = () => new Date(Math.floor(Date.now() / 1000) * 1000 + 365 * 86_400_000);
const RETIRED = "vaultApp.retiredKey.";
const RESET = "vaultApp.reset.";

/** 前のパスワードの記録のキー。相手も、前のパスワードから計算できる */
async function retiredKey(password: string): Promise<string> {
  const { Vault } = await import("../../src/core/vault/vault");
  const { credentialsFromPassword } = await import("../../src/core/unlock/master-password");
  const { kdbxweb } = await import("../../src/core/vault/engine");
  const creds = await credentialsFromPassword(password);
  const hash = creds.passwordHash!.getBinary();
  const vault = await Vault.open(current().slice().buffer, await credentialsFromPassword(NEW));
  expect(await vault.isRetired(hash)).toBe(true);
  const meta = (await kdbxweb.Kdbx.load(current().slice().buffer, await credentialsFromPassword(NEW))).meta;
  return [...meta.customData.keys()].find((k) => k.startsWith(RETIRED))!;
}

/** Drive の正本の Meta */
async function metaInDrive() {
  const { kdbxweb } = await import("../../src/core/vault/engine");
  const { credentialsFromPassword } = await import("../../src/core/unlock/master-password");
  const { meta } = await kdbxweb.Kdbx.load(current().slice().buffer, await credentialsFromPassword(NEW));
  return {
    marks: [...meta.customData].map(([k, v]) => `${k}=${v.value}`).sort(),
    keyChanged: meta.keyChanged!.getTime(),
    name: meta.name,
    bin: meta.recycleBinUuid!.id,
    history: meta.historyMaxItems,
  };
}

it.each([
  ["この端末で変えた直後", false],
  ["開き直した後", true],
])("F-A: やめたパスワードの記録を、細工した正本で打ち消せない（%s）", async (_, reopen) => {
  const { a, oldCopy } = await afterPasswordChange();
  a.session.saveItem(null, draft({ title: "変更後の項目" }));
  await a.settled();
  const key = await retiredKey(PASSWORD);
  if (reopen) {
    await a.session.lock();
    await a.session.unlock(NEW);
    await a.settled();
  }
  const deliver = async () => {
    await a.sync.sync();
    await a.quiet();
    // 開き直した後は、前のパスワードを尋ねる。利用者が入れてしまった場合
    if (a.sync.getSnapshot().ask) await a.sync.answerPassword(PASSWORD);
    await a.settled();
  };

  // 1手目: 同じキーで、日時が未来の印を置く（日時は KDBX 4.1 でだけ書ける）。
  // kdbxweb は値が空の印を書き出さないので、ここでは空白にする。本当に空のものは、次のテストで試す
  await plant(oldCopy, (db) => {
    db.header.versionMinor = 1;
    db.meta.customData.set(key, { value: " ", lastModified: FUTURE() });
  });
  await deliver();
  expect((await metaInDrive()).marks).toEqual([`${key}=1`]);

  // 2手目: 変更日時を未来にした、前のパスワードの古い版を置く
  await plant(oldCopy, (db) => (db.meta.keyChanged = FUTURE()));
  await deliver();
  expect(await read(current(), PASSWORD)).toBeNull();
  expect(await read(current(), NEW)).toEqual(["古い項目", "変更後の項目"].sort());
  expect(a.sync.getSnapshot().notice).toBe("old-password");
  await a.session.lock();
  await expect(a.session.unlock(PASSWORD)).rejects.toMatchObject({ code: "wrong-password" });
  await a.session.unlock(NEW);
  await expect(a.session.changeMaster(NEW, PASSWORD)).rejects.toMatchObject({ code: "reused-key" });
  await a.session.lock();
});

it("F-A: XML に値が空の印を直接書かれても、記録は残る", async () => {
  const { a, oldCopy } = await afterPasswordChange();
  const key = await retiredKey(PASSWORD);
  await plantXml(oldCopy, (xml) =>
    xml.replace(
      /<CustomData\s*\/>|<CustomData><\/CustomData>|(?=<\/Meta>)/,
      `<CustomData><Item><Key>${key}</Key><Value></Value>` +
        `<LastModificationTime>${isoToKdbx(FUTURE())}</LastModificationTime></Item></CustomData>`,
    ),
  );
  await a.sync.sync();
  await a.settled();
  expect((await metaInDrive()).marks).toEqual([`${key}=1`]);
  await plant(oldCopy, (db) => (db.meta.keyChanged = FUTURE()));
  await a.sync.sync();
  await a.settled();
  expect(await read(current(), PASSWORD)).toBeNull();
  expect(await read(current(), NEW)).toEqual(["古い項目"]);
  await a.session.lock();
});

it("F-B: 変更日時、置き換えの印、ごみ箱の指定などが、手元に入らない", async () => {
  const { a, oldCopy } = await afterPasswordChange();
  const before = await metaInDrive();
  await plant(oldCopy, (db) => {
    const { meta } = db;
    db.header.versionMinor = 1;
    meta.keyChanged = FUTURE();
    meta.customData.set(`${RESET}00112233445566778899aabbccddeeff`, { value: "1", lastModified: FUTURE() });
    meta.customData.set(`${RETIRED}attacker`, { value: "1", lastModified: FUTURE() });
    meta.recycleBinUuid = db.getDefaultGroup().uuid; // すべてをごみ箱の中に見せる
    meta.recycleBinChanged = FUTURE();
    meta.historyMaxItems = 0;
    meta.name = "相手が決めた名前";
    db.getDefaultGroup().entries[0]!.fields.set("Notes", "紛れ込ませた内容");
    db.getDefaultGroup().entries[0]!.times.lastModTime = FUTURE();
  });
  await a.sync.sync();
  await a.settled();
  expect(await metaInDrive()).toEqual(before);
  expect(a.titles()).toEqual(["古い項目"]);
  expect(a.session.getSnapshot().items).toHaveLength(1);
  expect(a.sync.getSnapshot().notice).toBe("old-password");
  await a.session.lock();
});

const isoToKdbx = (d: Date) => {
  // KDBX4 の日時は、西暦1年からの秒数を base64 にしたもの
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, BigInt(Math.floor(d.getTime() / 1000)) + 62_135_596_800n, true);
  return Buffer.from(view.buffer).toString("base64");
};

/** 書き出す直前の XML を書き換えた正本を、前のパスワードで作って Drive に置く */
async function plantXml(oldCopy: Uint8Array, edit: (xml: string) => string): Promise<void> {
  const { kdbxweb } = await import("../../src/core/vault/engine");
  const utils = kdbxweb.XmlUtils as { serialize(doc: Document, pretty?: boolean): string };
  const { serialize } = utils;
  let edited = false;
  utils.serialize = (doc, pretty) => {
    const before = serialize(doc, pretty);
    const after = edit(before);
    edited = after !== before;
    return after;
  };
  try {
    await plant(oldCopy, (db) => (db.header.versionMinor = 1));
  } finally {
    utils.serialize = serialize;
  }
  expect(edited).toBe(true);
}
