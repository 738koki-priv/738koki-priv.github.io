import { useState } from "react";
import { VaultError } from "../core/errors";
import type { LinkChoice, SyncSnapshot } from "../core/sync/controller";
import { useApp } from "./context";
import { formatDateTime } from "./format";
import { Icon } from "./Icon";
import { PasswordInput } from "./PasswordInput";
import { connectMessage, syncErrorMessage } from "./drive-messages";
import { connectDrive, sync, useSync } from "./services";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

/** 同期を進めるために、利用者の判断が要ることを尋ねる。一覧と設定画面の両方に出す。 */
export function DriveAsk({ ask }: { ask: NonNullable<SyncSnapshot["ask"]> }) {
  const { confirm, toast } = useApp();
  const state = useSync();
  const syncError = state.error;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<LinkChoice>("combine");
  const [fileId, setFileId] = useState(ask.kind === "choose" ? ask.files[0]?.id : undefined);
  const [password, setPassword] = useState("");

  const run = async (work: () => Promise<void>, done?: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      const { ask: next, status } = sync.getSnapshot();
      if (done && !next && status === "idle") toast({ text: done });
    } catch (e) {
      setError(connectMessage(e));
    } finally {
      setPassword("");
      setBusy(false);
    }
  };
  const otherAccount = (
    <button
      type="button"
      className={shared.button}
      disabled={busy}
      onClick={() => void run(() => connectDrive(true))}
    >
      別のアカウントでつなぐ
    </button>
  );
  const shown = error ?? (syncError && syncError !== "missing" && !busy ? syncErrorMessage(state) : null);
  const failure = shown && (
    <p className={shared.error} role="alert">
      <Icon name="alert" size={18} />
      {shown}
    </p>
  );

  if (ask.kind === "password") {
    const relinking = ask.choice !== "sync";
    const answer = () =>
      void run(async () => {
        try {
          await sync.answerPassword(password);
        } catch (e) {
          if (!(e instanceof VaultError && e.code === "confirm-key")) throw e;
          const ok = await confirm({
            title: "この端末のマスターパスワードを変えますか",
            body: "Drive の保管庫は、この保管庫で使ったことのないマスターパスワードのものです。続けると、この端末のマスターパスワードが、いま入力したパスワードに変わり、この端末の内容も、そのパスワードで暗号化して Drive に送ります。ほかの端末やアプリで自分が決めた、いま使っているマスターパスワードのときだけ、進めてください。前に使っていたパスワードなら、進めないでください。",
            action: "変える",
            danger: true,
          });
          if (ok) await sync.answerPassword(password, { accept: true });
        }
      }, "同期しました");
    return (
      <div className={s.register}>
        <h2>Drive の保管庫のマスターパスワード</h2>
        <p className={s.note}>
          {relinking
            ? "Drive の保管庫は、この端末と違うマスターパスワードで作られています。つなぐと、これからは、この端末でも同じパスワードを使います。心当たりがなければ、入力せずに「選び直す」を押し、「この端末の保管庫を使う」を選んでください。"
            : "Drive の保管庫は、この端末と違うマスターパスワードで暗号化されています。ほかの端末で、このアプリの中でマスターパスワードを変えたなら、新しいものを入力してください。この端末で変えた直後なら、前のものを入力してください（前のパスワードには戻りません）。どちらでもなければ、入力せずに、設定の「同期をやめる」で切り、つなぎ直して「この端末の保管庫を使う」を選んでください。"}
        </p>
        <PasswordInput
          label="Drive 側のマスターパスワード"
          value={password}
          onChange={setPassword}
          onEnter={() => password && answer()}
          disabled={busy}
        />
        {failure}
        <div className={s.rowButtons}>
          <button type="button" className={shared.primary} disabled={!password || busy} onClick={answer}>
            {busy ? "確認しています…" : "続ける"}
          </button>
          {relinking && (
            <button
              type="button"
              className={shared.button}
              disabled={busy}
              onClick={() => void run(sync.look)}
            >
              選び直す
            </button>
          )}
        </div>
      </div>
    );
  }

  if (ask.kind === "missing") {
    const replace = async () => {
      const ok = await confirm({
        title: "Drive に置き直しますか",
        body: "この端末の保管庫を、新しいファイルとして Drive に保存します。ほかの端末は、つなぎ直すまで同期されません。",
        action: "置き直す",
      });
      if (ok) await run(sync.createInDrive, "Drive に保存しました");
    };
    return (
      <div className={s.register}>
        <h2>Drive に保管庫が見つかりません</h2>
        <p className={s.note}>
          前と違う Google アカウントでつないだか、Drive
          上のファイルが削除されています。この端末の保管庫は残っています。
        </p>
        {failure}
        <div className={s.rowButtons}>
          {otherAccount}
          <button type="button" className={shared.button} disabled={busy} onClick={() => void replace()}>
            Drive に置き直す
          </button>
        </div>
      </div>
    );
  }

  if (ask.files.length === 0) {
    return (
      <div className={s.register}>
        <h2>Drive に保管庫を置く</h2>
        <p className={s.note}>
          この Google アカウントには、まだ保管庫がありません。この端末の保管庫を、暗号化したまま Drive
          に保存します。
        </p>
        {failure}
        <div className={s.rowButtons}>
          <button
            type="button"
            className={shared.primary}
            disabled={busy}
            onClick={() => void run(sync.createInDrive, "Drive に保存しました")}
          >
            {busy ? "保存しています…" : "Drive に保存する"}
          </button>
          {otherAccount}
        </div>
      </div>
    );
  }

  const file = ask.files.find((f) => f.id === fileId) ?? ask.files[0]!;
  const link = async () => {
    if (choice !== "combine") {
      const toDevice = choice === "use-drive";
      const ok = await confirm({
        title: toDevice ? "この端末の保管庫を置き換えますか" : "Drive の保管庫を置き換えますか",
        body: toDevice
          ? "この端末だけにある項目は消え、Drive の内容になります。"
          : "Drive だけにある項目は消え、この端末の内容になります。ほかの端末も、次の同期でこの内容になります。まだ送っていない変更がある端末は、その端末の内容と統合します。",
        action: "置き換える",
        danger: true,
      });
      if (!ok) return;
    }
    await run(() => sync.link(file, choice), "同期しました");
  };
  const options: [LinkChoice, string, string][] = [
    ["combine", "両方をまとめる", "どちらの項目も残します。迷ったらこれを選んでください。"],
    ["use-drive", "Drive の保管庫を使う", "この端末だけにある項目は消えます。"],
    ["use-device", "この端末の保管庫を使う", "Drive だけにある項目は消えます。"],
  ];
  return (
    <div className={s.register}>
      <h2>Drive に保管庫があります</h2>
      {ask.files.length > 1 ? (
        <fieldset className={s.choices}>
          <legend>つなぐ保管庫</legend>
          {ask.files.map((f) => (
            <label key={f.id} className={s.option}>
              <input
                type="radio"
                name="drive-file"
                checked={f.id === file.id}
                onChange={() => setFileId(f.id)}
              />
              <FileSummary name={f.name} modified={f.modified} size={f.size} />
            </label>
          ))}
        </fieldset>
      ) : (
        <p className={s.note}>
          {file.name}（{formatDateTime(file.modified)} 更新）
        </p>
      )}
      <fieldset className={s.choices}>
        <legend>この端末の保管庫との合わせ方</legend>
        {options.map(([value, title, note]) => (
          <label key={value} className={s.option}>
            <input
              type="radio"
              name="drive-choice"
              checked={choice === value}
              onChange={() => setChoice(value)}
            />
            <span>
              {title}
              <small>{note}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {failure}
      <div className={s.rowButtons}>
        <button type="button" className={shared.primary} disabled={busy} onClick={() => void link()}>
          {busy ? "つないでいます…" : "つなぐ"}
        </button>
        {otherAccount}
      </div>
    </div>
  );
}

export function FileSummary({ name, modified, size }: { name: string; modified: number; size: number }) {
  return (
    <span>
      {name}
      <small>
        {formatDateTime(modified)} 更新、{Math.max(1, Math.round(size / 1024))} KB
      </small>
    </span>
  );
}
