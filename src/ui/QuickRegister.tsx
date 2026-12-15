import { useEffect, useRef, useState } from "react";
import { VaultError } from "../core/errors";
import type { PendingQuick } from "../core/session/session";
import { useApp } from "./context";
import { deviceName, passkeyNote, quickName } from "./device";
import { Icon } from "./Icon";
import { errorMessage } from "./messages";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

/** クイック解錠の登録ボタン。一覧の案内と設定画面の両方で使う。 */
export function QuickRegister({ again = false, onClose }: { again?: boolean; onClose?: () => void }) {
  const { session, toast, updateSettings } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingQuick | null>(null);

  // 続きを押さずに画面を離れたら、作りかけのパスキーを片付ける
  const left = useRef<PendingQuick | null>(null);
  left.current = pending;
  useEffect(() => () => void (left.current && session.cancelQuick(left.current)), [session]);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = pending
        ? await session.finishQuick(pending).then(() => null)
        : await session.registerQuick(deviceName);
      setPending(next);
      if (!next) {
        updateSettings({ quickPromptClosed: false }); // 登録が失われたときに、もう一度案内できるようにする
        toast({ text: `次から ${quickName} で開けます` });
      }
    } catch (e) {
      if (!(e instanceof VaultError && e.code === "quick-cancelled")) setPending(null);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={s.register}>
      <p className={s.note}>{pending ? "もう一度本人確認をすると、登録が終わります。" : passkeyNote}</p>
      {error && (
        <p className={shared.error} role="alert">
          <Icon name="alert" size={18} />
          {error}
        </p>
      )}
      <div className={s.rowButtons}>
        <button
          type="button"
          className={again ? shared.button : shared.primary}
          disabled={busy}
          onClick={() => void run()}
        >
          {busy ? "確認しています…" : pending ? "登録を終える" : again ? "登録し直す" : "登録する"}
        </button>
        {onClose && (
          <button type="button" className={shared.quiet} disabled={busy} onClick={onClose}>
            あとで
          </button>
        )}
      </div>
    </div>
  );
}
