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
