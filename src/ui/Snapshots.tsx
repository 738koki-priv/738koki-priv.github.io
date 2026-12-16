import { useEffect, useState } from "react";
import { VaultError } from "../core/errors";
import type { SessionSnapshot } from "../core/session/session";
import { useApp } from "./context";
import { formatDateTime } from "./format";
import { Icon } from "./Icon";
import { MASTER_FOLLOWED, errorMessage } from "./messages";
import { PasswordInput } from "./PasswordInput";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

/** 同期の統合や取り込みの直前に、自動で取ってある写し（暗号化済み、直近5つ）。 */
export function Snapshots({ snap }: { snap: SessionSnapshot }) {
  const { session, confirm, toast } = useApp();
  const [list, setList] = useState<{ takenAt: number; savedAt: number }[]>([]);
  const [asking, setAsking] = useState<number | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => void session.listSnapshots().then(setList, () => setList([])), [session, snap.savedAt]);

  const restore = async (takenAt: number, given?: string) => {
    if (given === undefined) {
      const ok = await confirm({
        title: "この写しに戻しますか",
        body: `${formatDateTime(takenAt)} の時点に戻します。マスターパスワードは、いまのまま変わりません。いまの内容も写しとして残ります。${snap.sync ? "Google Drive との同期は止まります。つなぎ直すときに、どちらを使うか選べます。" : ""}`,
        action: "戻す",
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    setError(null);
    try {
      const { count, master } = await session.restoreSnapshot(takenAt, given);
      setAsking(null);
      toast({ text: `${count}件の項目に戻しました${master === "file" ? MASTER_FOLLOWED : ""}` });
    } catch (e) {
      if (given === undefined && e instanceof VaultError && e.code === "wrong-password") setAsking(takenAt);
      else setError(errorMessage(e));
    } finally {
      setPassword("");
      setBusy(false);
    }
  };

  if (list.length === 0)
    return <p className={s.note}>まだありません。同期の統合や取り込みの直前に、自動で残します。</p>;
  return (
    <div className={`${s.register} ${s.wide}`}>
      <p className={s.note}>
        同期の統合や取り込みの直前の状態を、直近5つまで、この端末に暗号化して残しています。
      </p>
      <ul className={s.snapshots}>
        {list.map(({ takenAt }) => (
          <li key={takenAt}>
            <span>{formatDateTime(takenAt)}</span>
            <button
              type="button"
              className={shared.quiet}
              disabled={busy}
              onClick={() => void restore(takenAt)}
            >
              この時点に戻す
            </button>
          </li>
        ))}
      </ul>
      {asking !== null && (
        <>
          <PasswordInput
            label="その時点のマスターパスワード"
            value={password}
            onChange={setPassword}
            onEnter={() => password && void restore(asking, password)}
            disabled={busy}
          />
          <div className={s.rowButtons}>
            <button
              type="button"
              className={shared.primary}
              disabled={!password || busy}
              onClick={() => void restore(asking, password)}
            >
              戻す
            </button>
            <button type="button" className={shared.button} disabled={busy} onClick={() => setAsking(null)}>
              やめる
            </button>
          </div>
        </>
      )}
      {error && (
        <p className={shared.error} role="alert">
          <Icon name="alert" size={18} />
          {error}
        </p>
      )}
    </div>
  );
}
