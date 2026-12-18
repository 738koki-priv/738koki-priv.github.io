/** レビューの後に見つけた2点（D-28）。消した記録での消去と、それより前にやめたパスワードの記録。 */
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

const THIRD = "the third master password 2026";

it("やめたパスワードの正本に消した記録があっても、項目を失わない", async () => {
  const { a, oldCopy } = await afterPasswordChange();
  const id = a.session.getSnapshot().items[0]!.id;
  await plant(oldCopy, (db) => {
    const entry = [...db.getDefaultGroup().allEntries()][0]!;
    db.move(entry, null); // 完全に消し、消した記録を残す
    db.deletedObjects[0]!.deletionTime = new Date(Date.now() + 365 * 86_400_000);
  });
  await a.sync.sync();
  await a.settled();
  expect(a.titles()).toEqual(["古い項目"]);
  expect(a.session.detail(id)).not.toBeNull();
  expect(a.sync.getSnapshot().notice).toBe("old-password");
  expect(await read(current(), NEW)).toEqual(["古い項目"]);

  // 自分で消したものは、消えたまま
  a.session.remove(id);
  a.session.purge();
  await a.settled();
  await plant(oldCopy, () => {});
  await a.sync.sync();
  await a.settled();
  expect(a.titles()).toEqual([]);
  await a.session.lock();
});

/** 別の端末で作った、もとが別の保管庫（THIRD）を Drive に置く */
async function replaceDrive(): Promise<void> {
  const c = await device();
  await c.session.create(THIRD);
  c.session.saveItem(null, draft({ title: "別の保管庫の項目" }));
  drive.put(new Uint8Array((await c.session.exportFile()).bytes), fileId());
  await c.session.lock();
}

it.each(["sync", "use-drive"] as const)(
  "別の保管庫で置き換えても、それより前にやめたパスワードを覚えている（%s）",
  async (how) => {
    const { a } = await afterPasswordChange();
    await replaceDrive();
    if (how === "sync") {
      // 定期の同期では、知らないパスワードの正本に従わない
      await a.sync.sync();
      await a.quiet();
      await expect(a.sync.answerPassword(THIRD)).rejects.toMatchObject({ code: "unknown-key" });
      expect(a.titles()).toEqual(["古い項目"]);
    }
    await a.sync.disconnect();
    await a.sync.connect(TOKEN());
    const { ask } = a.sync.getSnapshot();
    if (ask?.kind !== "choose") throw new Error("no candidates");
    const file = ask.files[0]!;
    await expect(a.sync.link(file, "use-drive", THIRD)).rejects.toMatchObject({ code: "confirm-key" });
    expect(a.titles()).toEqual(["古い項目"]);
    await a.sync.link(file, "use-drive", THIRD, { accept: true });
    await a.settled();
    expect(a.titles()).toEqual(["別の保管庫の項目"]);
    expect(await read(current(), THIRD)).toEqual(["別の保管庫の項目"]);
    await a.session.lock();
    await a.session.unlock(THIRD); // 記録は保存されている
    for (const old of [PASSWORD, NEW])
      await expect(a.session.changeMaster(THIRD, old)).rejects.toMatchObject({ code: "reused-key" });
    await a.session.lock();
  },
);
