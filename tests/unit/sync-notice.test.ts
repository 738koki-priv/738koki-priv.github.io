/** 同期の知らせは、アプリを開き直しても、利用者が閉じるまで残る（S-01 の 7）。 */
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, expect, it, vi } from "vitest";
import { FakeDrive } from "../fake-drive";
import { PASSWORD, draft } from "../helpers";

const TOKEN = () => ({ value: "token-1", expiresAt: Date.now() + 3_600_000 });
let drive: FakeDrive;

/** アプリを開く。端末のデータ（IndexedDB）は、テストの間ずっと同じものを使う */
async function launch() {
  vi.resetModules();
  const { Session } = await import("../../src/core/session/session");
  const { SyncController } = await import("../../src/core/sync/controller");
  const session = new Session();
  const sync = new SyncController(session, [1, 1]); // 実物と同じく、boot より先に作る
  await session.boot();
  const settled = () =>
    vi.waitFor(
      () => {
        const s = session.getSnapshot();
        expect(s.saveState).toBe("saved");
        expect(s.sync?.pending).toBe(false);
        expect(sync.getSnapshot().status).toBe("idle");
      },
      { timeout: 20_000, interval: 10 },
    );
  return { session, sync, settled, notice: () => sync.getSnapshot().notice };
}

/** 正本を古い版に戻し、知らせが出た状態にする */
async function withNotice() {
  const app = await launch();
  await app.session.create(PASSWORD);
  await app.sync.connect(TOKEN());
  await app.sync.createInDrive();
  await app.settled();
  const [id, file] = [...drive.files.entries()][0]!;
  const old = file.bytes.slice();
  app.session.saveItem(null, draft({ title: "後から入れた項目" }));
  await app.settled();
  drive.put(old, id);
  await app.sync.sync();
  await app.settled();
  expect(app.notice()).toBe("recovered");
  return app;
}

beforeEach(() => {
  drive = new FakeDrive();
  vi.stubGlobal("fetch", drive.fetch);
  vi.stubGlobal("indexedDB", new IDBFactory());
});

it("開き直しても残り、閉じると、次に開いたときにも出ない", async () => {
  const first = await withNotice();
  await first.session.lock();

  const second = await launch();
  expect(second.notice()).toBe("recovered");
  await second.session.unlock(PASSWORD);
  expect(second.notice()).toBe("recovered");
  second.sync.dismissNotice();
  expect(second.notice()).toBeNull();
  await second.session.lock();

  expect((await launch()).notice()).toBeNull();
});

it("端末のデータを消したら、知らせも残さない", async () => {
  const app = await withNotice();
  await app.session.eraseDevice();
  expect(app.notice()).toBeNull();
  expect((await launch()).notice()).toBeNull();
});

/** 2回目のレビュー（2026-12-17）F-D・F-E の受け入れテスト。 */
const NEW = "a brand new master password 2026";

/** パスワードを変える前の版と、変えた後の古い版を用意した端末 */
async function withOldVersions() {
  const app = await launch();
  await app.session.create(PASSWORD);
  await app.sync.connect(TOKEN());
  await app.sync.createInDrive();
  await app.settled();
  const [id, file] = [...drive.files.entries()][0]!;
  const oldPassword = file.bytes.slice();
  await app.session.changeMaster(PASSWORD, NEW);
  await app.settled();
  const oldContent = drive.files.get(id)!.bytes.slice();
  app.session.saveItem(null, draft({ title: "後から入れた項目" }));
  await app.settled();
  const deliver = async (bytes: Uint8Array) => {
    drive.put(bytes, id);
    await app.sync.sync();
    await app.settled();
  };
  return {
    ...app,
    bringOldPassword: () => deliver(oldPassword.slice()),
    bringOldContent: () => deliver(oldContent.slice()),
  };
}

it("重い知らせは、閉じるまで、軽い知らせで上書きされない", async () => {
  const app = await withOldVersions();
  await app.bringOldPassword();
  expect(app.notice()).toBe("old-password");
  await app.bringOldContent();
  expect(app.notice()).toBe("old-password");
  await app.session.lock();

  const next = await launch();
  expect(next.notice()).toBe("old-password");
  await next.session.unlock(NEW);
  expect(next.notice()).toBe("old-password");
  await next.session.lock();
});

it("軽い知らせは重い知らせに上がり、閉じた後は、軽い知らせもふつうに出る", async () => {
  const app = await withOldVersions();
  await app.bringOldContent();
  expect(app.notice()).toBe("recovered");
  await app.bringOldPassword();
  expect(app.notice()).toBe("old-password");
  app.sync.dismissNotice();
  expect(app.notice()).toBeNull();
  await app.bringOldContent();
  expect(app.notice()).toBe("recovered");
  await app.session.lock();
});

it("知らせは、保管庫と同じ1回の書き込みで保存される", async () => {
  const app = await withOldVersions();
  const { store } = await import("../../src/core/storage/store");
  const save = vi.spyOn(store, "saveVault");
  const separate = vi.spyOn(store, "saveNotice");
  await app.bringOldPassword();
  expect(save.mock.calls.map(([, , note]) => note)).toContain("old-password");
  expect(separate).not.toHaveBeenCalled();
  await app.session.lock();
});

/** 3回目のレビュー（2026-12-17）G-6 の受け入れテスト。 */
it("先に開いてあった別のタブで解錠しても、残っていた知らせが出て、保存しても消えない", async () => {
  const a = await withOldVersions();
  const { store } = await import("../../src/core/storage/store");
  const b = await launch(); // 別のタブ。ロック画面のまま
  expect(b.notice()).toBeNull();
  await a.bringOldPassword();
  const { revision } = a.session.link!;
  await a.session.lock();
  expect(b.notice()).toBeNull();

  await b.session.unlock(NEW);
  expect(b.notice()).toBe("old-password");
  expect(b.session.link!.revision).toBe(revision); // つながりも、いまのものになる
  b.session.saveItem(null, draft({ title: "別のタブで追加" }));
  await vi.waitFor(() => expect(b.session.getSnapshot().saveState).toBe("saved"), { timeout: 20_000 });
  expect(await store.loadNotice()).toBe("old-password");
  expect(b.notice()).toBe("old-password");
  await b.session.lock();
});
