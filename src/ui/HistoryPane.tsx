import { useMemo, useState } from "react";
import type { SessionSnapshot } from "../core/session/session";
import { useApp } from "./context";
import { FieldRow } from "./FieldRow";
import { formatDateTime } from "./format";
import { nav } from "./nav";
import { PaneBar } from "./PaneBar";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

export function HistoryPane({ id, snap }: { id: string; snap: SessionSnapshot }) {
  const { session, confirm, toast } = useApp();
  const versions = useMemo(() => session.history(id), [session, id, snap.items]);
  const [open, setOpen] = useState<number | null>(null);

  const revert = async (at: number) => {
    const ok = await confirm({
      title: "この内容に戻しますか",
      body: `${formatDateTime(at)} の内容に戻します。いまの内容も履歴に残ります。`,
      action: "この内容に戻す",
    });
    if (!ok) return;
    session.revert(id, at);
    nav.back();
    toast({ text: "以前の内容に戻しました" });
  };

  return (
    <div className={s.pane}>
      <PaneBar title="履歴" always />
      <div className={s.scroll}>
        {versions.length === 0 && (
          <p className={s.note}>まだ履歴はありません。編集すると、前の内容がここに残ります。</p>
        )}
        <ul className={s.versions}>
          {versions.map((v) => (
            <li key={v.at}>
              <button
                type="button"
                className={s.versionHead}
                aria-expanded={open === v.at}
                onClick={() => setOpen(open === v.at ? null : v.at)}
              >
                <strong>{formatDateTime(v.at)} の内容</strong>
                <small>
                  {v.changed.length > 0 ? `この後に変更：${v.changed.join("、")}` : "この後にタグなどを変更"}
                </small>
              </button>
              {open === v.at && (
                <div className={s.versionBody}>
                  <p className={s.note}>{v.title}</p>
                  <dl className={s.fields}>
                    {v.fields.map((f) => (
                      <FieldRow
                        key={f.key}
                        field={f}
                        read={() => session.readHistoryField(id, v.at, f.key)}
                      />
                    ))}
                  </dl>
                  <button type="button" className={shared.button} onClick={() => void revert(v.at)}>
                    この内容に戻す
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
