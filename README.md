# 保管庫

1人で使うパスワード管理アプリ（PWA）です。データは KDBX4 形式で端末内に暗号化して保存し、KeePassXC でも開けます。

仕様の M1〜M5 を実装しています。3回のセキュリティレビューの指摘を、0.6.0、0.8.0、0.9.0 で直しました。**0.9.0 の修正の確認を受けてください**（[対象と観点](docs/security-review.md)）。それまでは、本物のデータを入れないでください。

使い方は[利用者向けの手引き](docs/guide.md)にあります。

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

ビルドの最後に `scripts/build-sw.mjs` が、`dist/` の一覧とハッシュを入れた `sw.js` を作ります。利用者の端末では、新しい版を裏で用意し、「更新する」を押すまで前の版を表示します。開発サーバーでは Service Worker を使いません。

## 依存の更新

`npm outdated` で確かめ、公開から1週間以上たった版に上げます。理由は [docs/decisions.md](docs/decisions.md) の D-11 にあります。

```sh
npm install --save-exact --before=<1週間前の日付> <パッケージ名>
npm audit
```

更新したら、すべてのテストを通してから配信します。GitHub Actions のアクションも、コミットハッシュで固定したまま上げます。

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

## 文書

- [利用者向けの手引き](docs/guide.md)
- [判断の記録](docs/decisions.md)：仕様から外れた点と、補った点
- [セキュリティレビューの手引き](docs/security-review.md)
- 実機の確認項目：`docs/checklist-m1.md` 〜 `checklist-m9.md`
