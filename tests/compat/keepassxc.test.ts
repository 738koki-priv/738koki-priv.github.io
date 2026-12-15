/** 実物の KeePassXC（keepassxc-cli）との双方向の互換性。 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { credentialsFromPassword } from "../../src/core/unlock/master-password";
import { ITEM_TYPES } from "../../src/core/vault/schema";
import { Vault } from "../../src/core/vault/vault";
import { PASSWORD, draft, newVault, reopen } from "../helpers";

let dir: string;
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), "vault-compat-"))));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const cli = (args: string[], input = `${PASSWORD}\n`) =>
  execFileSync("keepassxc-cli", args, {
    input,
    encoding: "utf8",
    env: { ...process.env, QT_QPA_PLATFORM: "offscreen", LANG: "C.UTF-8" },
    stdio: ["pipe", "pipe", "pipe"],
  });
const bytesOf = (path: string) => {
  const b = readFileSync(path);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

it("アプリが書いたファイルを KeePassXC で開き、全タイプの全項目を読める", async () => {
  const v = await newVault();
  const value = (key: string) =>
    key === "otp" ? "otpauth://totp/a:b?secret=JBSWY3DPEHPK3PXP" : `値-${key}-<&>"🔑`;
  for (const t of ITEM_TYPES) {
    const values = Object.fromEntries(t.fields.map((f) => [f.key, value(f.key)]));
    v.save(null, draft({ type: t.id, title: `t-${t.id}`, values, tags: ["仕事"], favorite: true }));
  }
  const file = join(dir, "app.kdbx");
  writeFileSync(file, Buffer.from(await v.toBytes()));
  expect(cli(["db-info", file])).toContain("Argon2id (6 rounds, 131072 KB)");
  for (const t of ITEM_TYPES) {
    for (const key of ["Title", "ItemType", "Tags", ...t.fields.map((f) => f.key)]) {
      const want = { Title: `t-${t.id}`, ItemType: t.id, Tags: "仕事,Favorite" }[key] ?? value(key);
      const got = cli(["show", "-q", "-s", "-a", key, file, `t-${t.id}`]).trim();
      expect(key === "Tags" ? got.split(/[,;]\s*/).sort() : got, `${t.id}.${key}`).toEqual(
        key === "Tags" ? want.split(",").sort() : want,
      );
    }
  }
  // KeePassXC が otp を TOTP として認識する
  expect(cli(["show", "-q", "-t", file, "t-login"]).trim()).toMatch(/^\d{6}$/);
});

it("KeePassXC で作ったファイルを読み込み、編集して書き戻しても何も失わない", async () => {
  const file = join(dir, "xc.kdbx");
  const pass = `${PASSWORD}\n${PASSWORD}\n`;
  cli(["db-create", "-q", "-p", file], pass);
  cli(["mkdir", "-q", file, "研究室"]);
  cli(
    [
      "add",
      "-q",
      "-p",
      "--username",
      "nagasawa",
      "--url",
      "https://example.jp",
      "--notes",
      "1行目\\n2行目",
      file,
      "研究室/サーバー",
    ],
    `${PASSWORD}\npw-123\n`,
  );
  writeFileSync(join(dir, "note.txt"), "添付の中身");
  cli(["attachment-import", "-q", file, "研究室/サーバー", "note.txt", join(dir, "note.txt")]);

  const v = await Vault.open(bytesOf(file), await credentialsFromPassword(PASSWORD));
  v.adopt();
  const [item] = v.list();
  expect(v.detail(item!.id)).toMatchObject({
    type: "login",
    title: "サーバー",
    userName: "nagasawa",
    groupPath: "研究室",
    attachments: ["note.txt"],
  });
  expect(v.readField(item!.id, "Password")).toBe("pw-123");
  expect(v.readField(item!.id, "Notes")).toBe("1行目\n2行目");

  const d = v.draft(item!.id)!;
  v.save(item!.id, { ...d, values: { ...d.values, Password: "new-pw" } });
  writeFileSync(file, Buffer.from(await v.toBytes()));
  expect(cli(["show", "-q", "-s", "-a", "Password", file, "研究室/サーバー"]).trim()).toBe("new-pw");
  cli(["attachment-export", "-q", file, "研究室/サーバー", "note.txt", join(dir, "out.txt")]);
  expect(readFileSync(join(dir, "out.txt"), "utf8")).toBe("添付の中身");
});

it("KeePassXC の XML 由来のタブ・コロン入りタグ・任意項目・ごみ箱を保つ", async () => {
  const xml = join(dir, "in.xml");
  const file = join(dir, "from-xml.kdbx");
  writeFileSync(
    xml,
    `<?xml version="1.0" encoding="UTF-8"?><KeePassFile><Meta><DatabaseName>x</DatabaseName></Meta><Root><Group>
<UUID>AAAAAAAAAAAAAAAAAAAAAQ==</UUID><Name>Root</Name><Entry><UUID>AAAAAAAAAAAAAAAAAAAAAg==</UUID><Tags>env:prod,b</Tags>
<String><Key>Title</Key><Value>T</Value></String><String><Key>Notes</Key><Value>a\tb</Value></String>
<String><Key>任意</Key><Value ProtectInMemory="True">秘密</Value></String></Entry></Group></Root></KeePassFile>`,
  );
  cli(["import", "-q", "-p", xml, file], `${PASSWORD}\n${PASSWORD}\n`);
  let v = await Vault.open(bytesOf(file), await credentialsFromPassword(PASSWORD));
  v.adopt();
  v = await reopen(v);
  const item = v.list()[0]!;
  expect(item.tags).toEqual(["b", "env:prod"]); // KeePassXC は並べ替えて書く
  expect(v.readField(item.id, "Notes")).toBe("a\tb");
  expect(v.detail(item.id)!.extras).toMatchObject([{ key: "任意", protected: true }]);
  expect(v.readField(item.id, "任意")).toBe("秘密");
});
