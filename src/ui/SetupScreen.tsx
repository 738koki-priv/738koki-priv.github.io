import { useState } from "react";
import { MASTER_MIN, MASTER_RECOMMENDED, checkMasterPassword } from "../core/unlock/master-password";
import { VaultError } from "../core/errors";
import { useApp } from "./context";
import { isIPhone } from "./device";
import { Icon, Keyhole } from "./Icon";
import { errorMessage } from "./messages";
import { PasswordInput } from "./PasswordInput";
import { SecretText } from "./SecretText";
import { FilePicker, isTooLarge } from "./FilePicker";
import { SetupDrive } from "./SetupDrive";
import { isDriveConfigured } from "../config";
import s from "./Gate.module.css";

type Step = "choose" | "password" | "paper" | "import" | "drive";

const isStandalone = window.matchMedia("(display-mode: standalone)").matches;

interface Props {
  /** 認可ページから戻ってきたところなら、Drive の保管庫を開く手順から始める */
  resumeDrive: boolean;
  notice: string | null;
}

export function SetupScreen({ resumeDrive, notice }: Props) {
  const { session, toast } = useApp();
  const [step, setStep] = useState<Step>(resumeDrive ? "drive" : "choose");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [written, setWritten] = useState(false);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = (next: Step) => {
    setStep(next);
    setError(null);
    if (next === "choose") {
      setPassword("");
      setAgain("");
      setFile(null);
    }
  };

  const submitPassword = () => {
    if (checkMasterPassword(password) === "too-short") setError(`${MASTER_MIN}文字以上にしてください。`);
    else if (password !== again) setError("2回の入力が一致しません。もう一度入力してください。");
    else go("paper");
  };

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      void navigator.storage?.persist?.().catch(() => false); // ブラウザによる自動削除を避ける
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  const create = () => run(() => session.create(password));
  const importVault = () =>
    run(async () => {
      if (!file) return;
      const { count, upgraded } = await session.importFile(await file.arrayBuffer(), password);
      // ロック解除に伴う表示の切り替えが済んでから知らせる
      setTimeout(
        () =>
          toast({ text: `${count}件の項目を読み込みました${upgraded ? "。暗号の設定を強化しました" : ""}` }),
        300,
      );
    });

  const strength = checkMasterPassword(password);

  return (
    <main className={s.gate}>
      <div className={s.mark}>
        <Keyhole size={step === "choose" ? 96 : 56} />
      </div>
      <div className={s.panel}>
        {step === "choose" && (
          <div className={s.steps}>
            <h1>保管庫を用意する</h1>
            <p className={s.lead}>パスワードは、この端末の中で暗号化して保存します。</p>
            {isIPhone && !isStandalone && (
              <p className={s.notice}>
                先に共有メニューから「ホーム画面に追加」を選び、追加したアイコンから開いて設定してください。Safari
                とホーム画面のアプリでは、保存場所が分かれることがあります。
              </p>
            )}
            <button type="button" className={s.doorButton} onClick={() => go("password")}>
              新しく作る
            </button>
            {isDriveConfigured() && (
              <button type="button" className={s.ghost} onClick={() => go("drive")}>
                Google Drive の保管庫を開く
              </button>
            )}
            <button type="button" className={s.ghost} onClick={() => go("import")}>
              .kdbx ファイルを開く
            </button>
          </div>
        )}

        {step === "drive" && (
          <SetupDrive key={notice} notice={notice} onNew={() => go("password")} onBack={() => go("choose")} />
        )}

        {step === "password" && (
          <div className={s.steps}>
            <h1>マスターパスワードを決める</h1>
            <p className={s.lead}>
              保管庫を開く唯一の鍵です。ほかで使っていない、{MASTER_RECOMMENDED}文字以上のものにしてください。
            </p>
            <PasswordInput
              label="マスターパスワード"
              value={password}
              onChange={(v) => {
                setPassword(v);
                setError(null);
              }}
              describedBy="strength"
              autoFocus
            />
            <p id="strength" className={s.lead}>
              {password === ""
                ? `${MASTER_MIN}文字以上が必要です`
                : strength === "too-short"
                  ? `あと${MASTER_MIN - [...password].length}文字必要です`
                  : strength === "weak"
                    ? `使えますが短めです。${MASTER_RECOMMENDED}文字以上を勧めます`
                    : "十分な長さです"}
            </p>
            <PasswordInput
              label="もう一度入力"
              value={again}
              onChange={(v) => {
                setAgain(v);
                setError(null);
              }}
              onEnter={submitPassword}
            />
            <ErrorLine text={error} />
            <button type="button" className={s.doorButton} onClick={submitPassword}>
              次へ
            </button>
            <button type="button" className={s.ghost} onClick={() => go("choose")}>
              戻る
            </button>
          </div>
        )}

        {step === "paper" && (
          <div className={s.steps}>
            <h1>紙に書き写す</h1>
            <p className={s.lead}>
              忘れると、保管庫を開く方法はありません。再発行も復旧もできないので、紙に書いて安全な場所に保管してください。
            </p>
            {shown ? (
              <div className={s.plate}>
                <SecretText value={password} />
              </div>
            ) : (
              <button type="button" className={s.ghost} onClick={() => setShown(true)}>
                書き写すために表示する
              </button>
            )}
            <label className={s.check}>
              <input type="checkbox" checked={written} onChange={(e) => setWritten(e.target.checked)} />
              紙に控えました。忘れると復旧できないことを理解しています。
            </label>
            <ErrorLine text={error} />
            <button
              type="button"
              className={s.doorButton}
              disabled={!written || busy}
              onClick={() => void create()}
            >
              {busy ? "作っています…" : "保管庫を作る"}
            </button>
            <button
              type="button"
              className={s.ghost}
              disabled={busy}
              onClick={() => {
                setShown(false);
                setWritten(false);
                go("password");
              }}
            >
              戻る
            </button>
          </div>
        )}

        {step === "import" && (
          <div className={s.steps}>
            <h1>.kdbx ファイルを開く</h1>
            <p className={s.lead}>
              このアプリのバックアップや、KeePassXC
              で作ったファイルを読み込みます。元のファイルは変わりません。
            </p>
            <FilePicker
              file={file}
              onPick={(f) => {
                const refused = isTooLarge(f);
                setFile(refused ? null : f);
                setError(refused ? errorMessage(new VaultError("too-large")) : null);
              }}
              className={s.ghost}
            />
            <PasswordInput
              label="そのファイルのマスターパスワード"
              value={password}
              onChange={(v) => {
                setPassword(v);
                setError(null);
              }}
              onEnter={() => void importVault()}
            />
            <ErrorLine text={error} />
            <button
              type="button"
              className={s.doorButton}
              disabled={!file || !password || busy}
              onClick={() => void importVault()}
            >
              {busy ? "読み込んでいます…" : "読み込む"}
            </button>
            <button type="button" className={s.ghost} disabled={busy} onClick={() => go("choose")}>
              戻る
            </button>
          </div>
        )}
      </div>
    </main>
  );
}

function ErrorLine({ text }: { text: string | null }) {
  return text ? (
    <p className={s.gateError} role="alert">
      <Icon name="alert" size={18} />
      {text}
    </p>
  ) : null;
}
