import { VaultError, type VaultErrorCode } from "../core/errors";

const MESSAGES: Record<VaultErrorCode, string> = {
  "wrong-password": "パスワードが違います。大文字・小文字と、入力モードを確かめてください。",
  "not-kdbx": "KDBX 形式のファイルではありません。KeePass 系アプリの .kdbx ファイルを選んでください。",
  corrupt: "ファイルが壊れていて読み込めません。別のバックアップを試してください。",
  unsupported:
    "このファイルの暗号設定には対応していません。KeePassXC で標準の設定に変えてから読み込んでください。",
  busy: "別のタブかウィンドウで保管庫を開いています。そちらをロックするか閉じてから、もう一度開いてください。",
  "no-vault": "この端末に保管庫が見つかりません。ページを再読み込みしてください。",
  storage: "端末に保存できませんでした。空き容量と、プライベートブラウズでないことを確かめてください。",
  "invalid-input": "入力内容を確かめてください。",
  "bad-table": '表を読み取れません。引用符（"）が閉じていない行がないか確かめてください。',
  "no-header": "1行目に見出しが必要です。「名前」か「URL」の列を入れてください。",
  "no-rows": "見出しの下に、取り込む行がありません。",
  locked: "途中でロックしました。もう一度開くと続けます。",
  "quick-cancelled": "本人確認が完了しませんでした。もう一度試してください。",
  "quick-unsupported":
    "この環境では使えません。パスキーの保存先に、iPhone では「パスワード」、Windows では「Windows Hello」を選ぶと使えることがあります。",
  "quick-broken":
    "登録が使えなくなったため、解除しました。マスターパスワードで開いてから、もう一度登録してください。",
};

/** 例外の中身は機密値を含みうるため画面に出さず、種類に応じた文言だけを返す。 */
export function errorMessage(e: unknown): string {
  return e instanceof VaultError
    ? MESSAGES[e.code]
    : "処理を完了できませんでした。ページを再読み込みして、もう一度試してください。";
}
