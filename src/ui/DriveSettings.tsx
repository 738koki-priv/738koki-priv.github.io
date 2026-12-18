import { useRef, useState } from "react";
import type { SessionSnapshot } from "../core/session/session";
import { MAX_INFLATED_BYTES } from "../core/vault/engine";
import { useApp } from "./context";
import { DriveAsk } from "./DriveAsk";
import { formatDateTime } from "./format";
import { Icon } from "./Icon";
import { errorMessage } from "./messages";
import { connectMessage, syncErrorMessage } from "./drive-messages";
import { connectDrive, sync, useSync } from "./services";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

export function DriveSettings({ snap }: { snap: SessionSnapshot }) {
  const { confirm, session, toast } = useApp();
  const state = useSync();
  const [busy, setBusy] = useState(false);

  // Google の画面を閉じてしまったときのため、待っている間も押し直せる。状態を戻すのは、最後に押した分だけ
  const latest = useRef(0);
  const connect = async () => {
    const mine = ++latest.current;
    setBusy(true);
    try {
      await connectDrive();
    } catch (e) {
      toast({ text: connectMessage(e), tone: "error" });
    } finally {
      if (mine === latest.current) setBusy(false);
    }
  };
  const disconnect = async () => {
    const ok = await confirm({
      title: "Google Drive との同期をやめますか",
      body: "この端末の保管庫と、Drive 上のファイルは、どちらも残ります。",
      action: "同期をやめる",
    });
    if (!ok) return;
    await sync.disconnect().catch((e: unknown) => toast({ text: errorMessage(e), tone: "error" }));
  };

  return (
    <>
      {state.ask ? (
        <DriveAsk key={state.ask.kind} ask={state.ask} />
      ) : (
        <p className={s.note}>
          {!snap.sync
            ? "保管庫を暗号化したまま Google Drive に置き、ほかの端末とそろえます。このアプリが見られるのは、このアプリが作ったファイルだけです。"
            : state.status === "syncing"
              ? "同期しています…"
              : state.connected
                ? snap.sync.pending
                  ? "まだ Drive に送っていない変更があります。"
                  : "Drive とそろっています。"
                : `Drive に接続していません。${snap.sync.pending ? "まだ送っていない変更があります。" : ""}`}
        </p>
      )}
      {state.error && !state.ask && (
        <p className={shared.error} role="alert">
          <Icon name="alert" size={18} />
          {syncErrorMessage(state)}
        </p>
      )}
      {(snap.sync || state.connected) && session.inflatedSize > MAX_INFLATED_BYTES.drive * 0.75 && (
        <p className={s.note}>
          保管庫の大きさ：{(session.inflatedSize / 1024 / 1024).toFixed(1)} MiB（Drive に送れるのは、展開後{" "}
          {MAX_INFLATED_BYTES.drive / 1024 / 1024} MiB まで）。KeePassXC で履歴や添付を減らせます。
        </p>
      )}
      {snap.sync && <p className={s.note}>最終同期：{formatDateTime(snap.sync.syncedAt)}</p>}
      {busy && (
        <p className={s.note} role="status">
          Google の画面で続けてください。
        </p>
      )}
      <div className={s.rowButtons}>
        {!state.connected && (
          <button type="button" className={shared.primary} onClick={() => void connect()}>
            {busy
              ? "Google の画面をもう一度開く"
              : snap.sync
                ? "Drive につなぎ直す"
                : "Google Drive につなぐ"}
          </button>
        )}
        {state.connected && snap.sync && !state.ask && (
          <button
            type="button"
            className={shared.button}
            disabled={state.status === "syncing"}
            onClick={() => void sync.sync()}
          >
            いま同期する
          </button>
        )}
        {state.connected && !snap.sync && !state.ask && (
          <button type="button" className={shared.button} onClick={() => void sync.look()}>
            もう一度探す
          </button>
        )}
        {(snap.sync || state.connected) && (
          <button type="button" className={shared.quiet} onClick={() => void disconnect()}>
            {snap.sync ? "同期をやめる" : "接続をやめる"}
          </button>
        )}
      </div>
    </>
  );
}
