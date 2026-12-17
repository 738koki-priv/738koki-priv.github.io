import { useState, type ReactNode } from "react";
import { config, isDriveConfigured } from "../config";
import { VaultError } from "../core/errors";
import { KDF_DEFAULT, measureKdf } from "../core/vault/engine";
import type { SessionSnapshot } from "../core/session/session";
import type { Settings } from "../core/storage/store";
import { useApp } from "./context";
import { DriveSettings } from "./DriveSettings";
import { FilePicker, isTooLarge } from "./FilePicker";
import { formatDateTime } from "./format";
import { Icon } from "./Icon";
import { quickName } from "./device";
import { MASTER_FOLLOWED, errorMessage } from "./messages";
import { nav } from "./nav";
import { PasswordInput } from "./PasswordInput";
import { QuickRegister } from "./QuickRegister";
import { MasterChange } from "./MasterChange";
import { PaneBar } from "./PaneBar";
import { saveFile } from "./saveFile";
import { Snapshots } from "./Snapshots";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

export function SettingsPane({ snap }: { snap: SessionSnapshot }) {
  const { session, settings, updateSettings, confirm, toast } = useApp();
  const [measured, setMeasured] = useState<string | null>(null);
  const { info } = session;

  const exportVault = async () => {
    try {
      const { bytes } = await session.exportFile();
      await saveFile(new File([bytes], backupName(), { type: "application/octet-stream" }));
    } catch (e) {
      toast({ text: errorMessage(e), tone: "error" });
    }
  };

  const erase = async () => {
    const ok = await confirm({
      title: "この端末のデータを消去しますか",
      body: `${snap.items.length}件の項目と設定を、この端末から完全に消します。${snap.sync && !snap.sync.pending ? "Google Drive 上の保管庫は残ります。" : "バックアップを書き出していなければ、元に戻せません。"}`,
      action: "すべて消去する",
      danger: true,
    });
    if (!ok) return;
    try {
      await session.eraseDevice();
    } catch (e) {
      toast({ text: errorMessage(e), tone: "error" });
    }
  };

  const dropQuick = async () => {
    const ok = await confirm({
      title: `${quickName} でのロック解除をやめますか`,
      body: "次からはマスターパスワードで開きます。この設定画面からいつでも登録し直せます。",
      action: "解除する",
    });
    if (!ok) return;
    try {
      await session.dropQuick();
      updateSettings({ quickPromptClosed: true });
      toast({ text: "解除しました" });
    } catch (e) {
      toast({ text: errorMessage(e), tone: "error" });
    }
  };

  const measure = async () => {
    setMeasured("計測しています…");
    try {
      await measureKdf(); // 1回目はワーカーの準備が含まれるため捨てる
      const times = [await measureKdf(), await measureKdf(), await measureKdf()].sort((a, b) => a - b);
      setMeasured(`${((times[1] ?? 0) / 1000).toFixed(2)} 秒`);
    } catch {
      setMeasured("計測できませんでした");
    }
  };

  return (
    <div className={s.pane}>
      <PaneBar title="設定" />
      <div className={s.scroll}>
        {isDriveConfigured() && (
          <Section title="Google Drive との同期">
            <DriveSettings snap={snap} />
            {snap.sync && (
              <>
                <Choice
                  label="ロック中に自動でつなぎ直す"
                  value={settings.autoReconnect ? "on" : "off"}
                  options={[
                    ["on", "する"],
                    ["off", "しない"],
                  ]}
                  onChange={(v) => updateSettings({ autoReconnect: v === "on" })}
                />
                <p className={s.note}>
                  Drive
                  の画面で、フォルダの名前を変えたり、別の場所へ移したりできます。共有フォルダには入れないでください。
                </p>
              </>
            )}
          </Section>
        )}

        <Section title="バックアップ">
          <p className={s.note}>
            {snap.sync
              ? "Drive のファイルを誤って消したときなどに備えて、ときどき書き出してください。"
              : "いまは、この端末の中だけに保存しています。端末の故障やブラウザのデータ消去に備えて、ときどき書き出してください。"}
            書き出したファイルも暗号化されています。
          </p>
          <div className={s.rowButtons}>
            <button type="button" className={shared.primary} onClick={() => void exportVault()}>
              <Icon name="download" size={18} />
              .kdbx を書き出す
            </button>
          </div>
          <Restore count={snap.items.length} linked={!!snap.sync} />
        </Section>

        <Section title="取り込みとごみ箱">
          <div className={s.rowButtons}>
            <button type="button" className={shared.button} onClick={() => nav.push({ view: "import" })}>
              <Icon name="upload" size={18} />
              CSV や表から取り込む
            </button>
            <button type="button" className={shared.button} onClick={() => nav.push({ view: "trash" })}>
              <Icon name="trash" size={18} />
              ごみ箱を開く
            </button>
          </div>
        </Section>

        <Section title="自動の写し">
          <Snapshots snap={snap} />
        </Section>

        <Section title="ロック解除">
          {!snap.quickSupported ? (
            <p className={s.note}>
              この環境では生体認証や PIN を使えないため、マスターパスワードで開きます。
            </p>
          ) : snap.quick ? (
            <>
              <p className={s.note}>
                この端末は {quickName} で開けます（{formatDateTime(snap.quick.createdAt)} に登録）。
              </p>
              <Choice
                label="マスターパスワードの入力"
                value={settings.masterEveryDays}
                options={[
                  [7, "7日ごと"],
                  [30, "30日ごと"],
                  [90, "90日ごと"],
                ]}
                onChange={(v) => updateSettings({ masterEveryDays: v as Settings["masterEveryDays"] })}
              />
              <p className={s.note}>前回の入力は {formatDateTime(snap.quick.masterAt)} です。</p>
              <QuickRegister key={snap.quick.createdAt} again />
              <button
                type="button"
                className={`${shared.button} ${s.remove}`}
                onClick={() => void dropQuick()}
              >
                解除する
              </button>
            </>
          ) : (
            <>
              <p className={s.note}>マスターパスワードの代わりに、{quickName} で開けるようにします。</p>
              <QuickRegister />
            </>
          )}
          <MasterChange linked={!!snap.sync} />
        </Section>

        <Section title="ロック">
          <Choice
            label="操作がないとき"
            value={settings.idleMinutes}
            options={[
              [1, "1分でロック"],
              [5, "5分でロック"],
              [15, "15分でロック"],
            ]}
            onChange={(v) => updateSettings({ idleMinutes: v as Settings["idleMinutes"] })}
          />
          <Choice
            label="ほかのアプリやタブに移ったとき"
            value={settings.backgroundMinutes}
            options={[
              [0, "すぐにロック"],
              [1, "1分後にロック"],
              [5, "5分後にロック"],
            ]}
            onChange={(v) => updateSettings({ backgroundMinutes: v as Settings["backgroundMinutes"] })}
          />
        </Section>

        <Section title="コピー">
          <Choice
            label="クリップボードの消去"
            value={settings.clipboardSeconds}
            options={[
              [10, "10秒後"],
              [30, "30秒後"],
              [60, "60秒後"],
              [0, "消去しない"],
            ]}
            onChange={(v) => updateSettings({ clipboardSeconds: v as Settings["clipboardSeconds"] })}
          />
          <p className={s.note}>
            ほかのアプリを使っている間は消去できません。このアプリに戻ったときに消します。
          </p>
        </Section>

        <Section title="表示">
          <Choice
            label="テーマ"
            value={settings.theme}
            options={[
              ["system", "端末の設定に合わせる"],
              ["light", "ライト"],
              ["dark", "ダーク"],
            ]}
            onChange={(v) => updateSettings({ theme: v as Settings["theme"] })}
          />
        </Section>

        <Section title="情報">
          <a className={shared.button} href={config.guideUrl} target="_blank" rel="noopener noreferrer">
            <Icon name="open" size={18} />
            使い方の手引き
          </a>
          <dl className={s.meta}>
            <div>
              <dt>バージョン</dt>
              <dd>
                {__APP_VERSION__}（{__COMMIT__}）
              </dd>
            </div>
            <div>
              <dt>ビルド日時</dt>
              <dd>{formatDateTime(Date.parse(__BUILT_AT__))}</dd>
            </div>
            <div>
              <dt>保存形式</dt>
              <dd>
                {info?.format}、{info?.kdf.name}
                {info?.kdf.memoryMiB
                  ? `（${info.kdf.memoryMiB} MiB、${info.kdf.iterations}回、並列${info.kdf.parallelism}）`
                  : ""}
              </dd>
            </div>
            <div>
              <dt>鍵の計算時間</dt>
              <dd>
                {measured ??
                  `標準設定（${KDF_DEFAULT.memoryMiB} MiB、${KDF_DEFAULT.iterations}回）で計測できます`}
              </dd>
            </div>
          </dl>
          <button
            type="button"
            className={shared.button}
            disabled={measured === "計測しています…"}
            onClick={() => void measure()}
          >
            この端末で計測する
          </button>
        </Section>

        <Section title="初期化">
          <p className={s.note}>
            この端末に保存した保管庫と設定をすべて消します。書き出したファイルと Google Drive
            上の保管庫は消えません。
          </p>
          <button type="button" className={`${shared.button} ${s.remove}`} onClick={() => void erase()}>
            この端末のデータを消去
          </button>
        </Section>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={s.section}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

interface ChoiceProps<T extends string | number> {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}

function Choice<T extends string | number>({ label, value, options, onChange }: ChoiceProps<T>) {
  return (
    <label className={s.choice}>
      <span>{label}</span>
      <select
        value={value}
        onChange={(e) => {
          const picked = options.find(([v]) => String(v) === e.target.value);
          if (picked) onChange(picked[0]);
        }}
      >
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

function Restore({ count, linked }: { count: number; linked: boolean }) {
  const { session, confirm, toast } = useApp();
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const restore = async () => {
    if (!file || !password || busy) return;
    const ok = await confirm({
      title: "いまの保管庫を置き換えますか",
      body: `いまの${count}件の項目は、「${file.name}」の内容に置き換わります。マスターパスワードは、いまのまま変わりません。必要なら先に書き出してください。${linked ? "Google Drive との同期は止まります。つなぎ直すときに、どちらを使うか選べます。" : ""}`,
      action: "置き換える",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const result = await session.importFile(await file.arrayBuffer(), password);
      toast({
        text: `${result.count}件の項目を読み込みました${result.master === "file" ? MASTER_FOLLOWED : ""}`,
      });
      setFile(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPassword("");
      setBusy(false);
    }
  };

  return (
    <div className={s.restore}>
      <FilePicker
        key={file ? "picked" : "empty"}
        file={file}
        onPick={(f) => {
          const refused = isTooLarge(f);
          setFile(refused ? null : f);
          setError(refused ? errorMessage(new VaultError("too-large")) : null);
        }}
        className={shared.button}
        label="バックアップから復元"
      />
      {!file && <p className={s.note}>.kdbx を選ぶと、いまの保管庫を置き換えて復元します。</p>}
      {file && (
        <>
          <PasswordInput
            label="そのファイルのマスターパスワード"
            value={password}
            onChange={setPassword}
            onEnter={() => void restore()}
            disabled={busy}
          />
          <div className={s.rowButtons}>
            <button
              type="button"
              className={shared.primary}
              disabled={!password || busy}
              onClick={() => void restore()}
            >
              {busy ? "読み込んでいます…" : "復元する"}
            </button>
            <button
              type="button"
              className={shared.button}
              disabled={busy}
              onClick={() => {
                setFile(null);
                setPassword("");
                setError(null);
              }}
            >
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

function backupName(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
  return config.vaultFileName.replace(/\.kdbx$/, `-${stamp}.kdbx`);
}
