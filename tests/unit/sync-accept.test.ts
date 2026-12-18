/**
 * 3回目のレビュー（2026-12-17）G-1〜G-3 の受け入れテスト。正本の受け入れ方（docs/decisions.md D-40）。
 * Drive のファイルを書き換えられる相手が何を置いても、利用者が確かめない限り、
 * マスターパスワードも中身も、相手の思いどおりにはならないこと。
 */
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";

// 鍵導出は、パスワードごとに違う値を返す速い代用にする
vi.mock("../../src/core/vault/argon2", () => ({
  runArgon2: async (req: { password: Uint8Array; salt: Uint8Array; length: number }) => {
    const data = new Uint8Array([...req.password, ...req.salt]);
    return new Uint8Array(await crypto.subtle.digest("SHA-256", data)).slice(0, req.length);
  },
}));

import type { SyncController as Controller } from "../../src/core/sync/controller";
import type { Session as SessionType } from "../../src/core/session/session";
import { FakeDrive } from "../fake-drive";
import { PASSWORD, draft } from "../helpers";

const NEW = "a brand new master password 2026";
const THIRD = "the third master password 2026";
const FUTURE = () => new Date(Math.floor(Date.now() / 1000) * 1000 + 365 * 86_400_000);
const TOKEN = () => ({ value: "token-1", expiresAt: Date.now() + 3_600_000 });
let drive: FakeDrive;

async function device() {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  const { Session } = await import("../../src/core/session/session");
  const { SyncController } = await import("../../src/core/sync/controller");
  const { store } = await import("../../src/core/storage/store");
  const { Vault } = await import("../../src/core/vault/vault");
  await store.loadVault();
  const session: SessionType = new Session();
  await session.boot();
  const sync: Controller = new SyncController(session, [1, 1]);
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 5 });
  const titles = () =>
    session
      .getSnapshot()
      .items.map((i) => i.title)
      .sort();
  const quiet = () =>
    wait(() => {
      expect(session.getSnapshot().saveState).toBe("saved");
      expect(["idle", "error"]).toContain(sync.getSnapshot().status);
    });
  return {
    session,
    sync,
    store,
    Vault,
    titles,
    quiet,
    settled: () =>
      wait(() => {
        expect(session.getSnapshot().saveState).toBe("saved");
        expect(session.getSnapshot().sync?.pending).toBe(false);
        expect(sync.getSnapshot()).toMatchObject({ status: "idle", ask: null });
      }),
    add: (title: string) => session.saveItem(null, draft({ title, values: { Password: "p" } })),
    /** つなぎ直して、保管庫の選択まで進む */
    relink: async () => {
      await sync.disconnect();
      await sync.connect(TOKEN());
      const { ask } = sync.getSnapshot();
      if (ask?.kind !== "choose") throw new Error("no candidates");
      return ask.files[0]!;
    },
    /** 変わっていないことを比べるための、手元の様子 */
    state: async () => ({
      titles: titles(),
      snapshots: (await store.loadSnapshots()).length,
      notice: sync.getSnapshot().notice,
      savedNotice: await store.loadNotice(),
    }),
    /** ロックして開き直し、パスワードが変わっていないことを確かめる */
    opensWith: async (good: string, ...bad: string[]) => {
      await session.lock();
      for (const p of bad) await expect(session.unlock(p)).rejects.toMatchObject({ code: "wrong-password" });
      await session.unlock(good);
      await quiet();
    },
  };
}
type Device = Awaited<ReturnType<typeof device>>;

const fileId = () => [...drive.files.keys()][0]!;
const current = () => drive.files.get(fileId())!.bytes.slice();
const put = (bytes: Uint8Array) => drive.put(bytes.slice(), fileId());
const uploads = () => drive.log.filter((l) => l.includes("upload"));

async function raw(bytes: Uint8Array, password: string) {
  const { kdbxweb } = await import("../../src/core/vault/engine");
  const { credentialsFromPassword } = await import("../../src/core/unlock/master-password");
  return kdbxweb.Kdbx.load(bytes.slice().buffer, await credentialsFromPassword(password));
}
type Db = Awaited<ReturnType<typeof raw>>;

async function tamper(bytes: Uint8Array, password: string, edit: (db: Db) => unknown): Promise<Uint8Array> {
  const db = await raw(bytes, password);
  await edit(db);
  return new Uint8Array(await db.save());
}
async function setPassword(db: Db, password: string): Promise<void> {
  const { credentialsFromPassword } = await import("../../src/core/unlock/master-password");
  db.credentials = await credentialsFromPassword(password);
}
const read = async (bytes: Uint8Array, password: string): Promise<string[] | null> => {
  const db = await raw(bytes, password).catch(() => null);
  return db && [...db.getDefaultGroup().allEntries()].map((e) => String(e.fields.get("Title"))).sort();
};

async function first(title = "共通", password = PASSWORD): Promise<Device> {
  const a = await device();
  await a.session.create(password);
  a.add(title);
  await a.sync.connect(TOKEN());
  await a.sync.createInDrive();
  await a.settled();
  return a;
}
async function second(password = PASSWORD): Promise<Device> {
  const b = await device();
  await b.sync.connect(TOKEN());
  const { ask } = b.sync.getSnapshot();
  if (ask?.kind !== "choose") throw new Error("no candidates");
  await b.sync.openFirst(ask.files[0]!, password);
  await b.settled();
  return b;
}
/** もとが別の保管庫のファイル */
async function otherVault(password: string, title = "別の保管庫の項目"): Promise<Uint8Array> {
  const c = await device();
  await c.session.create(password);
  c.add(title);
  const { bytes } = await c.session.exportFile();
  await c.session.lock();
  return new Uint8Array(bytes);
}

beforeEach(() => {
  drive = new FakeDrive();
  vi.stubGlobal("fetch", drive.fetch);
});

describe("G-1 記録のないパスワードの正本に従わない", () => {
  it.each([
    ["別の保管庫", false],
    ["別の保管庫", true],
    ["同じ保管庫の、記録のない前のパスワードの版", false],
    ["同じ保管庫の、記録のない前のパスワードの版", true],
  ])("定期の同期: %s（未同期の変更あり: %s）", async (kind, unsynced) => {
    const other = await otherVault(THIRD);
    const a = await first();
    const planted =
      kind === "別の保管庫"
        ? other
        : await tamper(current(), PASSWORD, async (db) => {
            await setPassword(db, THIRD);
            db.meta.keyChanged = FUTURE();
          });
    put(planted);
    await a.sync.sync();
    expect(a.sync.getSnapshot().ask).toMatchObject({ kind: "password", choice: "sync" });
    if (unsynced) {
      a.add("尋ねられている間の項目");
      await a.quiet();
    }
    const before = await a.state();
    drive.log = [];
    // 確認済みを付けても、定期の同期では従わない
    for (const options of [undefined, { accept: true }])
      await expect(a.sync.answerPassword(THIRD, options)).rejects.toMatchObject({ code: "unknown-key" });
    await a.quiet();
    expect(await a.state()).toEqual(before);
    expect(uploads()).toEqual([]);
    expect(Buffer.from(current()).equals(Buffer.from(planted))).toBe(true);
    expect(a.sync.getSnapshot()).toMatchObject({ error: "local", detail: "unknown-key" });
    await a.opensWith(PASSWORD, THIRD);

    // 案内どおりに戻せる
    await a.sync.link(await a.relink(), "use-device");
    await a.settled();
    expect(await read(current(), THIRD)).toBeNull();
    expect(await read(current(), PASSWORD)).toEqual(before.titles);
    await a.session.lock();
  });

  it("前のパスワードだけを知る相手が、「引き継ぎ」に見せかけても受け入れない", async () => {
    const a = await first();
    const old = current();
    await a.session.changeMaster(PASSWORD, NEW);
    await a.settled();
    const marks = [...(await raw(current(), NEW)).meta.customData.keys()];
    expect(marks).toHaveLength(1); // 前のパスワードの記録。相手も計算できる
    put(
      await tamper(old, PASSWORD, async (db) => {
        db.meta.customData.set(marks[0]!, { value: "1" });
        db.meta.keyChanged = FUTURE();
        await setPassword(db, THIRD);
      }),
    );
    await a.sync.sync();
    await expect(a.sync.answerPassword(THIRD)).rejects.toMatchObject({ code: "unknown-key" });
    await a.opensWith(NEW, PASSWORD, THIRD);
    await a.session.lock();
  });

  it.each([
    ["combine", "別の保管庫"],
    ["use-drive", "別の保管庫"],
    ["combine", "同じ保管庫"],
    ["use-drive", "同じ保管庫"],
  ] as const)(
    "つなぎ直し（%s、%s）: 確かめるまで何も変えず、確かめたら正本のパスワードになる",
    async (choice, kind) => {
      const other = await otherVault(THIRD);
      const a = await first();
      const planted =
        kind === "別の保管庫" ? other : await tamper(current(), PASSWORD, (db) => setPassword(db, THIRD));
      a.add("手元だけの項目");
      await a.settled();
      put(planted);
      const file = await a.relink();
      await a.sync.link(file, choice);
      expect(a.sync.getSnapshot().ask).toMatchObject({ kind: "password", choice });
      const before = await a.state();
      drive.log = [];
      await expect(a.sync.answerPassword(THIRD)).rejects.toMatchObject({ code: "confirm-key" });
      expect(await a.state()).toEqual(before);
      expect(uploads()).toEqual([]);
      // 入力した画面のまま、エラーとしては表示しない
      expect(a.sync.getSnapshot()).toMatchObject({ status: "idle", error: null, ask: { kind: "password" } });

      await a.sync.answerPassword(THIRD, { accept: true });
      await a.settled();
      const theirs = kind === "別の保管庫" ? "別の保管庫の項目" : "共通";
      const expected =
        choice === "use-drive" ? [theirs] : [...new Set(["共通", "手元だけの項目", theirs])].sort();
      expect(a.titles()).toEqual(expected);
      expect(await read(current(), THIRD)).toEqual(expected);
      await a.opensWith(THIRD, PASSWORD);
      await a.session.lock();
    },
  );

  it("手元の変更日時のほうが新しくても、確かめたら正本のパスワードになる", async () => {
    const a = await first();
    const old = await tamper(current(), PASSWORD, async (db) => {
      await setPassword(db, THIRD);
      db.meta.keyChanged = new Date(0);
    });
    await a.session.changeMaster(PASSWORD, NEW);
    await a.settled();
    put(old);
    await a.sync.link(await a.relink(), "combine", THIRD, { accept: true });
    await a.settled();
    await a.opensWith(THIRD, PASSWORD, NEW);
    await a.session.lock();
  });
});

describe("G-2 やめたパスワードの正本を取り込まない", () => {
  const evil: [string, (db: Db) => void][] = [
    [
      "手元の項目と同じ ID のグループ",
      (db) => {
        const root = db.getDefaultGroup();
        const victim = root.entries[0]!;
        root.entries = [];
        db.createGroup(root, "g").uuid = victim.uuid;
      },
    ],
    [
      "同じ ID の項目2つ",
      (db) => {
        const root = db.getDefaultGroup();
        db.createEntry(root).uuid = root.entries[0]!.uuid;
      },
    ],
    [
      "大きな項目",
      (db) => db.createEntry(db.getDefaultGroup()).fields.set("Notes", "x".repeat(5 * 1024 * 1024)),
    ],
    [
      "書き換えた項目",
      (db) => {
        const entry = db.getDefaultGroup().entries[0]!;
        entry.fields.set("Password", "evil");
        entry.times.lastModTime = FUTURE();
      },
    ],
  ];

  it.each(evil)("%s を置かれても、取り込まずに送り直す。その後の統合も壊れない", async (_, edit) => {
    const a = await first();
    const old = current();
    await a.session.changeMaster(PASSWORD, NEW);
    await a.settled();
    const id = a.session.getSnapshot().items[0]!.id;
    put(await tamper(old, PASSWORD, edit));
    await a.sync.sync();
    await a.settled();
    expect(await a.state()).toEqual({
      titles: ["共通"],
      snapshots: 0,
      notice: "old-password",
      savedNotice: "old-password",
    });
    expect(a.session.readField(id, "Password")).toBe("p");
    expect(await read(current(), PASSWORD)).toBeNull();
    expect(await read(current(), NEW)).toEqual(["共通"]);

    a.sync.dismissNotice();
    const good = current();
    a.add("後から入れた項目");
    await a.settled();
    put(good);
    await a.sync.sync();
    await a.settled();
    expect(a.sync.getSnapshot().notice).toBe("recovered");
    expect(await read(current(), NEW)).toEqual(["共通", "後から入れた項目"].sort());
    await a.session.lock();
  });

  it("未同期の変更があっても知らせ、変更はいまのパスワードで送る。繰り返し置かれても写しは増えない", async () => {
    const a = await first();
    const old = current();
    await a.session.changeMaster(PASSWORD, NEW);
    await a.settled();
    for (let i = 0; i < 6; i++) {
      put(await tamper(old, PASSWORD, evil[i % 2]![1]));
      a.add(`変更${i}`);
      await a.settled();
      expect(a.sync.getSnapshot().notice).toBe("old-password");
      a.sync.dismissNotice();
    }
    expect((await a.state()).snapshots).toBe(0);
    expect(await read(current(), NEW)).toHaveLength(7);
    await a.session.lock();
  });

  it("前のパスワードのままの端末の変更は、その端末が新しいパスワードで同期すると届く", async () => {
    const a = await first();
    const b = await second();
    drive.failures = [0, 0, 0];
    await a.session.changeMaster(PASSWORD, NEW);
    await vi.waitFor(() => expect(a.sync.getSnapshot().error).toBe("retry"));
    b.add("B の変更");
    await b.settled();
    await a.sync.sync();
    await a.settled();
    expect(a.titles()).toEqual(["共通"]);
    expect(await read(current(), NEW)).toEqual(["共通"]);

    await b.sync.sync();
    await b.sync.answerPassword(NEW);
    await b.settled();
    expect(b.titles()).toEqual(["B の変更", "共通"]);
    expect(b.sync.getSnapshot().notice).not.toBe("replaced");
    await a.sync.sync();
    await a.settled();
    expect(a.titles()).toEqual(["B の変更", "共通"]);
    for (const d of [a, b]) await d.session.lock();
  });

  it.each(["combine", "use-drive"] as const)("つなぎ直し（%s）でも断る", async (choice) => {
    const a = await first();
    const old = current();
    await a.session.changeMaster(PASSWORD, NEW);
    await a.settled();
    put(old);
    const file = await a.relink();
    const before = await a.state();
    drive.log = [];
    for (const options of [undefined, { accept: true }])
      await expect(a.sync.link(file, choice, PASSWORD, options)).rejects.toMatchObject({
        code: "retired-key",
      });
    expect(await a.state()).toEqual(before);
    expect(uploads()).toEqual([]);
    await a.opensWith(NEW, PASSWORD);
    await a.session.lock();
  });

  it("統合が失敗したら、知らせを出さず、写しを重ねない", async () => {
    const a = await first();
    const old = current();
    a.add("後から入れた項目");
    await a.settled();
    const merge = vi.spyOn(a.Vault.prototype, "merge").mockImplementation(() => {
      throw new Error("merge");
    });
    put(old);
    for (let i = 0; i < 6; i++) {
      await a.sync.sync();
      await a.quiet();
      expect(a.sync.getSnapshot()).toMatchObject({ error: "local", notice: null });
    }
    expect((await a.state()).snapshots).toBe(1);
    merge.mockRestore();
    await a.sync.sync();
    await a.settled();
    expect(a.titles()).toEqual(["共通", "後から入れた項目"].sort());
    expect(a.sync.getSnapshot().notice).toBe("recovered");
    await a.session.lock();
  });
});

describe("G-3 古い置き換えの印や、別の保管庫だった頃の版では、置き換えない", () => {
  const resetMark = (time: string) => (db: Db) =>
    void db.meta.customData.set("vaultApp.reset.00112233445566778899aabbccddeeff", { value: time });

  it("同じパスワードの、別の保管庫だった頃の版に戻されたら、止める", async () => {
    const before = await otherVault(PASSWORD, "作り直す前の項目");
    const a = await first("作り直した後の項目");
    put(before);
    const state = await a.state();
    drive.log = [];
    await a.sync.sync();
    expect(a.sync.getSnapshot()).toMatchObject({ status: "error", detail: "other-vault", ask: null });
    expect(await a.state()).toEqual(state);
    expect(uploads()).toEqual([]);
    a.add("止まっている間の項目"); // 編集は続けられ、送らない
    await a.quiet();
    expect(a.sync.getSnapshot().detail).toBe("other-vault");
    expect(uploads()).toEqual([]);
    await a.session.lock();
  });

  it("復元と置き換えを2回行った後、1回目の版に戻されても、統合して知らせる", async () => {
    const a = await first();
    const backup = (await a.session.exportFile()).bytes.slice(0);
    const replaceDrive = async () => {
      await a.session.importFile(backup.slice(0), PASSWORD);
      await a.sync.link(await a.relink(), "use-device");
      await a.settled();
    };
    await replaceDrive();
    const firstReset = current();
    await replaceDrive();
    a.add("2回目の後の項目");
    await a.settled();
    put(firstReset);
    await a.sync.sync();
    await a.settled();
    expect(a.titles()).toEqual(["2回目の後の項目", "共通"]);
    expect(a.sync.getSnapshot().notice).toBe("recovered");
    await a.session.lock();
  });

  it.each([
    ["値が 1 の印", "1"],
    ["最後の同期より前の印", new Date(0).toISOString()],
    ["日時として読めない印", "2099"],
  ])("%s では、置き換えない", async (_, value) => {
    const a = await first();
    const old = await tamper(current(), PASSWORD, resetMark(value));
    a.add("後から入れた項目");
    await a.settled();
    put(old);
    await a.sync.sync();
    await a.settled();
    expect(a.titles()).toEqual(["共通", "後から入れた項目"].sort());
    expect(a.sync.getSnapshot().notice).toBe("recovered");
    await a.session.lock();
  });

  it.each([false, true])(
    "同じパスワードの別の保管庫でも、新しい印があれば従う（未同期の変更あり: %s）",
    async (unsynced) => {
      const other = await otherVault(PASSWORD);
      const a = await first();
      put(await tamper(other, PASSWORD, resetMark(new Date(Date.now() + 1000).toISOString())));
      if (unsynced) a.add("未同期の項目");
      else await a.sync.sync();
      await a.settled();
      if (unsynced) {
        expect(a.titles()).toEqual(["共通", "別の保管庫の項目", "未同期の項目"].sort());
      } else {
        expect(a.titles()).toEqual(["別の保管庫の項目"]);
        expect(a.sync.getSnapshot().notice).toBe("replaced");
        expect((await a.state()).snapshots).toBe(1);
      }
      await a.session.lock();
    },
  );
});

describe("G-4 大きすぎる保管庫は、Drive に送らない", () => {
  /** この端末のモジュールの、Drive の上限を変える */
  async function limit(bytes: number) {
    const { MAX_INFLATED_BYTES } = await import("../../src/core/vault/engine");
    MAX_INFLATED_BYTES.drive = bytes;
  }

  it("上限を超えたら送らずに理由を示し、手元の編集は続けられる。減らすと送る", async () => {
    const a = await first();
    await limit(a.session.inflatedSize + 2000);
    drive.log = [];
    const id = a.session.saveItem(null, draft({ title: "大きい", values: { Notes: "x".repeat(4000) } }));
    await vi.waitFor(() =>
      expect(a.sync.getSnapshot()).toMatchObject({ status: "error", detail: "too-large-to-send" }),
    );
    a.add("その後の編集");
    await a.quiet();
    expect(a.session.getSnapshot()).toMatchObject({ saveState: "saved", sync: { pending: true } });
    expect(uploads()).toEqual([]);

    const file = await a.relink(); // つなぎ直しても、置き直しても送らない
    for (const send of [() => a.sync.createInDrive(), () => a.sync.link(file, "use-device")])
      await expect(send()).rejects.toMatchObject({ code: "too-large-to-send" });
    expect(uploads()).toEqual([]);
    expect(a.session.link).toBeNull();

    a.session.remove(id);
    a.session.purge();
    await a.quiet();
    await limit(a.session.inflatedSize + 500);
    await a.sync.link(file, "use-device");
    await a.settled();
    expect(await read(current(), PASSWORD)).toEqual(["その後の編集", "共通"].sort());
    await a.session.lock();
  });

  it("送る側と受け取る側で、同じ大きさを数える（境界の前後）", async () => {
    const a = await first();
    a.add("送る項目");
    await a.settled();
    const size = a.session.inflatedSize;
    const { credentialsFromPassword } = await import("../../src/core/unlock/master-password");
    const open = async (max: number) => {
      await limit(max);
      return a.Vault.open(current().buffer as ArrayBuffer, await credentialsFromPassword(PASSWORD), "drive");
    };
    expect((await open(size)).inflatedSize).toBe(size);
    await expect(open(size - 1)).rejects.toMatchObject({ code: "too-large" });
    drive.log = [];
    const before = current();
    await a.sync.disconnect();
    await limit(size - 1);
    await a.sync.connect(TOKEN());
    await expect(a.sync.createInDrive()).rejects.toMatchObject({ code: "too-large-to-send" });
    expect(current()).toEqual(before);
    await limit(size);
    await a.sync.createInDrive();
    await a.settled();
    await a.session.lock();
  });

  it("受け取る側が断ったときは、ファイルの大きさとは別の理由になる", async () => {
    const a = await first();
    const planted = await tamper(current(), PASSWORD, (db) =>
      db.createEntry(db.getDefaultGroup()).fields.set("Notes", "x".repeat(20_000)),
    );
    await limit(10_000);
    put(planted);
    await a.sync.sync();
    expect(a.sync.getSnapshot()).toMatchObject({ status: "error", detail: "inflated" });
    expect(a.titles()).toEqual(["共通"]);
    await a.session.lock();
  });
});
