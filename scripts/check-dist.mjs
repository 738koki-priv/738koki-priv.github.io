/** ビルド結果が CSP と禁止事項（仕様8節）を守っているかを調べる。違反があればビルドを失敗させる。 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const files = readdirSync("dist", { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => join(f.parentPath, f.name));
const problems = [];
const html = readFileSync("dist/index.html", "utf8");

if (!html.includes('http-equiv="Content-Security-Policy"')) problems.push("CSP がない");
if (/<script(?![^>]*\ssrc=)[^>]*>/i.test(html)) problems.push("インラインスクリプトがある");
if (/<style|\sstyle=|\son\w+=/i.test(html)) problems.push("インラインのスタイルまたはイベント属性がある");
if (/(?:src|href)="(?:https?:)?\/\//i.test(html)) problems.push("外部のファイルを読み込んでいる");

if (!/"\/index\.html","sha256-/.test(readFileSync("dist/sw.js", "utf8"))) problems.push("sw.js に一覧がない");

const ALLOWED_HOSTS = [
  "738koki-priv.github.io", // 自身の配信元（src/config.ts）
  "www.googleapis.com",
  "accounts.google.com",
  "www.w3.org", // SVG などの名前空間
  "github.com", // 設定画面から開く手引き
  "react.dev", // React のエラー番号の説明
  "example.com", // 取り込みのひな形に書いてある例
  "www.npmjs.com", // hash-wasm のエラー文中の案内
];
for (const file of files.filter((f) => /\.(js|css|html)$/.test(f))) {
  const body = readFileSync(file, "utf8");
  for (const [, host] of body.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) {
    if (!ALLOWED_HOSTS.includes(host)) problems.push(`${file}: 想定外の接続先 ${host}`);
  }
  if (/\bconsole\.(log|debug|info)\(/.test(body)) problems.push(`${file}: デバッグ出力が残っている`);
  if (/\blocalStorage\b|document\.cookie/.test(body))
    problems.push(`${file}: localStorage か Cookie を使っている`);
}
for (const file of files.filter((f) => /\.(kdbx|csv|map)$/.test(f)))
  problems.push(`配信してはいけないファイル ${file}`);

if (problems.length) {
  console.error(["配信物の検査で問題が見つかりました", ...new Set(problems)].join("\n - "));
  process.exit(1);
}
console.log(`配信物の検査: 問題なし（${files.length} ファイル）`);
