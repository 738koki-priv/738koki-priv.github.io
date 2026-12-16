import type { Page } from "@playwright/test";
import { MASTER, addItem, createVault, expect, saved, test, toList, unlock } from "./helpers";

const rows = (page: Page) => page.locator("[data-item-row]");
const settings = (page: Page) => page.getByRole("button", { name: "設定" }).filter({ visible: true }).click();
const clip = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test("フォームで生成したパスワードを使い、単独の画面でも作れる", async ({ page, isMobile }) => {
  await createVault(page);
  await page
    .getByRole("button", { name: /^(追加|項目を追加)$/ })
    .filter({ visible: true })
    .click();
  await page.getByRole("main").getByRole("button", { name: "Web ログイン", exact: true }).click();
  await page.getByLabel("サービス名（必須）").fill("生成");
  await page.getByRole("button", { name: "パスワードを生成" }).click();
  await page.getByRole("slider").fill("32");
  await page.getByRole("button", { name: "このパスワードを使う" }).click();
  const password = await page.getByLabel("パスワード", { exact: true }).inputValue();
  expect(password).toHaveLength(32);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("button", { name: "パスワードをコピー" }).click();
  await expect.poll(() => clip(page)).toBe(password);
  await toList(page);
  await page
    .getByRole("button", { name: isMobile ? "生成" : "パスワードを作る", exact: true })
    .filter({ visible: true })
    .click();
  await page.getByLabel("記号").uncheck();
  await page.getByRole("button", { name: "コピー", exact: true }).click();
  await expect.poll(() => clip(page)).toMatch(/^[A-Za-z0-9]{32}$/);
});

test("ワンタイムパスワードを秘密鍵から登録し、コピーできる", async ({ page }) => {
  await createVault(page);
  await addItem(page, "Web ログイン", {
    "サービス名（必須）": "OTP",
    ワンタイムパスワード: "gezd gnbv gy3t qojq gezd gnbv gy3t qojq",
  });
  await page.clock.setFixedTime(59_000);
  // RFC 6238 の 59 秒のときの値（94287082）の下6桁
  await expect(page.getByRole("button", { name: "ワンタイムパスワード 287082 をコピー" })).toBeVisible();
  await page.getByRole("button", { name: "ワンタイムパスワードをコピー" }).click();
  await expect.poll(() => clip(page)).toBe("287082");
  await page.clock.setFixedTime(61_000);
  await expect(page.getByRole("button", { name: "ワンタイムパスワード 287082 をコピー" })).toHaveCount(0);
});

test("履歴を見て、以前の内容に戻す", async ({ page }) => {
  await createVault(page);
  await addItem(page, "Wi-Fi", { "呼び名（必須）": "自宅", パスワード: "old-pass" });
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await page.getByLabel("パスワード", { exact: true }).fill("new-pass");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("button", { name: /履歴を見る（1件）/ }).click();
  await page.getByRole("button", { name: /この後に変更：パスワード/ }).click();
  await page.getByRole("button", { name: "パスワードを表示" }).click();
  await expect(page.locator("dd").filter({ hasText: "old-pass" })).toBeVisible();
  await page.getByRole("button", { name: "この内容に戻す" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "この内容に戻す" }).click();
  await expect(page.getByRole("button", { name: /履歴を見る（2件）/ })).toBeVisible();
  await page.getByRole("button", { name: "パスワードをコピー" }).click();
  await expect.poll(() => clip(page)).toBe("old-pass");
});

test("ごみ箱から戻し、完全に消す", async ({ page }) => {
  await createVault(page);
  for (const name of ["残す", "消す"]) {
    await addItem(page, "Wi-Fi", { "呼び名（必須）": name });
    await page.getByRole("button", { name: "消去", exact: true }).click();
  }
  await settings(page);
  await page.getByRole("button", { name: "ごみ箱を開く" }).click();
  await page.getByRole("button", { name: "「残す」を元に戻す" }).click();
  await page.getByRole("button", { name: "ごみ箱を空にする" }).click();
  await page.getByRole("button", { name: "完全に消す", exact: true }).click();
  await expect(page.getByText("ごみ箱は空です")).toBeVisible();
  await page.goBack();
  await page.goBack();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("残す");
});

test("CSV を取り込み、写しから取り込む前に戻す", async ({ page }) => {
  await createVault(page);
  await addItem(page, "Web ログイン", {
    "サービス名（必須）": "A",
    "ユーザー名・メール": "u",
    URL: "https://a.jp",
  });
  await toList(page);
  await settings(page);
  await page.getByRole("button", { name: "CSV や表から取り込む" }).click();
  const csv = "name,url,username,password,note\nA,https://a.jp,u,secret-a,\nB,https://b.jp,u,secret-b,\n";
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "c.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText("2件を読み取りました")).toBeVisible();
  await expect(page.getByText("secret-a")).toHaveCount(0);
  await expect(page.getByText(/1件は、名前・ユーザー名・URL が登録済み/)).toBeVisible();
  await page.getByRole("button", { name: "1件を取り込む" }).click();
  await expect(page.getByText("追加 1件、重複のため見送り 1件")).toBeVisible();
  await expect(page.getByText(/いますぐ削除してください/)).toBeVisible();
  await page.getByRole("button", { name: "閉じる" }).click();
  await page.getByRole("button", { name: "この時点に戻す" }).first().click();
  await page.getByRole("button", { name: "戻す", exact: true }).click();
  await expect(page.getByText("1件の項目に戻しました")).toBeVisible();
  await page.goBack();
  await expect(rows(page)).toHaveCount(1);
});

test("ひな形を保存し、貼り付けた表の誤りを知らせる", async ({ page }) => {
  await createVault(page);
  await page.getByRole("button", { name: "CSV や表から取り込む" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "ひな形を保存" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("import-template.csv");
  const area = page.getByLabel(/Excel の表を見出しごと貼り付ける/);
  await area.fill("foo\tbar\n1\t2");
  await page.getByRole("button", { name: "貼り付けた表を読み取る" }).click();
  await expect(page.getByRole("alert")).toContainText("1行目に見出しが必要です");
  await area.fill("名前\t種類\tカード番号\nメイン\tクレジットカード\t4111111111111111");
  await page.getByRole("button", { name: "貼り付けた表を読み取る" }).click();
  await page.getByRole("button", { name: "1件を取り込む" }).click();
  await page.getByRole("button", { name: "閉じる" }).click();
  await expect(rows(page)).toContainText("メイン");
});

test("マスターパスワードを変える", async ({ page }) => {
  const next = "a brand new master password";
  await createVault(page);
  await settings(page);
  await page.getByRole("button", { name: "マスターパスワードを変更" }).click();
  const fill = async (current: string) => {
    await page.getByLabel("いまのマスターパスワード", { exact: true }).fill(current);
    await page.getByLabel("新しいマスターパスワード", { exact: true }).fill(next);
    await page.getByLabel("新しいマスターパスワード（もう一度）", { exact: true }).fill(next);
  };
  await fill("wrong password!!");
  await page.getByLabel(/紙に控えました/).check();
  await page.getByRole("button", { name: "変更する" }).click();
  await expect(page.getByRole("alert")).toContainText("パスワードが違います");
  await fill(MASTER);
  await page.getByRole("button", { name: "変更する" }).click();
  await expect(page.getByText("マスターパスワードを変更しました")).toBeVisible();
  await saved(page);
  await page.reload();
  await unlock(page);
  await expect(page.getByRole("alert")).toContainText("パスワードが違います");
  await unlock(page, next);
  await expect(page.getByRole("heading", { name: "まだ項目がありません" })).toBeVisible();
});
