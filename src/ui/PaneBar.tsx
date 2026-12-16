import { Icon } from "./Icon";
import { nav } from "./nav";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

/** 画面の見出し。always は、PC でも戻るボタンを出す（設定や詳細から開いた画面）。 */
export function PaneBar({ title, always = false }: { title: string; always?: boolean }) {
  return (
    <header className={s.bar}>
      <button
        type="button"
        className={always ? shared.iconButton : `${shared.iconButton} ${s.back}`}
        aria-label="戻る"
        onClick={nav.back}
      >
        <Icon name="back" size={24} />
      </button>
      <h1>{title}</h1>
    </header>
  );
}
