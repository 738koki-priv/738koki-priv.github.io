/** 専用のフォルダ（D-35）と、ロック中の自動の再接続（D-36）。 */
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authUrl, consumeReturn } from "../../src/core/sync/oauth";
import {
  RECONNECT_INTERVAL_MS,
  shouldReconnect,
  type ReconnectConditions,
} from "../../src/core/sync/reconnect";
import { FakeDrive } from "../fake-drive";
import { PASSWORD, draft } from "../helpers";

const SCOPE = "https://www.googleapis.com/auth/drive.file";
const TOKEN = (ms = 3_600_000) => ({ value: "token-1", expiresAt: Date.now() + ms });
let drive: FakeDrive;

async function launch() {
  vi.resetModules();
  const { Session } = await import("../../src/core/session/session");
  const { SyncController } = await import("../../src/core/sync/controller");
  const { SilentReconnect } = await import("../../src/core/sync/reconnect");
  const { store } = await import("../../src/core/storage/store");
  const session = new Session();
  const sync = new SyncController(session, [1, 1]);
  const env = { online: true, visible: true, triedAt: 0 };
  const depart = vi.fn<(account: string | undefined) => void>();
  const cancel = vi.fn<() => void>();
  const reconnect = new SilentReconnect(session, {
    hasToken: sync.hasToken,
    online: () => env.online,
    visible: () => env.visible,
    lastTriedAt: () => env.triedAt,
    markTried: (at) => (env.triedAt = at),
    depart,
    cancel,
  });
  const settled = () =>
    vi.waitFor(
      () => {
        expect(session.getSnapshot().saveState).toBe("saved");
        expect(session.getSnapshot().sync?.pending).toBe(false);
        expect(sync.getSnapshot().status).toBe("idle");
        expect(session.link?.account).toBe("me@example.com");
      },
      { timeout: 20_000, interval: 10 },
    );
  return { session, sync, store, reconnect, env, depart, cancel, settled };
}

/** 保管庫があり、Drive とつながった端末。このあと launch すると、開き直したのと同じ */
async function linked() {
  const app = await launch();
  await app.session.boot();
  await app.session.create(PASSWORD);
  await app.sync.connect(TOKEN());
  await app.sync.createInDrive();
  await app.settled();
  return app;
}

beforeEach(() => {
  drive = new FakeDrive();
  vi.stubGlobal("fetch", drive.fetch);
  vi.stubGlobal("indexedDB", new IDBFactory());
});

describe("専用のフォルダ", () => {
  const parentOf = (id: string) => drive.files.get(id)!.parents;

  it("初めて置くとフォルダが1つでき、置き直しても増えない。ごみ箱にあれば作り直す", async () => {
    const { session, sync, settled } = await linked();
    expect([...drive.folders.values()]).toMatchObject([
      {
        name: "MyVault",
        mimeType: "application/vnd.google-apps.folder",
        appProperties: { vaultApp: "folder" },
      },
    ]);
    const first = session.link!.fileId;
    expect(parentOf(first)).toEqual(["folder-1"]);

    // Drive の画面で名前を変えても、同じフォルダを使う
    drive.folders.get("folder-1")!.name = "別の名前";
    await sync.createInDrive();
    await settled();
    expect(drive.folders.size).toBe(1);
    expect(parentOf(session.link!.fileId)).toEqual(["folder-1"]);

    drive.folders.get("folder-1")!.trashed = true;
    await sync.createInDrive();
    await settled();
    expect(drive.folders.size).toBe(2);
    expect(parentOf(session.link!.fileId)).toEqual(["folder-2"]);
    await session.lock();
  });
});

describe("試みる条件", () => {
  const now = 1_800_000_000_000;
  const ok: ReconnectConditions = {
    phase: "locked",
    linked: true,
    hasToken: false,
    enabled: true,
    halted: false,
    online: true,
    visible: true,
    held: false,
    lastTriedAt: 0,
    now,
  };
  it("すべてそろえば試みる", () => {
    expect(shouldReconnect(ok)).toBe(true);
    expect(shouldReconnect({ ...ok, lastTriedAt: now - RECONNECT_INTERVAL_MS })).toBe(true);
  });
  it.each<[string, Partial<ReconnectConditions>]>([
    ["開いている", { phase: "unlocked" }],
    ["保管庫がない", { phase: "setup" }],
    ["Drive とつながっていない", { linked: false }],
    ["有効なトークンがある", { hasToken: true }],
    ["設定がオフ", { enabled: false }],
    ["止めている", { halted: true }],
    ["オフライン", { online: false }],
    ["画面が見えていない", { visible: false }],
    ["入力や解錠の途中", { held: true }],
    ["前の試みから5分たっていない", { lastTriedAt: now - RECONNECT_INTERVAL_MS + 1 }],
  ])("%s なら試みない", (_, lack) => {
    expect(shouldReconnect({ ...ok, ...lack })).toBe(false);
  });
});

describe("自動の再接続", () => {
  it("起動した直後に1回だけ試み、トークンを受け取るまで、開き直しても繰り返さない", async () => {
    await (await linked()).session.lock();

    const second = await launch(); // boot の前（描画の前）に試みる
    expect(await second.reconnect.attempt()).toBe(true);
    expect(second.depart).toHaveBeenCalledExactlyOnceWith("me@example.com");
    expect(await second.store.loadReconnectHalted()).toBe(true);

    const third = await launch(); // 戻ってこなかった。時間をおいても試みない
    expect(await third.reconnect.attempt()).toBe(false);
    await third.session.boot();
    await third.sync.connect(TOKEN()); // 手動でつないだ
    expect(await (await launch()).reconnect.attempt()).toBe(true);
  });

  it("つながっていない端末と、設定がオフの端末では試みない", async () => {
    const app = await linked();
    await app.session.lock();
    const { DEFAULT_SETTINGS } = await import("../../src/core/storage/store");
    await app.store.saveSettings({ ...DEFAULT_SETTINGS, autoReconnect: false });
    expect(await (await launch()).reconnect.attempt()).toBe(false);
    await app.store.saveSettings(DEFAULT_SETTINGS);
    await app.session.setLink(null);
    expect(await (await launch()).reconnect.attempt()).toBe(false);
  });

  it("開いている間にトークンが切れても移らず、ロックが終わってから試みる", async () => {
    const app = await linked();
    await app.sync.connect(TOKEN(50));
    await vi.waitFor(() => expect(app.sync.hasToken()).toBe(false));
    expect(await app.reconnect.attempt()).toBe(false);
    expect(app.depart).not.toHaveBeenCalled();

    app.session.saveItem(null, draft({ title: "ロックの直前" }));
    app.depart.mockImplementation(() => expect(app.session.info).toBeNull()); // 片付けが済んでいる
    await app.session.lock();
    await vi.waitFor(() => expect(app.depart).toHaveBeenCalledOnce());
    const next = await launch();
    await next.session.boot();
    await next.session.unlock(PASSWORD);
    expect(next.session.getSnapshot().items.map((i) => i.title)).toEqual(["ロックの直前"]);
    await next.session.lock();
  });

  it("条件を調べている間に操作が始まったら移らず、次の機会は残す", async () => {
    await (await linked()).session.lock();
    const app = await launch();
    const save = app.store.saveReconnectHalted;
    app.store.saveReconnectHalted = async (v) => {
      if (v) app.reconnect.hold(true);
      return save(v);
    };
    expect(await app.reconnect.attempt()).toBe(false);
    expect(app.depart).not.toHaveBeenCalled();
    expect(await app.store.loadReconnectHalted()).toBe(false);
  });

  it.each(["入力", "解錠"])("移り始めた後に%sがあれば、取りやめる", async (how) => {
    await (await linked()).session.lock();
    const app = await launch();
    await app.session.boot();
    expect(await app.reconnect.attempt()).toBe(true);
    if (how === "入力") app.reconnect.hold(true);
    else await app.session.unlock(PASSWORD);
    expect(app.cancel).toHaveBeenCalledOnce();
    await vi.waitFor(async () => expect(await app.store.loadReconnectHalted()).toBe(false));
    await app.session.lock();
  });
});

describe("アカウント", () => {
  it("同期できた後に1回だけ尋ね、最終同期時刻を動かさず、同期しても消えない", async () => {
    const { session, sync, settled } = await linked();
    expect(drive.abouts).toBe(1);
    const at = session.getSnapshot().sync!.syncedAt;
    expect(session.link!.syncedAt).toBe(at);
    session.saveItem(null, draft({ title: "追加" }));
    await settled();
    await sync.sync();
    expect(session.link!.account).toBe("me@example.com");
    expect(drive.abouts).toBe(1);
    await sync.disconnect();
    expect(session.link).toBeNull();
    await session.lock();
  });

  it("尋ねられなくても同期は続き、アカウントの指定なしで試みる", async () => {
    drive.account = null;
    const app = await launch();
    await app.session.boot();
    await app.session.create(PASSWORD);
    await app.sync.connect(TOKEN());
    await app.sync.createInDrive();
    await vi.waitFor(() => expect(drive.abouts).toBe(1));
    expect(app.sync.getSnapshot()).toMatchObject({ status: "idle", error: null, connected: true });
    await app.session.lock();
    const next = await launch();
    expect(await next.reconnect.attempt()).toBe(true);
    expect(next.depart).toHaveBeenCalledWith(undefined);
  });
});

describe("画面を出さない認可の要求と応答", () => {
  afterEach(() => void vi.unstubAllGlobals());
  const back = (hash: string, expected: string | null) => {
    const saved = new Map(expected ? [["oauth-state", expected]] : []);
    vi.stubGlobal("location", { hash, pathname: "/" });
    vi.stubGlobal("history", { state: null, replaceState: vi.fn() });
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => saved.get(k) ?? null,
      removeItem: (k: string) => saved.delete(k),
    });
    const result = consumeReturn();
    expect(history.replaceState).toHaveBeenCalledWith(null, "", "/"); // フラグメントは必ず消す
    expect(saved.size).toBe(0);
    return result;
  };
  const good = (state: string, scope = SCOPE) =>
    `#state=${state}&access_token=abc&expires_in=3599&scope=${encodeURIComponent(scope)}`;

  it("prompt=none と login_hint を付ける", () => {
    const p = new URL(authUrl("silent.s", false, { account: "me@example.com" })).searchParams;
    expect(p.get("prompt")).toBe("none");
    expect(p.get("login_hint")).toBe("me@example.com");
    expect(p.get("scope")).toBe(SCOPE);
    expect(new URL(authUrl("silent.s", false, {})).searchParams.has("login_hint")).toBe(false);
  });
  it("state が合うトークンだけを使う", () => {
    expect(back(good("silent.a"), "silent.a")).toMatchObject({ kind: "silent", token: { value: "abc" } });
    expect(back(good("silent.a"), "silent.b")).toEqual({ kind: "silent", token: null });
    expect(back(good("silent.a"), null)).toEqual({ kind: "silent", token: null });
  });
  it("エラーと、権限の足りない応答は、知らせずに捨てる", () => {
    const refused = "#error=interaction_required&state=silent.a";
    expect(back(refused, "silent.a")).toEqual({ kind: "silent", token: null });
    expect(back(good("silent.a", "openid"), "silent.a")).toEqual({ kind: "silent", token: null });
  });
});
