/**
 * セキュリティレビュー（2026-12-16）B-01 と S-02 の受け入れテスト。tests/unit/ に置く。
 * 修正前（0.5.0）は、4件とも失敗する（2件目からは、Vault#covers がないため）。
 *
 * kdbxweb は、空の保護フィールド（パスワードが空の項目など）を読み直すと、ただの文字列にする。
 * 「同じ内容か」の判定がこの違いを内容の違いとみなすと、内容が同じ項目どうしの統合で
 * 履歴が1件増え、更新日時が1秒進む。S-02 の「正本が手元を含むか」の判定も、同じ比較に頼る。
 */
import { expect, it, vi } from "vitest";

vi.mock("../../src/core/vault/argon2", () => ({
  runArgon2: vi.fn(async (req: { length: number }) => new Uint8Array(req.length)),
}));

import { draft, newVault, reopen } from "../helpers";

it("同じ内容どうしを統合しても、履歴も更新日時も増えない", async () => {
  const a = await newVault();
  // パスワードのないタイプも、空の Password を持つ
  const ids = [
    a.save(null, draft({ title: "パスワードなし", values: { UserName: "u" } })),
    a.save(null, draft({ type: "note", title: "メモ", values: { SecureText: "本文" } })),
    a.save(null, draft({ title: "パスワードあり", values: { Password: "p" } })),
  ];
  const before = ids.map((id) => a.detail(id)!);
  a.merge(await reopen(a)); // 同じ内容を、ファイルから読み直したもの
  ids.forEach((id, i) => {
    const after = a.detail(id)!;
    expect(after.historyCount, after.title).toBe(0);
    expect(Math.floor(after.modified / 1000), after.title).toBe(Math.floor(before[i]!.modified / 1000));
  });
});

it("作ったばかりの保管庫と、それを読み直したものは、互いに相手を含む", async () => {
  const a = await newVault();
  a.save(null, draft({ title: "パスワードなし", values: { UserName: "u" } }));
  a.save(null, draft({ type: "card", title: "カード", values: { CardNumber: "4111" } }));
  const b = await reopen(a);
  expect(b.covers(a)).toBe(true);
  expect(a.covers(b)).toBe(true);
});

it("含まれない内容があれば、含むとは言わない", async () => {
  const a = await newVault();
  const id = a.save(null, draft({ title: "X", values: { Password: "p0" } }));
  const old = await reopen(a);

  const added = await reopen(a);
  added.save(null, draft({ title: "追加" }));
  expect(added.covers(old)).toBe(true);
  expect(old.covers(added)).toBe(false); // 項目が足りない

  const edited = await reopen(a);
  edited.save(id, { ...edited.draft(id)!, values: { Password: "p1" } });
  expect(edited.covers(old)).toBe(true);
  expect(old.covers(edited)).toBe(false); // 古い

  const trashed = await reopen(a);
  trashed.remove(id);
  expect(trashed.covers(old)).toBe(true);
  expect(old.covers(trashed)).toBe(false); // ごみ箱に移したことが入っていない

  const purged = await reopen(trashed);
  purged.purge();
  expect(purged.covers(old)).toBe(true); // 消した記録がある
  expect(old.covers(purged)).toBe(false); // 完全に消したものが残っている

  const other = await newVault();
  expect(other.covers(a)).toBe(false); // もとが別
});

it("消した記録と置き換えの印が欠けていても、含むとは言わない", async () => {
  const a = await newVault();
  a.save(null, draft({ title: "残す" }));
  const old = await reopen(a);

  // 作ってから完全に消した項目。古い側には、項目も、消した記録もない
  const purged = await reopen(a);
  purged.remove(purged.save(null, draft({ title: "消す" })));
  purged.purge();
  expect(purged.covers(old)).toBe(true);
  expect(old.covers(purged)).toBe(false); // 置き換えると、消した記録を失う

  // 利用者が「この端末の保管庫を使う」で置き換えたときの印
  const reset = await reopen(a);
  reset.markReset();
  expect(reset.covers(old)).toBe(true);
  expect(old.covers(reset)).toBe(false); // 置き換えると、置き換えたことを失う
});
