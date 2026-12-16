/**
 * 「統合した結果は、どちらの端末の内容も含む」ことを確かめる（S-02 の前提）。
 * 崩れると、ふつうの同期なのに「この端末の内容が欠けていた」と誤って知らせ、送り合いも起きる。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../src/core/vault/argon2", () => ({
  runArgon2: vi.fn(async (req: { length: number }) => new Uint8Array(req.length)),
}));

import type { Vault } from "../../src/core/vault/vault";
import { draft, newVault, reopen } from "../helpers";

let now: number;
const pass = (ms: number) => vi.setSystemTime((now += ms));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime((now = 1_800_000_000_500));
});
afterEach(() => void vi.useRealTimers());

it("片方でごみ箱に入れ、もう片方で編集した項目を統合しても、移したほうの内容を含む", async () => {
  const a = await newVault();
  const id = a.save(null, draft({ title: "X", values: { Password: "p0" } }));
  const b = await reopen(a);
  pass(10_000);
  a.remove(id);
  pass(10_000);
  b.save(id, { ...b.draft(id)!, values: { Password: "p1" } });
  b.merge(await reopen(a));
  expect(b.trash().map((i) => i.id)).toEqual([id]);
  expect((await reopen(b)).covers(a)).toBe(true);
});

it("操作の順番によらず、統合した結果は両方の内容を含む", async () => {
  let seed = 20261216;
  const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 80; round++) {
    const base = await newVault();
    for (let i = 0; i < 3; i++)
      base.save(null, draft({ title: `I${i}`, values: i ? { Password: "p" } : {} }));
    const [a, b] = [await reopen(base), await reopen(base)];
    const log: string[] = [];
    for (let i = 0; i < 6; i++) {
      pass(pick(3) * 700); // 同じ秒の操作も混ぜる
      const onA = pick(2) === 0;
      log.push(`${onA ? "A" : "B"}:${act(onA ? a : b, pick)}`);
    }
    const before = await reopen(b);
    b.merge(await reopen(a));
    const merged = await reopen(b);
    expect(merged.covers(a), `A を含む ${log.join(" ")}`).toBe(true);
    expect(merged.covers(before), `B を含む ${log.join(" ")}`).toBe(true);
  }
});

function act(v: Vault, pick: (n: number) => number): string {
  const live = v.list()[pick(Math.max(1, v.list().length))]?.id;
  const trashed = v.trash()[0]?.id;
  switch (pick(6)) {
    case 0:
      v.save(null, draft({ title: "追加" }));
      return "add";
    case 1:
      if (live) v.save(live, { ...v.draft(live)!, values: { Password: `e${pick(9)}` } });
      return "edit";
    case 2:
      if (live) v.setFavorite(live, pick(2) === 0);
      return "favorite";
    case 3:
      if (live) v.remove(live);
      return "remove";
    case 4:
      if (trashed) v.restore(trashed);
      return "restore";
    default:
      v.purge();
      return "purge";
  }
}
