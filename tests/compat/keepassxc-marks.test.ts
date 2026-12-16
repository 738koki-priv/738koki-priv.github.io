/**
 * セキュリティレビュー（2026-12-16）S-01・S-02 の受け入れテスト。tests/compat/ に置く（keepassxc-cli が必要）。
 * 修正前（0.5.0）は失敗する（記録する機能がないため）。
 *
 * やめたマスターパスワードの記録と、置き換えの印は、KDBX の Meta/CustomData に置く。
 * KeePassXC で開いて保存しても消えないことを確かめる。消えると、S-01 の守りが外れる。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { credentialsFromPassword } from "../../src/core/unlock/master-password";
import { Vault } from "../../src/core/vault/vault";
import { draft, newVault } from "../helpers";

const NEXT = "a brand new master password";
let dir: string;
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), "vault-marks-"))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const cli = (args: string[], input: string) =>
  execFileSync("keepassxc-cli", args, {
    input,
    encoding: "utf8",
    env: { ...process.env, QT_QPA_PLATFORM: "offscreen", LANG: "C.UTF-8" },
    stdio: ["pipe", "pipe", "pipe"],
  });

it("KeePassXC で編集して保存しても、やめたパスワードの記録と置き換えの印が残る", async () => {
  const v = await newVault();
  v.save(null, draft({ title: "A" }));
  const old = v.copyPasswordHash();
  await v.changePassword(await credentialsFromPassword(NEXT));
  v.markReset();
  const file = join(dir, "marks.kdbx");
  writeFileSync(file, Buffer.from(await v.toBytes()));

  cli(["add", "-q", "--username", "u", file, "KeePassXC で足した項目"], `${NEXT}\n`);

  const b = readFileSync(file);
  const bytes = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const back = await Vault.open(bytes, await credentialsFromPassword(NEXT), "file");
  expect(
    back
      .list()
      .map((i) => i.title)
      .sort(),
  ).toEqual(["A", "KeePassXC で足した項目"]);
  expect(await back.isRetired(old)).toBe(true);
  expect(back.hasResetUnknownTo(await newVault())).toBe(true);
  // 読み直したものは、印を持つ元の保管庫から見て「知らない置き換え」ではない
  expect(back.hasResetUnknownTo(v)).toBe(false);
});
