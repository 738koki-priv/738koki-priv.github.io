import { useState } from "react";
import { useApp } from "./context";
import { errorMessage } from "./messages";
import { nav } from "./nav";
import { applyUpdate, useUpdateReady } from "./update";
import s from "./shared.module.css";

export function UpdateBanner() {
  const { session, toast } = useApp();
  const ready = useUpdateReady();
  const [closed, setClosed] = useState(false);
  if (!ready || closed) return null;
  const apply = () =>
    nav.leaveTo(() => {
      session.flush().then(applyUpdate, (e: unknown) => toast({ text: errorMessage(e), tone: "error" }));
    });
  return (
    <div className={s.update} role="status">
      <span>新しい版があります</span>
      <button type="button" onClick={() => void apply()}>
        更新する
      </button>
      <button type="button" onClick={() => setClosed(true)}>
        あとで
      </button>
    </div>
  );
}
