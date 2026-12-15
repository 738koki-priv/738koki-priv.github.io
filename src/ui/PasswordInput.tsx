import { useId, useState, type Ref } from "react";
import { Icon } from "./Icon";
import s from "./shared.module.css";

/** ブラウザによる保存・自動入力の提案・自動修正・スペルチェックを避ける属性（仕様8節）。 */
export const noAssist = {
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "none",
  spellCheck: false,
  "data-1p-ignore": "",
  "data-lpignore": "true",
  "data-bwignore": "",
} as const;

interface Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onEnter?: () => void;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  ref?: Ref<HTMLInputElement>;
}

export function PasswordInput({
  label,
  value,
  onChange,
  onEnter,
  invalid,
  describedBy,
  disabled,
  autoFocus,
  ref,
}: Props) {
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div className={s.field}>
      <label htmlFor={id}>{label}</label>
      <div className={s.inputWrap}>
        <input
          {...noAssist}
          id={id}
          ref={ref}
          className={`${s.input} ${s.mono}`}
          type={shown ? "text" : "password"}
          value={value}
          disabled={disabled}
          autoFocus={autoFocus}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) onEnter?.();
          }}
        />
        <button
          type="button"
          className={s.inputButton}
          onClick={() => setShown(!shown)}
          aria-label={shown ? `${label}を隠す` : `${label}を表示`}
          aria-pressed={shown}
        >
          <Icon name={shown ? "eyeOff" : "eye"} />
        </button>
      </div>
    </div>
  );
}
