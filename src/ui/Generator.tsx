import { useEffect, useState } from "react";
import {
  LENGTH_MAX,
  LENGTH_MIN,
  characterClasses,
  generatePassword,
  type GeneratorOptions,
} from "../core/generator/generator";
import { useApp } from "./context";
import { Icon } from "./Icon";
import { PaneBar } from "./PaneBar";
import { SecretText } from "./SecretText";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

const CLASSES: [keyof GeneratorOptions, string][] = [
  ["upper", "大文字"],
  ["lower", "小文字"],
  ["digits", "数字"],
  ["symbols", "記号"],
];

/** onUse があれば「使う」ボタンを出す（編集フォームの中で使うとき）。 */
export function Generator({ onUse }: { onUse?: (password: string) => void }) {
  const { settings, updateSettings, copy } = useApp();
  const options = settings.generator;
  const [password, setPassword] = useState("");
  const ready = characterClasses(options).length > 0;

  useEffect(() => setPassword(ready ? generatePassword(options) : ""), [options, ready]);
  const change = (p: Partial<GeneratorOptions>) => updateSettings({ generator: { ...options, ...p } });

  return (
    <div className={s.generator}>
      <output className={s.generated} aria-label="作ったパスワード">
        {password ? <SecretText value={password} /> : "文字の種類を1つ以上選んでください"}
      </output>
      <div className={s.rowButtons}>
        {onUse ? (
          <button
            type="button"
            className={shared.primary}
            disabled={!password}
            onClick={() => onUse(password)}
          >
            このパスワードを使う
          </button>
        ) : (
          <button
            type="button"
            data-copy
            className={shared.primary}
            disabled={!password}
            onClick={() => copy(password)}
          >
            <Icon name="copy" size={18} />
            コピー
          </button>
        )}
        <button
          type="button"
          className={shared.button}
          disabled={!ready}
          onClick={() => setPassword(generatePassword(options))}
        >
          <Icon name="refresh" size={18} />
          作り直す
        </button>
      </div>
      <label className={s.slider}>
        <span>長さ</span>
        <input
          type="range"
          min={LENGTH_MIN}
          max={LENGTH_MAX}
          value={options.length}
          onChange={(e) => change({ length: Number(e.target.value) })}
        />
        <output>{options.length}</output>
      </label>
      <fieldset className={s.choices}>
        <legend>使う文字</legend>
        <div className={s.checkGrid}>
          {CLASSES.map(([key, label]) => (
            <label key={key} className={s.checkbox}>
              <input
                type="checkbox"
                checked={options[key] as boolean}
                onChange={(e) => change({ [key]: e.target.checked })}
              />
              {label}
            </label>
          ))}
        </div>
        <label className={s.checkbox}>
          <input
            type="checkbox"
            checked={options.excludeAmbiguous}
            onChange={(e) => change({ excludeAmbiguous: e.target.checked })}
          />
          見分けにくい文字（I l 1 | O 0 o）を使わない
        </label>
      </fieldset>
    </div>
  );
}

export function GeneratorPane() {
  return (
    <div className={s.pane}>
      <PaneBar title="パスワードを作る" />
      <div className={s.scroll}>
        <Generator />
      </div>
    </div>
  );
}
