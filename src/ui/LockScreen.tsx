import { useRef, useState } from "react";
import { useApp } from "./context";
import { Icon, Keyhole } from "./Icon";
import { errorMessage } from "./messages";
import { PasswordInput } from "./PasswordInput";
import s from "./Gate.module.css";

const canAutoFocus = window.matchMedia("(pointer: fine)").matches;

export function LockScreen() {
  const { session } = useApp();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const unlock = async () => {
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      await session.unlock(password);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
      requestAnimationFrame(() => input.current?.select());
    }
  };

  return (
    <main className={s.gate}>
      <div className={s.mark} data-busy={busy || undefined}>
        <Keyhole />
        <h1>ロック中</h1>
      </div>
      <div className={s.panel}>
        <PasswordInput
          ref={input}
          label="マスターパスワード"
          value={password}
          onChange={(v) => {
            setPassword(v);
            setError(null);
          }}
          onEnter={() => void unlock()}
          disabled={busy}
          invalid={!!error}
          describedBy="unlock-error"
          autoFocus={canAutoFocus}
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
          onClick={() => void unlock()}
        >
          {busy ? "開いています…" : "開く"}
        </button>
      </div>
    </main>
  );
}
