import { useEffect, useMemo, useState } from "react";
import { typeDef } from "../core/vault/schema";
import type { FieldView, ItemSummary } from "../core/vault/vault";
import { useApp } from "./context";
import { copyValue, formatDate, formatDateTime, safeUrl, showCardNumber } from "./format";
import { Icon } from "./Icon";
import { Avatar } from "./ItemList";
import { nav } from "./nav";
import { SecretText } from "./SecretText";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

const REVEAL_MS = 30_000;

export function DetailPane({ id, items }: { id: string; items: ItemSummary[] }) {
  const { session, toast } = useApp();
  // items は変更のたびに作り直されるため、読み直しの合図に使う
  const item = useMemo(() => session.detail(id), [session, id, items]);
  if (!item) return null;

  const remove = () => {
    nav.back();
    session.remove(id);
    toast({
      text: `「${item.title}」をごみ箱に移しました`,
      action: { label: "元に戻す", run: () => session.restore(id) },
    });
  };
  const duplicate = () => {
    const copy = session.duplicate(id);
    nav.replace({ view: "detail", id: copy });
    toast({ text: "複製しました" });
  };

  return (
    <article className={s.pane} aria-labelledby="item-title">
      <header className={s.bar}>
        <button
          type="button"
          className={`${shared.iconButton} ${s.back}`}
          aria-label="一覧に戻る"
          onClick={nav.back}
        >
          <Icon name="back" size={24} />
        </button>
        <span className={s.spacer} />
        <button
          type="button"
          className={shared.iconButton}
          aria-pressed={item.favorite}
          aria-label={item.favorite ? "お気に入りから外す" : "お気に入りに入れる"}
          onClick={() => session.setFavorite(id, !item.favorite)}
        >
          <Icon name="star" filled={item.favorite} size={22} />
        </button>
      </header>

      <div className={s.scroll}>
        <div className={s.hero}>
          <Avatar title={item.title} large />
          <div>
            <h1 id="item-title">{item.title || "（名前なし）"}</h1>
            <p>{typeDef(item.type).label}</p>
          </div>
        </div>

        {item.fields.length > 0 ? (
          <dl className={s.fields}>
            {item.fields.map((f) => (
              <Field key={f.key} id={id} field={f} />
            ))}
          </dl>
        ) : (
          item.extras.length === 0 && (
            <p className={s.note}>まだ何も入力されていません。「編集」から追加できます。</p>
          )
        )}

        {item.extras.length > 0 && (
          <section>
            <h2 className={s.sectionTitle}>その他の項目</h2>
            <dl className={s.fields}>
              {item.extras.map((f) => (
                <Field key={f.key} id={id} field={f} />
              ))}
            </dl>
          </section>
        )}

        {item.tags.length > 0 && (
          <ul className={s.tags} aria-label="タグ">
            {item.tags.map((t) => (
              <li key={t}>#{t}</li>
            ))}
          </ul>
        )}

        <dl className={s.meta}>
          {item.groupPath && (
            <div>
              <dt>グループ</dt>
              <dd>{item.groupPath}</dd>
            </div>
          )}
          {item.attachments.length > 0 && (
            <div>
              <dt>添付</dt>
              <dd>{item.attachments.join("、")}（KeePassXC で開けます）</dd>
            </div>
          )}
          <div>
            <dt>更新</dt>
            <dd>{formatDateTime(item.modified)}</dd>
          </div>
          <div>
            <dt>作成</dt>
            <dd>{formatDate(item.created)}</dd>
          </div>
        </dl>
      </div>

      <footer className={s.actions}>
        <button type="button" className={shared.primary} onClick={() => nav.push({ view: "edit", id })}>
          <Icon name="edit" size={18} />
          編集
        </button>
        <button type="button" className={shared.button} onClick={duplicate}>
          <Icon name="duplicate" size={18} />
          複製
        </button>
        <span className={s.spacer} />
        <button type="button" className={`${shared.quiet} ${s.remove}`} onClick={remove}>
          <Icon name="trash" size={18} />
          消去
        </button>
      </footer>
    </article>
  );
}

function Field({ id, field }: { id: string; field: FieldView }) {
  const { session, copy } = useApp();
  const [revealed, setRevealed] = useState<string | null>(null);

  useEffect(() => {
    if (revealed === null) return;
    const t = setTimeout(() => setRevealed(null), REVEAL_MS);
    return () => clearTimeout(t);
  }, [revealed]);

  const url = field.kind === "url" && field.value ? safeUrl(field.value) : null;
  const read = () => session.readField(id, field.key);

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
