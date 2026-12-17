import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { needsMasterPassword } from "../core/unlock/quick-unlock";
import { useApp } from "./context";
import { quickName } from "./device";
import { Icon, Keyhole } from "./Icon";
import { errorMessage } from "./messages";
import { PasswordInput } from "./PasswordInput";
import { reconnect } from "./services";
import s from "./Gate.module.css";

const canAutoFocus = window.matchMedia("(pointer: fine)").matches;

export function LockScreen({ notice }: { notice: string | null }) {
  const { session, settings } = useApp();
  const { quick, quickSupported, quickBlocked } = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
  );
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wantsMaster, setWantsMaster] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // 入力や解錠の途中で、自動の再接続のために画面を作り直さない
  const engaged = busy || password !== "";
  useEffect(() => {
    reconnect.hold(engaged);
    return () => reconnect.hold(false);
  }, [engaged]);

  const expired = !!quick && needsMasterPassword(quick, settings.masterEveryDays);
  const quickReady = !!quick && quickSupported && !quickBlocked && !expired;
  const showQuick = quickReady && !wantsMaster;

  const unlock = async (open: () => Promise<void>, after?: () => void) => {
    if (busy) return;
    reconnect.hold(true); // 開いている途中で、画面を移さない
    setBusy(true);
    setError(null);
    try {
      await open();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
      after?.();
    }
  };
  const withPassword = () => {
    if (!password) return;
    void unlock(
      () => session.unlock(password),
      () => requestAnimationFrame(() => input.current?.select()),
    );
  };

  const reason = quickBlocked
    ? "本人確認が3回続けて完了しなかったため、マスターパスワードで開いてください。何度も起きるときは、設定から登録し直してください。"
    : expired
      ? `忘れないように、${settings.masterEveryDays}日に一度はマスターパスワードで開きます。`
      : null;

  return (
    <main className={s.gate}>
      <div className={s.mark} data-busy={busy || undefined}>
        <Keyhole />
        <h1>ロック中</h1>
      </div>
      <div className={s.panel}>
        {notice && <p className={s.notice}>{notice}</p>}
        {showQuick ? (
          <>
            <p className={s.gateError} role="alert">
              {error && (
                <>
                  <Icon name="alert" size={18} />
                  {error}
                </>
              )}
            </p>
            <button
              type="button"
              className={s.doorButton}
              disabled={busy}
              autoFocus={canAutoFocus}
              onClick={() => void unlock(() => session.unlockQuick())}
            >
              {busy ? "開いています…" : `${quickName} で開く`}
            </button>
            <button
              type="button"
              className={s.ghost}
              disabled={busy}
              onClick={() => {
                setWantsMaster(true);
                setError(null);
              }}
            >
              マスターパスワードで開く
            </button>
          </>
        ) : (
          <>
            {reason && <p className={s.notice}>{reason}</p>}
            <PasswordInput
              ref={input}
              label="マスターパスワード"
              value={password}
              onChange={(v) => {
                setPassword(v);
                setError(null);
              }}
              onEnter={withPassword}
              disabled={busy}
              invalid={!!error && password !== ""}
              describedBy="unlock-error"
              autoFocus={canAutoFocus || wantsMaster}
            />
            <p id="unlock-error" className={s.gateError} role="alert">
              {error && (
                <>
                  <Icon name="alert" size={18} />
                  {error}
                </>
              )}
            </p>
            <button
              type="button"
              className={s.doorButton}
              disabled={!password || busy}
              onClick={withPassword}
            >
              {busy ? "開いています…" : "開く"}
            </button>
            {quickReady && (
              <button
                type="button"
                className={s.ghost}
                disabled={busy}
                onClick={() => {
                  setWantsMaster(false);
                  setPassword("");
                  setError(null);
                }}
              >
                {quickName} で開く
              </button>
            )}
          </>
        )}
      </div>
    </main>
  );
}
