import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** 通信先を増やすときは、ここを更新して docs/decisions.md に理由を残す（仕様8節）。 */
const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' https://www.googleapis.com https://oauth2.googleapis.com",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** 開発サーバーは HMR にインラインスクリプトを使うため、CSP はビルド結果にだけ入れる。 */
const cspMeta: Plugin = {
  name: "csp-meta",
  apply: "build",
  transformIndexHtml: () => [
    {
      tag: "meta",
      attrs: { "http-equiv": "Content-Security-Policy", content: CSP },
      injectTo: "head-prepend",
    },
  ],
};

/**
 * kdbxweb は Node 用に crypto と @xmldom/xmldom を require する。
 * ブラウザでは使われないため、空のモジュールに置き換えて配信物に含めない。
 */
const EMPTY = "\0empty-node-module";
const dropNodeModules: Plugin = {
  name: "drop-node-modules",
  enforce: "pre",
  resolveId: (id) => (id === "crypto" || id === "@xmldom/xmldom" ? EMPTY : null),
  load: (id) => (id === EMPTY ? "export default {};" : null),
};

const commit = () => {
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
};
const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };

export default defineConfig({
  base: "/",
  plugins: [dropNodeModules, react(), cspMeta],
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __COMMIT__: JSON.stringify(commit()),
    __BUILT_AT__: JSON.stringify(new Date().toISOString()),
  },
  build: {
    target: ["safari18.4", "chrome140", "edge140"],
    assetsInlineLimit: 0, // CSP に反するインライン化を避ける
    modulePreload: { polyfill: false },
  },
  worker: { format: "es" },
});
