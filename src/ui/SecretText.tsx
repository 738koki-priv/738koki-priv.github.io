import { Fragment } from "react";
import s from "./SecretText.module.css";

/**
 * 機密値を読み分けやすく表示する。数字と記号を色と太さで区別し、4文字ごとに間をあける。
 * 間は見た目だけで、選択してコピーしても空白は入らない。
 */
export function SecretText({ value, group = true }: { value: string; group?: boolean }) {
  const chars = [...new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(value)].map(
    (x) => x.segment,
  );
  return (
    <span className={s.secret}>
      {chars.map((c, i) => (
        <Fragment key={i}>
          {group && i > 0 && i % 4 === 0 && <wbr />}
          <span className={`${s[kindOf(c)]} ${group && i > 0 && i % 4 === 0 ? s.gap : ""}`}>{c}</span>
        </Fragment>
      ))}
    </span>
  );
}

function kindOf(c: string): "digit" | "symbol" | "letter" {
  if (/^\p{Nd}$/u.test(c)) return "digit";
  return /^[\p{L}\p{M}]+$/u.test(c) ? "letter" : "symbol";
}
