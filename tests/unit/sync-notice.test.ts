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
