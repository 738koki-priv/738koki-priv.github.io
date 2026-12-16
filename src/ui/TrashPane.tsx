import { useMemo } from "react";
import type { SessionSnapshot } from "../core/session/session";
import { useApp } from "./context";
import { formatDateTime } from "./format";
import { Icon } from "./Icon";
import { Avatar } from "./ItemList";
import { PaneBar } from "./PaneBar";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

export function TrashPane({ snap }: { snap: SessionSnapshot }) {
  const { session, confirm, toast } = useApp();
  // items は変更のたびに作り直されるため、読み直しの合図に使う
  const items = useMemo(() => session.trash(), [session, snap.items]);

  const purge = async (id: string | undefined, title: string) => {
    const ok = await confirm({
      title: id ? `「${title}」を完全に消しますか` : `ごみ箱の${items.length}件を完全に消しますか`,
      body: "履歴も含めて消えます。元に戻せません。同期しているほかの端末からも消えます。",
      action: "完全に消す",
      danger: true,
    });
    if (!ok) return;
    session.purge(id);
    toast({ text: "完全に消しました" });
  };

  return (
    <div className={s.pane}>
      <PaneBar title="ごみ箱" />
      <div className={s.scroll}>
        {items.length === 0 ? (
          <p className={s.note}>ごみ箱は空です。消去した項目は、完全に消すまでここに残ります。</p>
        ) : (
          <>
            <ul className={s.trash}>
              {items.map((item) => (
                <li key={item.id}>
                  <Avatar title={item.title} />
                  <div>
                    <strong>{item.title || "（名前なし）"}</strong>
                    <small>
                      {item.userName && `${item.userName}、`}
                      {formatDateTime(item.trashedAt)} に消去
                    </small>
                  </div>
                  <button
                    type="button"
                    className={shared.quiet}
                    aria-label={`「${item.title}」を元に戻す`}
                    onClick={() => {
                      session.restore(item.id);
                      toast({ text: `「${item.title}」を元に戻しました` });
                    }}
                  >
                    元に戻す
                  </button>
                  <button
                    type="button"
                    className={`${shared.iconButton} ${s.remove}`}
                    aria-label={`「${item.title}」を完全に消す`}
                    onClick={() => void purge(item.id, item.title)}
                  >
                    <Icon name="trash" />
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className={`${shared.button} ${s.remove} ${s.emptyTrash}`}
              onClick={() => void purge(undefined, "")}
            >
              ごみ箱を空にする
            </button>
          </>
        )}
      </div>
    </div>
  );
}
