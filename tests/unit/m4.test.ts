import { beforeEach, describe, expect, it } from "vitest";
import { readImport } from "../../src/core/import/import";
import { Session } from "../../src/core/session/session";
import { store } from "../../src/core/storage/store";
import { finishDraft, validateDraft } from "../../src/core/vault/draft";
import { PASSWORD, draft, newVault, reopen } from "../helpers";

const NEXT = "a brand new master password";
const open = async () => {
  const s = new Session();
  await s.create(PASSWORD);
  return s;
};
beforeEach(() => store.clear());

describe("履歴", () => {
  it("以前の版を新しい順に示し、変わった項目を挙げ、戻せる", async () => {
    let v = await newVault();
    const id = v.save(null, draft({ title: "A", tags: ["x"], values: { Password: "p0", UserName: "u" } }));
    v.save(id, { ...v.draft(id)!, values: { Password: "p1", UserName: "u" } });
    v.save(id, { ...v.draft(id)!, title: "B", tags: [] });
    v = await reopen(v);
    const h = v.history(id);
    expect(h.map((x) => [x.title, x.changed])).toEqual([
      ["A", ["名前"]],
      ["A", ["パスワード"]],
    ]);
    expect(h[1]!.fields.find((f) => f.key === "Password")).toMatchObject({ protected: true, value: null });
    expect(v.readHistoryField(id, h[1]!.at, "Password")).toBe("p0");
    v.revert(id, h[1]!.at);
    expect(v.detail(id)).toMatchObject({ title: "A", tags: ["x"], historyCount: 3 });
    expect(v.readField(id, "Password")).toBe("p0");
    expect(v.readHistoryField(id, v.history(id)[0]!.at, "Title")).toBe("B");
    v.save(id, { ...v.draft(id)!, values: { Password: "p3" } });
    expect(v.readHistoryField(id, h[1]!.at, "Password")).toBe("p0"); // 戻した版とは別の実体
  });
});

describe("ごみ箱", () => {
  it("完全に消したものは、ほかの端末との統合でも戻らない", async () => {
    const a = await newVault();
    const [x, y, z] = ["x", "y", "z"].map((title) => a.save(null, draft({ title })));
    const b = await reopen(a);
    a.remove(x!);
    a.remove(y!);
    expect(
      a
        .trash()
        .map((t) => t.title)
        .sort(),
    ).toEqual(["x", "y"]);
    a.purge(z); // ごみ箱の外にあるものは消さない
    a.purge(x);
    expect(a.trash().map((t) => t.title)).toEqual(["y"]);
    a.merge(await reopen(b));
    a.purge();
    b.merge(await reopen(a));
    for (const v of [a, b]) {
      expect(v.trash()).toEqual([]);
      expect(v.list().map((i) => i.title)).toEqual(["z"]);
    }
  });
});

describe("取り込み", () => {
  const { drafts } = readImport("name,username,url,password,部署\nA,u,https://a,new,X\nB,,,b,");
  const seeded = async () => {
    const s = await open();
    const values = { UserName: "u", URL: "https://a", Password: "old", Notes: "残る" };
    s.saveItem(null, draft({ title: "A", tags: ["t"], values }));
    return s;
  };
  const titles = (s: Session) =>
    s
      .getSnapshot()
      .items.map((i) => i.title)
      .sort();

  it("スキップ・両方残す・上書き", async () => {
    const s = await seeded();
    const id = s.getSnapshot().items[0]!.id;
    expect(await s.importItems(drafts, "skip")).toEqual({ added: 1, updated: 0, skipped: 1 });
    expect(s.readField(id, "Password")).toBe("old");
    expect(await s.importItems(drafts.slice(0, 1), "both")).toMatchObject({ added: 1 });
    expect(titles(s)).toEqual(["A", "A", "B"]);
    await s.lock();

    await store.clear();
    const t = await seeded();
    const id2 = t.getSnapshot().items[0]!.id;
    expect(await t.importItems(drafts, "overwrite")).toEqual({ added: 1, updated: 1, skipped: 0 });
    const d = t.draft(id2)!;
    expect(d.values).toMatchObject({ Password: "new", Notes: "残る" });
    expect(d.extras).toEqual([{ key: "部署", value: "X", protected: false }]);
    expect(d.tags[0]).toBe("t");
    expect(d.tags[1]).toMatch(/^imported-\d{4}-\d\d-\d\d$/);
    expect(t.history(id2)).toHaveLength(1);
    await t.lock();
  });

  it("直前の写しから戻せる。戻したことも取り消せる", async () => {
    const s = await seeded();
    await s.importItems(drafts, "skip");
    const [snapshot] = await s.listSnapshots();
    await s.restoreSnapshot(snapshot!.takenAt);
    expect(titles(s)).toEqual(["A"]);
    await s.restoreSnapshot((await s.listSnapshots())[0]!.takenAt);
    expect(titles(s)).toEqual(["A", "B"]);
    await s.lock();
  });
});

describe("マスターパスワードの変更", () => {
  it("いまのパスワードを確かめてから変え、以後は新しいものだけで開く", async () => {
    const s = await open();
    s.saveItem(null, draft({ title: "A" }));
    await expect(s.changeMaster("wrong password!!", NEXT)).rejects.toMatchObject({ code: "wrong-password" });
    await expect(s.changeMaster(PASSWORD, "short")).rejects.toMatchObject({ code: "invalid-input" });
    await s.changeMaster(PASSWORD, NEXT);
    await s.lock();
    await expect(s.unlock(PASSWORD)).rejects.toMatchObject({ code: "wrong-password" });
    await s.unlock(NEXT);
    expect(s.getSnapshot().items).toHaveLength(1);
    await s.lock();
  });

  it("変える前の写しは、前のパスワードで戻せる", async () => {
    const s = await open();
    await s.importItems(readImport("name\nA").drafts, "skip");
    const [snapshot] = await s.listSnapshots();
    await s.changeMaster(PASSWORD, NEXT);
    await expect(s.restoreSnapshot(snapshot!.takenAt)).rejects.toMatchObject({ code: "wrong-password" });
    expect(s.getSnapshot().items).toHaveLength(1);
    await s.restoreSnapshot(snapshot!.takenAt, PASSWORD);
    expect(s.getSnapshot().items).toHaveLength(0);
    await s.lock();
  });
});

it("ワンタイムパスワードの秘密鍵を URI にそろえて保存する", () => {
  const d = draft({ title: "A", values: { otp: "GEZD GNBV", UserName: "u" } });
  expect(validateDraft(d)).toBeNull();
  expect(finishDraft(d).values["otp"]).toBe("otpauth://totp/A%3Au?secret=GEZDGNBV&issuer=A");
});
