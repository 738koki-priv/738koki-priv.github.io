import { useState } from "react";
import { MASTER_MIN, MASTER_RECOMMENDED, checkMasterPassword } from "../core/unlock/master-password";
import { useApp } from "./context";
import { Icon } from "./Icon";
import { errorMessage } from "./messages";
import { PasswordInput } from "./PasswordInput";
import { connectMessage } from "./drive-messages";
import { connectDrive, sync } from "./services";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

export function MasterChange({ linked }: { linked: boolean }) {
  const { session, updateSettings, toast } = useApp();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [written, setWritten] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setOpen(false);
    setCurrent("");
    setNext("");
    setAgain("");
    setWritten(false);
    setError(null);
  };
  const change = async () => {
    if (checkMasterPassword(next) === "too-short")
      return setError(`新しいパスワードは${MASTER_MIN}文字以上にしてください。`);
    if (next !== again) return setError("新しいパスワードの2回の入力が一致しません。");
    if (next === current) return setError("いまと同じパスワードです。");
    setBusy(true);
    setError(null);
    try {
      await session.changeMaster(current, next);
      updateSettings({ quickPromptClosed: false });
      close();
      if (linked && !sync.getSnapshot().connected) {
        toast({
          text: "変更しました。Drive につなぐと、ほかの端末にも反映されます",
          action: {
            label: "つなぐ",
            run: () =>
              void connectDrive().catch((e: unknown) => toast({ text: connectMessage(e), tone: "error" })),
          },
        });
      } else toast({ text: "マスターパスワードを変更しました" });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button type="button" className={shared.button} onClick={() => setOpen(true)}>
        マスターパスワードを変更
      </button>
    );
  }
  const strength = checkMasterPassword(next);
  return (
    <div className={`${s.register} ${s.wide}`}>
      <p className={s.note}>
        {linked && "ほかの端末では、次の同期のときに新しいパスワードの入力を求めます。"}
        生体認証や PIN
        の登録は、変更した後にもう一度必要です。書き出し済みのバックアップは、前のパスワードのままです。
      </p>
      <PasswordInput label="いまのマスターパスワード" value={current} onChange={setCurrent} disabled={busy} />
      <PasswordInput label="新しいマスターパスワード" value={next} onChange={setNext} disabled={busy} />
      {next && strength !== "ok" && (
        <p className={s.note}>
          {strength === "too-short"
            ? `あと${MASTER_MIN - [...next].length}文字必要です`
            : `使えますが短めです。${MASTER_RECOMMENDED}文字以上を勧めます`}
        </p>
      )}
      <PasswordInput
        label="新しいマスターパスワード（もう一度）"
        value={again}
        onChange={setAgain}
        disabled={busy}
      />
      <label className={s.checkbox}>
        <input type="checkbox" checked={written} onChange={(e) => setWritten(e.target.checked)} />
        新しいパスワードを紙に控えました。忘れると復旧できません。
      </label>
      {error && (
        <p className={shared.error} role="alert">
          <Icon name="alert" size={18} />
          {error}
        </p>
      )}
      <div className={s.rowButtons}>
        <button
          type="button"
          className={shared.primary}
          disabled={busy || !current || !next || !again || !written}
          onClick={() => void change()}
        >
          {busy ? "変更しています…" : "変更する"}
        </button>
        <button type="button" className={shared.button} disabled={busy} onClick={close}>
          やめる
        </button>
      </div>
    </div>
  );
}
