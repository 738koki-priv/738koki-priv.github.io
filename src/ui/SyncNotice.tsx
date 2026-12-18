import type { AbsorbNote } from "../core/storage/store";
import { nav } from "./nav";
import { sync } from "./services";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

const TEXT: Record<AbsorbNote, { title: string; body: string }> = {
  recovered: {
    title: "Drive の保管庫に、この端末の内容の一部がありませんでした",
    body: "Drive のファイルが前の版に戻されたか、ほかの端末に上書きされた可能性があります。この端末の内容と統合して、送り直しました。統合する前の状態は「自動の写し」に残してあります。",
  },
  "old-password": {
    title: "Drive の保管庫が、前のマスターパスワードのものに戻されていました",
    body: "取り込まずに、この端末の内容で送り直しました。マスターパスワードは変わっていません。ほかの端末で、前のパスワードのまま入れた変更は、その端末で新しいパスワードを入れて同期すると届きます。身に覚えがなければ、Google アカウントのパスワードと2段階認証、接続しているアプリを確かめてください。",
  },
  replaced: {
    title: "Drive の保管庫が置き換えられたため、この端末もその内容にしました",
    body: "ほかの端末で「この端末の保管庫を使う」が選ばれました。置き換える前のこの端末の内容は「自動の写し」から戻せます。",
  },
};

/** 同期で、利用者が知っておくべきことが起きたときの知らせ。閉じるまで、開き直しても残す。 */
export function SyncNotice({ notice }: { notice: AbsorbNote }) {
  const { title, body } = TEXT[notice];
  return (
    <div className={s.register} role="alert">
      <h2>{title}</h2>
      <p className={s.note}>{body}</p>
      <div className={s.rowButtons}>
        <button type="button" className={shared.primary} onClick={sync.dismissNotice}>
          分かりました
        </button>
        <button
          type="button"
          className={shared.button}
          onClick={() => void nav.leaveTo(() => nav.push({ view: "settings" }))}
        >
          設定を開く
        </button>
      </div>
    </div>
  );
}
