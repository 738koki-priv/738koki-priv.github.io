/** Drive との同期で起きた失敗の文言。 */
import { INFLATED, VaultError, isInflated, type VaultErrorCode } from "../core/errors";
import type { SyncSnapshot } from "../core/sync/controller";
import { OAuthError, type OAuthErrorCode } from "../core/sync/oauth";
import { errorMessage } from "./messages";

export const DRIVE_ERRORS = {
  auth: "接続の期限が切れました。つなぎ直してください。",
  missing: "Drive に保管庫が見つかりません。",
  retry: "Google Drive と通信できません。電波や接続を確かめて、もう一度試してください。",
  refused: "Google Drive に断られました。Drive の空き容量と、許可した権限を確かめてください。",
  local:
    "Drive の保管庫を取り込めませんでした。この端末の内容は変わっていません。繰り返すときは、設定の「同期をやめる」で切り、つなぎ直して、どちらの保管庫を使うかを選んでください。",
} as const;

const OAUTH_MESSAGES: Record<OAuthErrorCode, string> = {
  superseded: "新しく開いた Google の画面で続けてください。",
  denied: "Google Drive への接続を取りやめました。",
  scope: "Drive の権限が許可されませんでした。同意画面で Google Drive の項目にチェックを入れてください。",
  state: "接続をやり直してください。前に開いた認可画面の応答だった可能性があります。",
  timeout: "接続が完了しませんでした。もう一度試してください。",
  failed: "Google から応答を受け取れませんでした。時間をおいて、もう一度試してください。",
};
/** Drive のファイルを開けないときの案内。直し方まで伝える（相手にファイルを差し替えられた場合にも出るため） */
const UNREADABLE =
  "Drive の保管庫を開けませんでした（形式が違う、壊れている、または大きすぎます）。この端末の内容は変わっていません。心当たりがなければ、「同期をやめる」で切ってからつなぎ直し、「この端末の保管庫を使う」を選ぶと、この端末の内容で置き直せます。";

const TOO_LARGE_INSIDE =
  "Drive の保管庫が大きすぎるため、開きませんでした（展開後 8 MiB まで）。この端末の内容は変わっていません。ほかの端末で大きな内容を足した心当たりがあれば、その端末で減らしてから、同期してください。心当たりがなければ、設定の「同期をやめる」で切り、つなぎ直して「この端末の保管庫を使う」を選んでください。";

/** 同期の失敗を、画面に出す文言にする。 */
export function syncErrorMessage(state: Pick<SyncSnapshot, "error" | "detail">): string | null {
  if (!state.error) return null;
  if (state.error !== "local") return DRIVE_ERRORS[state.error];
  switch (state.detail) {
    case "retired-key":
    case "unknown-key":
    case "other-vault":
    case "too-large-to-send":
      return errorMessage(new VaultError(state.detail));
    case INFLATED:
      return TOO_LARGE_INSIDE;
    default:
      return isUnreadable(state.detail) ? UNREADABLE : DRIVE_ERRORS.local;
  }
}

const isUnreadable = (code: VaultErrorCode | null): boolean =>
  code === "unsupported" || code === "too-large" || code === "not-kdbx" || code === "corrupt";

/** Drive につなぐ操作の失敗を、画面に出す文言にする。 */
export function connectMessage(e: unknown): string {
  if (e instanceof OAuthError) return OAUTH_MESSAGES[e.code];
  if (isInflated(e)) return TOO_LARGE_INSIDE;
  return e instanceof VaultError && isUnreadable(e.code) ? UNREADABLE : errorMessage(e);
}

/** まだ保管庫のない端末で、Drive の保管庫を開けなかったとき。 */
export const openFirstMessage = (e: unknown): string =>
  isInflated(e)
    ? "Drive の保管庫が大きすぎるため、開きませんでした（展開後 8 MiB まで）。ほかの端末で、履歴や添付を減らしてください。"
    : errorMessage(e);
