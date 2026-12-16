import { useEffect, useState } from "react";
import { parseOtpauth, secondsLeft, totpCode } from "../core/totp/totp";
import type { FieldView } from "../core/vault/vault";
import { useApp } from "./context";
import { copyValue, safeUrl, showCardNumber } from "./format";
import { Icon } from "./Icon";
import { SecretText } from "./SecretText";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

const REVEAL_MS = 30_000;

/** 項目1つの表示。read は、表示やコピーの直前に平文を取り出す関数。 */
export function FieldRow({ field, read }: { field: FieldView; read: () => string }) {
  const { copy } = useApp();
  const [revealed, setRevealed] = useState<string | null>(null);

  useEffect(() => {
    if (revealed === null) return;
    const t = setTimeout(() => setRevealed(null), REVEAL_MS);
    return () => clearTimeout(t);
  }, [revealed]);

  const url = field.kind === "url" && field.value ? safeUrl(field.value) : null;

  return (
    <div className={s.fieldRow}>
      <dt>{field.label}</dt>
      <dd className={field.multiline ? s.multiline : undefined}>
        {field.protected ? (
          revealed === null ? (
            <span className={s.dots} aria-label="伏せ字">
              ••••••••••
            </span>
          ) : field.multiline ? (
            <pre>{revealed}</pre>
          ) : (
            <SecretText
              value={field.kind === "cardNumber" ? copyValue("cardNumber", revealed) : revealed}
              group={field.kind !== "otp"}
            />
          )
        ) : field.kind === "cardNumber" ? (
          showCardNumber(field.value ?? "")
        ) : (
          field.value
        )}
      </dd>
      <div className={s.fieldActions}>
        {field.protected && (
          <button
            type="button"
            className={shared.iconButton}
            aria-label={revealed === null ? `${field.label}を表示` : `${field.label}を隠す`}
            onClick={() => setRevealed(revealed === null ? read() : null)}
          >
            <Icon name={revealed === null ? "eye" : "eyeOff"} />
          </button>
        )}
        {url && (
          <a
            className={shared.iconButton}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`${field.label}を開く`}
          >
            <Icon name="open" />
          </a>
        )}
        <button
          type="button"
          data-copy
          className={shared.iconButton}
          aria-label={`${field.label}をコピー`}
          onClick={() => copy(copyValue(field.kind, read()))}
        >
          <Icon name="copy" />
        </button>
      </div>
    </div>
  );
}

/** いまのワンタイムパスワードと残り時間。読めない設定なら、保存された値をそのまま扱う。 */
export function TotpRow({ field, read }: { field: FieldView; read: () => string }) {
  const { copy } = useApp();
  const [now, setNow] = useState<{ code: string; left: number; period: number } | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const uri = read();

  useEffect(() => {
    const totp = parseOtpauth(uri);
    setUnreadable(!totp);
    if (!totp) return;
    let live = true;
    const tick = () =>
      void totpCode(totp).then(
        (code) => live && setNow({ code, left: secondsLeft(totp), period: totp.period }),
      );
    tick();
    const t = setInterval(tick, 1000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [uri]);

  if (unreadable) return <FieldRow field={field} read={read} />;
  const half = Math.ceil((now?.code.length ?? 0) / 2);
  return (
    <div className={s.fieldRow}>
      <dt>{field.label}</dt>
      <dd>
        <button
          type="button"
          data-copy
          className={s.totp}
          disabled={!now}
          aria-label={now ? `ワンタイムパスワード ${now.code} をコピー` : "計算しています"}
          onClick={() => now && copy(now.code)}
        >
          {now ? `${now.code.slice(0, half)} ${now.code.slice(half)}` : "––– –––"}
        </button>
        {now && (
          <span className={s.totpLeft} data-soon={now.left <= 5 || undefined}>
            <progress max={now.period} value={now.left} aria-hidden="true" />
            残り{now.left}秒
          </span>
        )}
      </dd>
      <div className={s.fieldActions}>
        <button
          type="button"
          data-copy
          className={shared.iconButton}
          disabled={!now}
          aria-label={`${field.label}をコピー`}
          onClick={() => now && copy(now.code)}
        >
          <Icon name="copy" />
        </button>
      </div>
    </div>
  );
}
