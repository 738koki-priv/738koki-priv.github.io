import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { kdbxweb } from "../../src/core/vault/engine";
import type { Vault } from "../../src/core/vault/vault";
import { draft, newVault, reopen } from "../helpers";

const raw = (v: Vault) => (v as unknown as { db: kdbxweb.Kdbx }).db;
const passwords = (v: Vault, id: string) =>
  [...raw(v).getDefaultGroup().allEntries()]
    .find((e) => e.uuid.id === id)!
    .history.map((h) => (h.fields.get("Password") as kdbxweb.ProtectedValue).getText());
const edit = (v: Vault, id: string, password: string) =>
  v.save(id, { ...v.draft(id)!, values: { ...v.draft(id)!.values, Password: password } });

let now: number;
const pass = (seconds: number) => vi.setSystemTime((now += seconds * 1000));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime((now = 1_800_000_000_500)); // 秒の途中
});
afterEach(() => void vi.useRealTimers());

/** 同じ保管庫を持つ2台 */
async function pair() {
  const a = await newVault();
  const id = a.save(null, draft({ title: "X", values: { Password: "p0" } }));
  const b = await reopen(a);
  pass(10);
  return { a, b, id };
}

it("片側だけの編集が反映される", async () => {
  const { a, b, id } = await pair();
  edit(b, id, "p1");
  a.merge(b);
  expect(a.readField(id, "Password")).toBe("p1");
  expect(passwords(a, id)).toEqual(["p0"]);
});

it("両側で同じ項目を編集したら、新しいほうを採り、古いほうを履歴に残す", async () => {
  const { a, b, id } = await pair();
  edit(a, id, "from-a");
  pass(10);
  edit(b, id, "from-b");
  const [a2, b2] = [await reopen(a), await reopen(b)];
  a.merge(b2);
  b.merge(a2);
  for (const v of [a, b]) {
    expect(v.readField(id, "Password")).toBe("from-b");
    expect(passwords(v, id)).toEqual(["p0", "from-a"]);
  }
});

it("同じ秒に両側で編集しても、どちらも失わない", async () => {
  const { a, b, id } = await pair();
  edit(a, id, "from-a");
  edit(b, id, "from-b");
  a.merge(await reopen(b));
  expect([a.readField(id, "Password"), ...passwords(a, id)].sort()).toEqual(["from-a", "from-b", "p0"]);
  // 統合した結果を受け取った側も同じになる
  b.merge(await reopen(a));
  expect(b.readField(id, "Password")).toBe(a.readField(id, "Password"));
  expect(passwords(b, id)).toEqual(passwords(a, id));
});

it("オフラインで何度も編集した途中の版も、履歴に残る", async () => {
  const { a, b, id } = await pair();
  for (const p of ["a1", "a2", "a3"]) {
    edit(a, id, p);
    pass(10);
  }
  edit(b, id, "b1");
  const a2 = await reopen(a); // 読み直すと、kdbxweb は手元の編集かどうかを忘れる
  a2.merge(await reopen(b));
  expect(a2.readField(id, "Password")).toBe("b1");
  expect(passwords(a2, id)).toEqual(["p0", "a1", "a2", "a3"]);
});

it("変更のない統合を繰り返しても、履歴が増えない", async () => {
  const { a, id } = await pair();
  edit(a, id, "p1");
  for (let i = 0; i < 3; i++) a.merge(await reopen(a));
  expect(passwords(a, id)).toEqual(["p0"]);
});

it("片側の登録・消去と、もう片側の編集がそろう", async () => {
  const { a, b, id } = await pair();
  const added = a.save(null, draft({ title: "A だけ" }));
  a.remove(id);
  pass(10);
  const other = b.save(null, draft({ title: "B だけ" }));
  edit(b, id, "p1");
  a.merge(await reopen(b));
  expect(
    a
      .list()
      .map((i) => i.title)
      .sort(),
  ).toEqual(["A だけ", "B だけ"]);
  a.restore(id); // 消去した側にも、相手の編集が届いている
  expect(a.readField(id, "Password")).toBe("p1");
  expect([added, other].every((x) => a.detail(x))).toBe(true);
});

it("履歴は上限にそろう", async () => {
  const { a, b, id } = await pair();
  for (let i = 0; i < 9; i++) {
    edit(i % 2 ? a : b, id, `x${i}`);
    pass(2);
    edit(i % 2 ? b : a, id, `y${i}`);
    pass(2);
  }
  a.merge(await reopen(b));
  expect(passwords(a, id)).toHaveLength(10);
});

it("もとが別の保管庫は、同じ内容を重ねずに項目を足す", async () => {
  const a = await newVault();
  const b = await newVault();
  for (const v of [a, b]) v.save(null, draft({ title: "共通", values: { Password: "same" } }));
  a.save(null, draft({ title: "A" }));
  const inGroup = b.save(
    null,
    draft({ title: "B", tags: ["t"], extras: [{ key: "k", value: "v", protected: true }] }),
  );
  const group = raw(b).createGroup(raw(b).getDefaultGroup(), "仕事");
  raw(b).move(
    [...raw(b).getDefaultGroup().allEntries()].find((e) => e.uuid.id === inGroup)!,
    group,
  );
  b.remove(b.save(null, draft({ title: "ごみ箱" })));
  a.merge(b);
  b.dispose(); // 取り込んだ側は、元の保管庫を片付けても影響を受けない
  const result = await reopen(a);
  expect(
    result
      .list()
      .map((i) => i.title)
      .sort(),
  ).toEqual(["A", "B", "共通"]);
  const added = result.list().find((i) => i.title === "B")!;
  expect(result.detail(added.id)).toMatchObject({ groupPath: "仕事", tags: ["t"] });
  expect(result.readField(added.id, "k")).toBe("v");
});
