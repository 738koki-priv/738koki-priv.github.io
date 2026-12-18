import { useState } from "react";
import type { DriveFile } from "../core/sync/drive";
import { DriveError } from "../core/sync/drive";
import { FileSummary } from "./DriveAsk";
import { Icon } from "./Icon";
import { PasswordInput } from "./PasswordInput";
import { DRIVE_ERRORS, connectMessage, openFirstMessage } from "./drive-messages";
import { connectDrive, sync, useSync } from "./services";
import s from "./Gate.module.css";

/** 2台目以降の端末で、Drive にある保管庫を開く。 */
export function SetupDrive({
  notice,
  onNew,
  onBack,
}: {
  notice: string | null;
  onNew: () => void;
  onBack: () => void;
}) {
  const { connected, ask, status, error: syncError } = useSync();
  const [picked, setPicked] = useState<DriveFile | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(notice);

  const run = async (work: () => Promise<void>, message: (e: unknown) => string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof DriveError ? DRIVE_ERRORS[e.code] : message(e));
    } finally {
      setBusy(false);
    }
  };
  const connect = (other = false) => void run(() => connectDrive(other), connectMessage);

  const files = ask?.kind === "choose" ? ask.files : null;
  const file = picked ?? (files?.length === 1 ? files[0]! : null);
  const open = () => {
    if (!file || !password) return;
    void run(async () => {
      await sync.openFirst(file, password);
      void navigator.storage?.persist?.().catch(() => false);
    }, openFirstMessage);
  };
  const shown = error ?? (syncError && !busy ? DRIVE_ERRORS[syncError] : null);

  return (
    <div className={s.steps}>
      <h1>Google Drive の保管庫を開く</h1>
      {!connected ? (
        <>
          <p className={s.lead}>ほかの端末で使っているものと同じ Google アカウントでつないでください。</p>
          <button type="button" className={s.doorButton} disabled={busy} onClick={() => connect()}>
            {busy ? "Google の画面で続けてください" : "Google Drive につなぐ"}
          </button>
        </>
      ) : !files ? (
        <>
          <p className={s.lead} role="status">
            {status === "error" ? "保管庫を探せませんでした。" : "保管庫を探しています…"}
          </p>
          {status === "error" && (
            <button type="button" className={s.doorButton} onClick={() => void sync.look()}>
              もう一度探す
            </button>
          )}
        </>
      ) : files.length === 0 ? (
        <>
          <p className={s.lead}>
            この Google アカウントには保管庫がありません。新しく作るか、別のアカウントを試してください。
          </p>
          <button type="button" className={s.doorButton} onClick={onNew}>
            新しく作る
          </button>
          <button type="button" className={s.ghost} disabled={busy} onClick={() => connect(true)}>
            別のアカウントでつなぐ
          </button>
        </>
      ) : !file ? (
        files.map((f) => (
          <button key={f.id} type="button" className={s.fileButton} onClick={() => setPicked(f)}>
            <FileSummary name={f.name} modified={f.modified} size={f.size} />
          </button>
        ))
      ) : (
        <>
          <p className={s.lead}>
            <FileSummary name={file.name} modified={file.modified} size={file.size} />
          </p>
          <PasswordInput
            label="マスターパスワード"
            value={password}
            onChange={(v) => {
              setPassword(v);
              setError(null);
            }}
            onEnter={open}
            disabled={busy}
            invalid={!!error}
          />
          <button type="button" className={s.doorButton} disabled={!password || busy} onClick={open}>
            {busy ? "開いています…" : "開く"}
          </button>
        </>
      )}
      {shown && (
        <p className={s.gateError} role="alert">
          <Icon name="alert" size={18} />
          {shown}
        </p>
      )}
      <button type="button" className={s.ghost} disabled={busy && connected} onClick={onBack}>
        戻る
      </button>
    </div>
  );
}
