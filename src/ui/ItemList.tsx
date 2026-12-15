import { memo, useCallback, useRef, type KeyboardEvent } from "react";
import { typeDef } from "../core/vault/schema";
import type { ItemSummary } from "../core/vault/vault";
import { Icon } from "./Icon";
import s from "./Workspace.module.css";

interface Props {
  items: ItemSummary[];
  selectedId: string | null;
  onOpen: (id: string) => void;
}

/** タイトルとユーザー名だけを出す。機密値は一覧に渡していない。 */
export function ItemList({ items, selectedId, onOpen }: Props) {
  const latest = useRef(onOpen);
  latest.current = onOpen;
  const open = useCallback((id: string) => latest.current(id), []);

  const move = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const row = (e.target as HTMLElement).closest("li");
    const next = e.key === "ArrowDown" ? row?.nextElementSibling : row?.previousElementSibling;
    e.preventDefault();
    next?.querySelector<HTMLElement>("[data-item-row]")?.focus();
  };

  return (
    <ul className={s.items} onKeyDown={move}>
      {items.map((item) => (
        <Row key={item.id} item={item} selected={item.id === selectedId} onOpen={open} />
      ))}
    </ul>
  );
}

const Row = memo(function Row(p: { item: ItemSummary; selected: boolean; onOpen: (id: string) => void }) {
  const { item } = p;
  return (
    <li>
      <button
        type="button"
        data-item-row
        className={s.row}
        aria-current={p.selected || undefined}
        onClick={() => p.onOpen(item.id)}
      >
        <Avatar title={item.title} />
        <span className={s.rowText}>
          <span className={s.rowTitle}>{item.title || "（名前なし）"}</span>
          <span className={s.rowSub}>{item.userName || typeDef(item.type).label}</span>
        </span>
        {item.favorite && (
          <span className={s.rowStar}>
            <Icon name="star" size={16} filled />
            <span className={s.srOnly}>お気に入り</span>
          </span>
        )}
      </button>
    </li>
  );
});

/** アイコンは頭文字から作る。ファビコンは取得しない（登録サイトの一覧が外部に漏れるため）。 */
export function Avatar({ title, large = false }: { title: string; large?: boolean }) {
  const first = [...title.normalize("NFKC").trim()][0] ?? "?";
  return (
    <span className={large ? `${s.avatar} ${s.avatarLarge}` : s.avatar} aria-hidden="true">
      {first.toUpperCase()}
    </span>
  );
}
