import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config, isDriveConfigured } from "../../src/config";
import { AutoLock } from "../../src/core/session/autolock";
import { Session } from "../../src/core/session/session";
import { store } from "../../src/core/storage/store";
import { checkMasterPassword } from "../../src/core/unlock/master-password";
import { PASSWORD, draft, newVault } from "../helpers";

beforeEach(() => store.clear());

const settled = (s: Session) =>
  vi.waitFor(() => expect(s.getSnapshot().saveState).not.toBe("saving"), { timeout: 10_000 });

describe("Session", () => {
  it("作成→登録→ロック→解錠で内容が残る", async () => {
    const s = new Session();
    await s.boot();
    expect(s.getSnapshot().phase).toBe("setup");
    await s.create(PASSWORD);
    const id = s.saveItem(null, draft({ values: { Password: "p" } }));
    await s.lock(); // 保存の途中でロックしても、変更は失われない
    expect(s.getSnapshot()).toMatchObject({ phase: "locked", items: [] });
    expect(s.readField(id, "Password")).toBe("");
    await expect(s.unlock("wrong password!!")).rejects.toMatchObject({ code: "wrong-password" });
    await s.unlock(PASSWORD);
    expect(s.readField(id, "Password")).toBe("p");
    await s.lock();
  });

  it("ロック直後に解錠しても、直前の変更が入っている", async () => {
    const s = new Session();
    await s.create(PASSWORD);
    s.saveItem(null, draft());
    void s.lock();
    await s.unlock(PASSWORD);
    expect(s.getSnapshot().items).toHaveLength(1);
    await s.lock();
  });

  it("続けて変更しても、最後の状態が保存される", async () => {
    const s = new Session();
    await s.create(PASSWORD);
    for (let i = 0; i < 5; i++) s.saveItem(null, draft({ title: `項目${i}` }));
    await settled(s);
    await s.lock();
    await s.unlock(PASSWORD);
    expect(s.getSnapshot().items).toHaveLength(5);
    await s.lock();
  });

  it("保存に失敗したら変更をメモリに残し、再試行で書き込む", async () => {
    const s = new Session();
    await s.create(PASSWORD);
    const spy = vi.spyOn(store, "saveVault").mockRejectedValue(new Error("quota"));
    s.saveItem(null, draft());
    await settled(s);
    expect(s.getSnapshot().saveState).toBe("error");
    await expect(s.exportFile()).rejects.toMatchObject({ code: "storage" });
    spy.mockRestore();
    s.retrySave();
    await settled(s);
    expect(s.getSnapshot().saveState).toBe("saved");
    await s.lock();
  });

  it("読み込みに失敗したとき、いまの保管庫に触れない", async () => {
    const s = new Session();
    await s.create(PASSWORD);
    s.saveItem(null, draft({ title: "残る" }));
    const other = await (await newVault()).toBytes();
    await expect(s.importFile(other, "wrong password!!")).rejects.toMatchObject({ code: "wrong-password" });
    expect(s.getSnapshot().items.map((i) => i.title)).toEqual(["残る"]);
    await s.importFile(other, PASSWORD);
    expect(s.getSnapshot().items).toHaveLength(0);
    await s.lock();
  });

  it("端末に残るのは暗号化済みのバイト列だけ", async () => {
    const s = new Session();
    await s.create(PASSWORD);
    s.saveItem(null, draft({ title: "PLAINTEXT-TITLE", values: { Password: "PLAINTEXT-PW" } }));
    await s.lock();
    const saved = await store.loadVault();
    const str = Buffer.from(saved!.bytes).toString("latin1");
    expect(str).not.toContain("PLAINTEXT");
    expect(Object.keys(saved!)).toEqual(["bytes", "savedAt", "rev"]);
  });
});

describe("AutoLock", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
  afterEach(() => void vi.useRealTimers());
  const limits = { idleMs: 300_000, backgroundMs: 60_000 };

  it("無操作が続くとロックし、操作があれば延びる", () => {
    const lock = vi.fn();
    const a = new AutoLock(limits, lock);
    vi.advanceTimersByTime(299_000);
    a.activity();
    vi.advanceTimersByTime(299_000);
    expect(lock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(lock).toHaveBeenCalledOnce();
  });

  it("背面に1分いるとロックし、それより早く戻ればロックしない", () => {
    const lock = vi.fn();
    const a = new AutoLock(limits, lock);
    a.hidden();
    vi.advanceTimersByTime(59_000);
    a.visible();
    vi.advanceTimersByTime(59_000);
    expect(lock).not.toHaveBeenCalled();
    a.hidden();
    vi.advanceTimersByTime(60_000);
    expect(lock).toHaveBeenCalledOnce();
  });

  it("背面でタイマーが止まっていても、戻った時点でロックする", () => {
    const lock = vi.fn();
    const a = new AutoLock(limits, lock);
    a.hidden();
    vi.setSystemTime(Date.now() + 3_600_000); // タイマーは進めず時計だけ進める
    a.visible();
    expect(lock).toHaveBeenCalledOnce();
  });

  it("期限を過ぎてからの操作では延長せず、ロックする", () => {
    const lock = vi.fn();
    const a = new AutoLock(limits, lock);
    vi.setSystemTime(Date.now() + 300_000);
    a.activity();
    expect(lock).toHaveBeenCalledOnce();
  });

  it("背面ロックが「すぐ」なら即座にロックする", () => {
    const lock = vi.fn();
    new AutoLock({ ...limits, backgroundMs: 0 }, lock).hidden();
    vi.advanceTimersByTime(0);
    expect(lock).toHaveBeenCalledOnce();
  });
});

it("マスターパスワードの長さを文字数で判定する", () => {
  expect(checkMasterPassword("12345678901")).toBe("too-short");
  expect(checkMasterPassword("123456789012")).toBe("weak");
  expect(checkMasterPassword("🔑".repeat(11))).toBe("too-short");
  expect(checkMasterPassword("1234567890123456")).toBe("ok");
});

it("クライアントID がプレースホルダーの間は Drive を無効にする", () => {
  expect(isDriveConfigured("<クライアントID>.apps.googleusercontent.com")).toBe(false);
  expect(isDriveConfigured("123-abc.apps.googleusercontent.com")).toBe(true);
  expect(config.driveScope).toBe("https://www.googleapis.com/auth/drive.file");
});

/** 3回目のレビュー（2026-12-17）G-7 の受け入れテスト。 */
describe("復元の途中でロックが重なったとき", () => {
  const NEXT = "a brand new master password 2026";
  const LINK = { fileId: "f", revision: "1", syncedRev: 1 };

  /** 前のパスワードのバックアップと、パスワードを変えて Drive とつながった端末 */
  async function prepared() {
    const s = new Session();
    await s.create(PASSWORD);
    s.saveItem(null, draft({ title: "古い項目" }));
    const backup = (await s.exportFile()).bytes.slice(0);
    await s.changeMaster(PASSWORD, NEXT);
    s.saveItem(null, draft({ title: "変更後の項目" }));
    await s.flush();
    await s.setLink(LINK);
    return { s, backup };
  }
  const titles = (s: Session) =>
    s
      .getSnapshot()
      .items.map((i) => i.title)
      .sort();

  it("止めて、保管庫もパスワードもつながりも変えず、ロックのままにする", async () => {
    const { s, backup } = await prepared();
    const take = store.takeSnapshot.bind(store);
    let locked: Promise<void> | undefined;
    const spy = vi.spyOn(store, "takeSnapshot").mockImplementationOnce(async () => {
      locked = s.lock();
      return take();
    });
    await expect(s.importFile(backup, PASSWORD)).rejects.toMatchObject({ code: "locked" });
    spy.mockRestore();
    await locked;
    expect(s.getSnapshot()).toMatchObject({ phase: "locked", items: [] });
    expect(await store.loadLink()).toMatchObject(LINK);
    await expect(s.unlock(PASSWORD)).rejects.toMatchObject({ code: "wrong-password" });
    await s.unlock(NEXT);
    expect(titles(s)).toEqual(["古い項目", "変更後の項目"].sort());
    expect(s.link).toMatchObject(LINK);
    await s.lock();
  });

  it("書き込みの間にロックされたら、復元は済ませるが、開いた状態には戻さない", async () => {
    const { s, backup } = await prepared();
    const save = store.saveVault.bind(store);
    let locked: Promise<void> | undefined;
    const spy = vi.spyOn(store, "saveVault").mockImplementationOnce(async (...args) => {
      locked = s.lock();
      return save(...args);
    });
    await s.importFile(backup, PASSWORD);
    spy.mockRestore();
    await locked;
    expect(s.getSnapshot()).toMatchObject({ phase: "locked", items: [], sync: null });
    await expect(s.unlock(PASSWORD)).rejects.toMatchObject({ code: "wrong-password" });
    await s.unlock(NEXT); // マスターパスワードは、いまのまま
    expect(titles(s)).toEqual(["古い項目"]);
    await expect(s.changeMaster(NEXT, PASSWORD)).rejects.toMatchObject({ code: "reused-key" });
    await s.lock();
  });
});
