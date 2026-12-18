import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../src/config";
import type { SyncController as Controller } from "../../src/core/sync/controller";
import type { Session as SessionType } from "../../src/core/session/session";
import { authUrl, parseResponse } from "../../src/core/sync/oauth";
import { FakeDrive } from "../fake-drive";
import { PASSWORD, draft, newVault } from "../helpers";

const TOKEN = () => ({ value: "token-1", expiresAt: Date.now() + 3_600_000 });
let drive: FakeDrive;

interface Device {
  session: SessionType;
  sync: Controller;
  titles(): string[];
  settled(): Promise<void>;
}

/** 端末ごとに、別の IndexedDB とモジュールを持たせる。 */
async function device(): Promise<Device> {
  vi.resetModules();
  const idb = new IDBFactory();
  vi.stubGlobal("indexedDB", idb);
  const { Session } = await import("../../src/core/session/session");
  const { SyncController } = await import("../../src/core/sync/controller");
  const { store } = await import("../../src/core/storage/store");
  await store.loadVault(); // この端末の IndexedDB を開いておく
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
  };
}

/** Drive でつながった2台 */
async function pair(): Promise<[Device, Device]> {
  const a = await device();
  await a.session.create(PASSWORD);
  a.session.saveItem(null, draft({ title: "共通", values: { Password: "p0" } }));
  await a.sync.connect(TOKEN());
  expect(a.sync.getSnapshot().ask).toEqual({ kind: "choose", files: [] });
  await a.sync.createInDrive();
  await a.settled();
  const b = await device();
  await b.sync.connect(TOKEN());
  const { ask } = b.sync.getSnapshot();
  if (ask?.kind !== "choose") throw new Error("no candidates");
  expect(ask.files).toHaveLength(1);
  await b.sync.openFirst(ask.files[0]!, PASSWORD);
  await b.settled();
  return [a, b];
}

beforeEach(() => {
  drive = new FakeDrive();
  vi.stubGlobal("fetch", drive.fetch);
});

describe("2台の同期", () => {
  it("作成時に目印を付け、2台目が見つけて開ける", async () => {
    const [, b] = await pair();
    expect([...drive.files.values()][0]).toMatchObject({
      name: "vault.kdbx",
      appProperties: { vaultApp: "1" },
    });
    expect(b.titles()).toEqual(["共通"]);
  });

  it("交互の編集が双方に反映され、変更がなければ送り合わない", async () => {
    const [a, b] = await pair();
    a.session.saveItem(null, draft({ title: "A" }));
    await a.settled();
    await b.sync.sync();
    expect(b.titles()).toEqual(["A", "共通"]);
    b.session.saveItem(null, draft({ title: "B" }));
    await b.settled();
    await a.sync.sync();
    expect(a.titles()).toEqual(["A", "B", "共通"]);
    drive.log = [];
    for (const d of [a, b, a, b]) await d.sync.sync();
    expect(drive.log.filter((l) => l.includes("upload"))).toEqual([]);
  });

  it("両方をオフラインで編集してから同期しても、どちらの変更も失われない", async () => {
    const [a, b] = await pair();
    const id = a.session.getSnapshot().items[0]!.id;
    for (const [d, name] of [
      [a, "A"],
      [b, "B"],
    ] as const) {
      drive.failures = [0, 0, 0];
      d.session.saveItem(null, draft({ title: name }));
      const current = d.session.draft(id)!;
      d.session.saveItem(id, { ...current, values: { ...current.values, Password: `from-${name}` } });
      await vi.waitFor(
        () => expect(d.sync.getSnapshot()).toMatchObject({ status: "error", error: "retry" }),
        20_000,
      );
      expect(d.session.getSnapshot().sync?.pending).toBe(true);
    }
    drive.failures = [];
    await a.sync.sync();
    await b.sync.sync();
    await a.sync.sync();
    for (const d of [a, b]) {
      await d.settled();
      expect(d.titles()).toEqual(["A", "B", "共通"]);
    }
    expect(a.session.readField(id, "Password")).toBe(b.session.readField(id, "Password"));
  });

  it("送る直前に正本が変わっていたら、取り込んでから送る", async () => {
    const [a, b] = await pair();
    b.session.saveItem(null, draft({ title: "B" }));
    await b.settled();
    // A が版を確かめた直後ではなく、確かめる時点で B の変更が入っている
    a.session.saveItem(null, draft({ title: "A" }));
    await a.settled();
    expect(a.titles()).toEqual(["A", "B", "共通"]);
  });

  it("送っている間の編集も、続けて送る", async () => {
    const [a, b] = await pair();
    let once = false;
    drive.before = (method) => {
      if (method !== "PATCH" || once) return;
      once = true;
      a.session.saveItem(null, draft({ title: "途中" }));
    };
    a.session.saveItem(null, draft({ title: "先" }));
    await vi.waitFor(() => expect(once).toBe(true), 20_000);
    await a.settled();
    await b.sync.sync();
    expect(b.titles()).toEqual(["先", "共通", "途中"].sort());
  });

  it("取り込みの途中の編集も失わない", async () => {
    const [a, b] = await pair();
    b.session.saveItem(null, draft({ title: "B" }));
    await b.settled();
    drive.before = (_, path) => {
      if (!path.startsWith("/upload") && drive.log.at(-1) === "GET media") {
        drive.before = null;
        a.session.saveItem(null, draft({ title: "途中" }));
      }
    };
    await a.sync.sync();
    await a.settled();
    await b.sync.sync();
    expect(b.titles()).toEqual(["B", "共通", "途中"].sort());
    expect(a.titles()).toEqual(b.titles());
  });
});

describe("失敗と復旧", () => {
  it("一時的な失敗は再試行し、権限切れは再接続を待つ", async () => {
    const [a] = await pair();
    drive.failures = [503, 0];
    a.session.saveItem(null, draft({ title: "A" }));
    await a.settled();
    drive.tokens.clear();
    a.session.saveItem(null, draft({ title: "A2" }));
    await vi.waitFor(
      () => expect(a.sync.getSnapshot()).toMatchObject({ connected: false, error: "auth" }),
      20_000,
    );
    expect(a.session.getSnapshot().sync?.pending).toBe(true);
    drive.tokens.add("token-1");
    await a.sync.connect(TOKEN());
    await a.settled();
  });

  it("ロックすると止まり、開くと続きを同期する", async () => {
    const [a, b] = await pair();
    b.session.saveItem(null, draft({ title: "B" }));
    await b.settled();
    drive.before = (_, path) => {
      if (drive.log.at(-1) === "GET media" && path) void a.session.lock();
    };
    await a.sync.sync();
    expect(a.session.getSnapshot()).toMatchObject({ phase: "locked", items: [] });
    drive.before = null;
    await a.session.unlock(PASSWORD);
    await a.settled();
    expect(a.titles()).toEqual(["B", "共通"]);
  });

  it("正本が消えていたら、勝手に作り直さずに尋ねる", async () => {
    const [a] = await pair();
    [...drive.files.values()][0]!.trashed = true;
    await a.sync.sync();
    expect(a.sync.getSnapshot().ask).toEqual({ kind: "missing" });
    expect(drive.files.size).toBe(1);
    await a.sync.createInDrive();
    await a.settled();
    expect(drive.files.size).toBe(2);
  });

  it("端末のデータを消したら、接続も捨てる", async () => {
    const [a] = await pair();
    await a.session.eraseDevice();
    expect(a.sync.getSnapshot()).toMatchObject({ connected: false, ask: null });
    expect(a.session.getSnapshot()).toMatchObject({ phase: "setup", sync: null });
    expect(drive.files.size).toBe(1);
  });

  it("バックアップを復元したら、正本を上書きせずにつながりを切る", async () => {
    const [a] = await pair();
    await a.session.importFile(await (await newVault()).toBytes(), PASSWORD);
    expect(a.session.getSnapshot().sync).toBeNull();
    expect([...drive.files.values()][0]!.revision).toBe(1);
  });
});

describe("すでに保管庫のある端末をつなぐ", () => {
  const OTHER = "another master password";
  async function second(choice: "combine" | "use-drive" | "use-device") {
    const [a] = await pair();
    const c = await device();
    await c.session.create(OTHER);
    c.session.saveItem(null, draft({ title: "C" }));
    await c.sync.connect(TOKEN());
    const { ask } = c.sync.getSnapshot();
    if (ask?.kind !== "choose") throw new Error("no candidates");
    await c.sync.link(ask.files[0]!, choice);
    return { a, c };
  }

  it("まとめる: パスワードを尋ね、両方の項目を残し、正本のパスワードにそろえる", async () => {
    const { a, c } = await second("combine");
    expect(c.sync.getSnapshot().ask).toMatchObject({ kind: "password", choice: "combine" });
    await expect(c.sync.answerPassword("wrong password!!")).rejects.toMatchObject({ code: "wrong-password" });
    expect(c.titles()).toEqual(["C"]);
    await expect(c.sync.answerPassword(PASSWORD)).rejects.toMatchObject({ code: "confirm-key" });
    expect(c.titles()).toEqual(["C"]);
    await c.sync.answerPassword(PASSWORD, { accept: true });
    await c.settled();
    await a.sync.sync();
    for (const d of [a, c]) expect(d.titles()).toEqual(["C", "共通"]);
    await c.session.lock();
    await expect(c.session.unlock(OTHER)).rejects.toMatchObject({ code: "wrong-password" });
    await c.session.unlock(PASSWORD);
  });

  it("Drive の保管庫を使う: 手元の写しを取ってから置き換える", async () => {
    const { c } = await second("use-drive");
    await c.sync.answerPassword(PASSWORD, { accept: true });
    await c.settled();
    expect(c.titles()).toEqual(["共通"]);
    const { store } = await import("../../src/core/storage/store");
    expect(await store.loadSnapshots()).toHaveLength(1);
  });

  it("この端末の保管庫で置き換える: ほかの端末は新しいパスワードを尋ねる", async () => {
    const { a, c } = await second("use-device");
    await c.settled();
    expect(c.titles()).toEqual(["C"]);
    await a.sync.sync();
    expect(a.sync.getSnapshot().ask).toMatchObject({ kind: "password", choice: "sync" });
    expect(a.titles()).toEqual(["共通"]);
    await expect(a.sync.answerPassword(OTHER)).rejects.toMatchObject({ code: "unknown-key" });
    expect(a.titles()).toEqual(["共通"]);
    await a.sync.disconnect();
    await a.sync.connect(TOKEN());
    const { ask } = a.sync.getSnapshot();
    if (ask?.kind !== "choose") throw new Error("no candidates");
    await a.sync.link(ask.files[0]!, "use-drive", OTHER, { accept: true });
    await a.settled();
    expect(a.titles()).toEqual(["C"]);
  });
});

describe("マスターパスワードの変更と同期", () => {
  const NEXT = "a brand new master password";

  it("変えた端末が送り、ほかの端末は新しいパスワードを尋ねる", async () => {
    const [a, b] = await pair();
    await a.session.changeMaster(PASSWORD, NEXT);
    await a.settled();
    b.session.saveItem(null, draft({ title: "B" }));
    await vi.waitFor(() => expect(b.sync.getSnapshot().ask?.kind).toBe("password"), 20_000);
    await b.sync.answerPassword(NEXT);
    await b.settled();
    await b.session.lock();
    await b.session.unlock(NEXT);
    await b.settled();
    await a.sync.sync();
    expect(a.titles()).toEqual(["B", "共通"]);
  });

  /** A は B の変更を取り込まずに送り直す。B が新しいパスワードで同期すると、A にも届く */
  async function bringsBack(a: Device, b: Device) {
    expect(a.titles()).toEqual(["共通"]);
    expect(a.sync.getSnapshot().notice).toBe("old-password");
    await b.sync.sync();
    expect(b.sync.getSnapshot().ask?.kind).toBe("password");
    await b.sync.answerPassword(NEXT);
    await b.settled();
    expect(b.titles()).toEqual(["B", "共通"]);
    await a.sync.sync();
    await a.settled();
    expect(a.titles()).toEqual(["B", "共通"]);
  }

  it("変えた直後に、前のパスワードの正本が届いても、新しいパスワードを残す", async () => {
    const [a, b] = await pair();
    drive.failures = [0, 0, 0];
    await a.session.changeMaster(PASSWORD, NEXT);
    await vi.waitFor(() => expect(a.sync.getSnapshot().error).toBe("retry"), 20_000);
    b.session.saveItem(null, draft({ title: "B" }));
    await b.settled();
    await a.sync.sync();
    await a.settled();
    expect(a.sync.getSnapshot().ask).toBeNull();
    await bringsBack(a, b);
    await a.session.lock();
    await expect(a.session.unlock(PASSWORD)).rejects.toMatchObject({ code: "wrong-password" });
    await a.session.unlock(NEXT);
  });

  it("開き直した後なら前のパスワードを尋ね、それでも新しいパスワードを残す", async () => {
    const [a, b] = await pair();
    drive.failures = [0, 0, 0];
    await a.session.changeMaster(PASSWORD, NEXT);
    await vi.waitFor(() => expect(a.sync.getSnapshot().error).toBe("retry"), 20_000);
    await a.session.lock();
    b.session.saveItem(null, draft({ title: "B" }));
    await b.settled();
    await a.session.unlock(NEXT);
    await vi.waitFor(() => expect(a.sync.getSnapshot().ask?.kind).toBe("password"), 20_000);
    await a.sync.answerPassword(PASSWORD);
    await a.settled();
    await bringsBack(a, b);
    await a.session.lock();
    await a.session.unlock(NEXT);
  });
});

describe("認可", () => {
  it("drive.file だけを要求する", () => {
    const p = new URL(authUrl("s", false)).searchParams;
    expect(Object.fromEntries(p)).toEqual({
      client_id: config.googleClientId,
      redirect_uri: "https://738koki-priv.github.io/",
      response_type: "token",
      scope: "https://www.googleapis.com/auth/drive.file",
      state: "s",
    });
  });

  it("応答を読み、権限の不足・拒否・無関係なフラグメントを見分ける", () => {
    const ok = `#state=s&access_token=t&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent(config.driveScope)}`;
    expect(parseResponse(ok, 0)).toEqual({
      state: "s",
      error: null,
      token: { value: "t", expiresAt: 3_539_000 },
    });
    expect(parseResponse(ok.replace("drive.file", "drive.readonly"))).toMatchObject({
      token: null,
      error: "scope",
    });
    expect(parseResponse("#error=access_denied&state=s")).toEqual({
      state: "s",
      token: null,
      error: "denied",
    });
    expect(parseResponse("#foo")).toBeNull();
    expect(parseResponse("")).toBeNull();
  });
});
