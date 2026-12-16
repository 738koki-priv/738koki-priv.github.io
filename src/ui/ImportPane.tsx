import { useMemo, useState } from "react";
import {
  duplicateFinder,
  importTag,
  importTemplate,
  readImport,
  type ImportResult,
} from "../core/import/import";
import { decodeText } from "../core/import/table";
import type { SessionSnapshot } from "../core/session/session";
import { typeDef } from "../core/vault/schema";
import { useApp } from "./context";
import { isIPhone } from "./device";
import { FilePicker } from "./FilePicker";
import { Icon } from "./Icon";
import { errorMessage } from "./messages";
import { nav } from "./nav";
import { PaneBar } from "./PaneBar";
import { noAssist } from "./PasswordInput";
import { saveFile } from "./saveFile";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

const PREVIEW = 8;
type Duplicates = "skip" | "both" | "overwrite";

/** 読み込んだ内容はこの画面の中だけで持ち、保存も送信もしない。 */
export function ImportPane({ snap }: { snap: SessionSnapshot }) {
  const { session, toast } = useApp();
  const [pasted, setPasted] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [duplicates, setDuplicates] = useState<Duplicates>("skip");
  const [done, setDone] = useState<{ added: number; updated: number; skipped: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = (text: string) => {
    setError(null);
    try {
      setResult(readImport(text));
      setPasted("");
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const pick = async (file: File | null) => {
    if (file) read(decodeText(await file.arrayBuffer()));
  };
  const repeated = useMemo(() => {
    if (!result) return 0;
    const find = duplicateFinder(snap.items);
    return result.drafts.filter((d) => find(d) !== undefined).length;
  }, [result, snap.items]);

  const run = async () => {
    if (!result || busy) return;
    setBusy(true);
    setError(null);
    try {
      setDone(await session.importItems(result.drafts, duplicates));
      setResult(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const template = () =>
    saveFile(new File([importTemplate()], "import-template.csv", { type: "text/csv" })).catch(() =>
      toast({ text: "保存できませんでした", tone: "error" }),
    );

  const failure = error && (
    <p className={shared.error} role="alert">
      <Icon name="alert" size={18} />
      {error}
    </p>
  );
  const count = result?.drafts.length ?? 0;
  const toAdd = duplicates === "skip" ? count - repeated : count;

  return (
    <div className={s.pane}>
      <PaneBar title="取り込み" always />
      <div className={s.scroll}>
        {done ? (
          <div className={s.register}>
            <h2>取り込みました</h2>
            <p>
              追加 {done.added}件{done.updated > 0 && `、上書き ${done.updated}件`}
              {done.skipped > 0 && `、重複のため見送り ${done.skipped}件`}
            </p>
            <p className={s.warning}>
              <Icon name="alert" size={20} />
              <span>
                元のファイルはパスワードがそのまま読める状態です。いますぐ削除してください。
                {isIPhone
                  ? "「ファイル」アプリで削除した後、「最近削除した項目」からも消します。"
                  : "Shift+Delete で削除すると、ごみ箱に残りません。"}
                クラウドに置いたものやメールに添付したものも忘れずに消してください。
              </span>
            </p>
            <p className={s.note}>
              取り込んだ項目には「{importTag()}
              」のタグを付けました。取り込む前に戻すには、設定の「自動の写し」を使います。
            </p>
            <div className={s.rowButtons}>
              <button type="button" className={shared.primary} onClick={nav.back}>
                閉じる
              </button>
            </div>
          </div>
        ) : result ? (
          <div className={s.register}>
            <h2>{count}件を読み取りました</h2>
            <ul className={s.preview}>
              {result.drafts.slice(0, PREVIEW).map((d, i) => (
                <li key={i}>
                  <strong>{d.title}</strong>
                  <small>
                    {typeDef(d.type).label}
                    {d.values["UserName"] && `、${d.values["UserName"]}`}
                  </small>
                </li>
              ))}
              {count > PREVIEW && <li className={s.note}>ほか{count - PREVIEW}件</li>}
            </ul>
            {result.unnamed > 0 && (
              <p className={s.note}>名前のない{result.unnamed}件には、URL などから名前を付けました。</p>
            )}
            {result.unknownTypes > 0 && (
              <p className={s.note}>種類を読み取れない{result.unknownTypes}件は、Web ログインにします。</p>
            )}
            {result.badOtp > 0 && (
              <p className={s.note}>
                ワンタイムパスワードを読み取れない{result.badOtp}件は、元の値を「その他の項目」に残します。
              </p>
            )}
            {repeated > 0 && (
              <fieldset className={s.choices}>
                <legend>{repeated}件は、名前・ユーザー名・URL が登録済みの項目と同じです</legend>
                {(
                  [
                    ["skip", "見送る", "登録済みの内容をそのまま残します。"],
                    ["overwrite", "上書きする", "前の内容は履歴に残ります。"],
                    ["both", "両方残す", "別の項目として追加します。"],
                  ] as const
                ).map(([value, title, note]) => (
                  <label key={value} className={s.option}>
                    <input
                      type="radio"
                      name="duplicates"
                      checked={duplicates === value}
                      onChange={() => setDuplicates(value)}
                    />
                    <span>
                      {title}
                      <small>{note}</small>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {failure}
            <div className={s.rowButtons}>
              <button
                type="button"
                className={shared.primary}
                disabled={busy || toAdd === 0}
                onClick={() => void run()}
              >
                {busy ? "取り込んでいます…" : `${toAdd}件を取り込む`}
              </button>
              <button type="button" className={shared.button} disabled={busy} onClick={() => setResult(null)}>
                選び直す
              </button>
            </div>
          </div>
        ) : (
          <>
            <section className={s.section}>
              <h2>表を用意する</h2>
              <p className={s.note}>
                1行目を見出しにした CSV を読み込みます。列の順番は自由で、使わない列は省けます。
              </p>
              <dl className={s.columns}>
                <div>
                  <dt>名前</dt>
                  <dd>サービス名など。空なら URL から付けます</dd>
                </div>
                <div>
                  <dt>種類</dt>
                  <dd>「Web ログイン」「クレジットカード」など。空なら Web ログイン</dd>
                </div>
                <div>
                  <dt>共通の列</dt>
                  <dd>ユーザー名、パスワード、URL、メモ、ワンタイムパスワード、タグ</dd>
                </div>
                <div>
                  <dt>種類ごとの列</dt>
                  <dd>「カード番号」「口座番号」「SSID」など、登録画面の項目名</dd>
                </div>
                <div>
                  <dt>ほかの列</dt>
                  <dd>見出しを名前にして「その他の項目」に入ります</dd>
                </div>
              </dl>
              <button type="button" className={shared.button} onClick={() => void template()}>
                <Icon name="download" size={18} />
                ひな形を保存
              </button>
              <p className={s.note}>
                Chrome・Edge・iPhone の「パスワード」から書き出した CSV も読み込めます。
              </p>
            </section>
            <section className={s.section}>
              <h2>読み込む</h2>
              <FilePicker
                key={error ?? ""}
                file={null}
                onPick={(f) => void pick(f)}
                className={shared.primary}
                label="CSV ファイルを選ぶ"
              />
              <div className={`${shared.field} ${s.wide}`}>
                <label htmlFor="import-paste">または、Excel の表を見出しごと貼り付ける</label>
                <textarea
                  {...noAssist}
                  id="import-paste"
                  className={`${shared.input} ${shared.mono}`}
                  rows={4}
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                />
              </div>
              {failure}
              <button
                type="button"
                className={shared.button}
                disabled={!pasted.trim()}
                onClick={() => read(pasted)}
              >
                貼り付けた表を読み取る
              </button>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
