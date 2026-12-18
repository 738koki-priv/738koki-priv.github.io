import type { SessionSnapshot } from "../core/session/session";
import { useApp } from "./context";
import { formatRecent } from "./format";
import { Icon, type IconName } from "./Icon";
import { connectMessage } from "./drive-messages";
import { connectDrive, sync, useSync } from "./services";
import s from "./Workspace.module.css";

/** 同期の状態と最終同期時刻。押すと、その状態で次にすることができる。 */
export function SyncStatus({ snap, onOpen }: { snap: SessionSnapshot; onOpen: () => void }) {
  const { session, toast } = useApp();
  const state = useSync();
  const connect = () => {
    connectDrive().catch((e: unknown) => toast({ text: connectMessage(e), tone: "error" }));
  };

  let icon: IconName = "check";
  let text: string;
  let action = onOpen;
  let bad = false;
  if (snap.saveState === "error") {
    [icon, text, action, bad] = ["alert", "保存できていません。再試行", session.retrySave, true];
  } else if (!snap.sync && snap.saveState === "saving") {
    [icon, text] = ["device", "保存しています…"];
  } else if (!snap.sync) {
    [icon, text] = ["device", `この端末のみに保存 ${formatRecent(snap.savedAt)}`];
  } else if (state.ask) {
    [icon, text, bad] = ["alert", "同期の確認が必要です", true];
  } else if (!state.connected) {
    const when = snap.sync.pending ? "未同期の変更あり" : `最終同期 ${formatRecent(snap.sync.syncedAt)}`;
    [icon, text, action] = ["cloudOff", `Drive 未接続（${when}）`, connect];
  } else if (state.status === "error" || state.status === "waiting") {
    [icon, text, action, bad] = ["alert", "同期できていません。再試行", () => void sync.sync(), true];
  } else if (state.status === "syncing" || snap.saveState === "saving") {
    [icon, text] = ["cloud", "同期しています…"];
  } else if (snap.sync.pending) {
    [icon, text, action] = ["cloudOff", "未同期の変更あり", () => void sync.sync()];
  } else {
    [icon, text, action] = ["cloud", `同期済み ${formatRecent(snap.sync.syncedAt)}`, () => void sync.sync()];
  }
  return (
    <button type="button" className={bad ? `${s.status} ${s.statusError}` : s.status} onClick={action}>
      <Icon name={icon} size={16} />
      <span aria-live="polite">{text}</span>
    </button>
  );
}
