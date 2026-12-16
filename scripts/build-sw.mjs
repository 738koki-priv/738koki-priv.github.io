/** dist の中身から、Service Worker のキャッシュ一覧を作る。 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const files = readdirSync("dist", { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => join(f.parentPath, f.name))
  .filter((f) => relative("dist", f) !== "sw.js")
  .sort()
  .map((f) => [
    `/${relative("dist", f).split(sep).join("/")}`,
    `sha256-${createHash("sha256").update(readFileSync(f)).digest("base64")}`,
  ]);
const version = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 12);

writeFileSync(
  "dist/sw.js",
  readFileSync("scripts/sw-template.js", "utf8")
    .replace("__VERSION__", version)
    .replace("__FILES__", JSON.stringify(files)),
);
console.log(`Service Worker: ${files.length} ファイル、版 ${version}`);
