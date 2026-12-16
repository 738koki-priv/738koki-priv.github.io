# 保管庫

1人で使うパスワード管理アプリ（PWA）です。データは KDBX4 形式で端末内に暗号化して保存し、KeePassXC でも開けます。

M4（パスワード生成、ワンタイムパスワード、取り込み、ごみ箱、履歴、オフライン動作）までを実装しています。残りは M5（仕上げと利用者向け手引き）です。

## 開発

Node.js 22 以降が必要です。

```sh
npm ci
npm run dev          # 開発サーバー
npm run build        # 型検査、ビルド、配信物の検査（dist/）
npm run preview      # ビルド結果を手元で確認（CSP も有効）
```

## テスト

```sh
npm test             # 単体テスト
npm run test:compat  # KeePassXC との互換性（keepassxc-cli が必要）
npx playwright install chromium   # 初回だけ
npm run build && npm run test:e2e # 画面の操作
```

Ubuntu では `sudo apt-get install keepassxc` で `keepassxc-cli` が入ります。

## 設定値

配信元の URL と OAuth クライアントID は `src/config.ts` にまとめています。どれも秘密の値ではありません。変えるときは、Google Cloud 側の承認済みの生成元とリダイレクト URI も合わせて直してください。クライアントID を空にすると、ローカルモードだけで動きます。Client secret は使いません。リポジトリにも入れないでください。

## 配信

`main` に push すると、`.github/workflows/deploy.yml` がテストとビルドを行い、GitHub Pages に配信します。初回の前に、リポジトリの Settings → Pages で Source を「GitHub Actions」に切り替えてください。

## オフライン動作と更新

ビルドの最後に `scripts/build-sw.mjs` が、`dist/` の一覧とハッシュを入れた `sw.js` を作ります。利用者の端末では、新しい版は待機し、「更新する」を押したときだけ切り替わります。開発サーバーでは Service Worker を使いません。

## コードの分け方

| 場所                                   | 内容                                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------------- |
| `src/core/vault`                       | kdbxweb のラッパー、鍵導出の設定、項目の読み書き、タイプ別の項目定義（`schema.ts`） |
| `src/core/unlock`                      | マスターパスワードによる解錠、パスキー（WebAuthn PRF）によるクイック解錠            |
| `src/core/sync`                        | Google の認可、Drive API、同期の進行                                                |
| `src/core/generator`、`totp`、`import` | パスワード生成、ワンタイムパスワード、CSV の取り込み                                |
| `src/core/session`                     | 保管庫の開閉、保存、自動ロック                                                      |
| `src/core/storage`                     | IndexedDB                                                                           |
| `src/ui`                               | 画面                                                                                |

仕様から外れた判断や補足した判断は [docs/decisions.md](docs/decisions.md) にあります。
