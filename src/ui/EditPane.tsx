import { useEffect, useId, useMemo, useRef, useState } from "react";
import { convertDraft, emptyDraft, finishDraft, validateDraft } from "../core/vault/draft";
import {
  ITEM_TYPES,
  isReservedKey,
  knownField,
  typeDef,
  type FieldDef,
  type ItemType,
} from "../core/vault/schema";
import { cleanTag, type ExtraDraft, type ItemDraft } from "../core/vault/vault";
import { useApp } from "./context";
import { Generator } from "./Generator";
import { Icon } from "./Icon";
import { errorMessage } from "./messages";
import { nav } from "./nav";
import { noAssist } from "./PasswordInput";
import shared from "./shared.module.css";
import s from "./Pane.module.css";

export function TypePicker() {
  return (
    <div className={s.pane}>
      <header className={s.bar}>
        <button type="button" className={shared.iconButton} aria-label="やめる" onClick={nav.back}>
          <Icon name="close" size={22} />
        </button>
        <h1>何を追加しますか</h1>
      </header>
      <div className={s.scroll}>
        <ul className={s.types}>
          {ITEM_TYPES.map((t) => (
            <li key={t.id}>
              <button type="button" onClick={() => nav.replace({ view: "edit", id: null, type: t.id })}>
                <Icon name={t.id} size={24} />
                {t.label}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

interface Props {
  id: string | null;
  type: ItemType | undefined;
  allTags: string[];
}

export function EditPane({ id, type, allTags }: Props) {
  const { session, confirm, toast } = useApp();
  const initial = useMemo(
    () => (id === null ? emptyDraft(type ?? "login") : session.draft(id)) ?? emptyDraft("login"),
    [session, id, type],
  );
  const [draft, setDraft] = useState<ItemDraft>(initial);
  const [problem, setProblem] = useState<{ field: string; message: string } | null>(null);
  const form = useRef<HTMLDivElement>(null);
  const def = typeDef(draft.type);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  useEffect(() => {
    if (!dirty) return;
    nav.setGuard(() =>
      confirm({
        title: "編集中の内容を破棄しますか",
        body: "保存していない変更は失われます。",
        action: "破棄する",
        cancel: "編集を続ける",
        danger: true,
      }),
    );
    return () => nav.setGuard(null);
  }, [dirty, confirm]);

  const patch = (p: Partial<ItemDraft>) => {
    setDraft((d) => ({ ...d, ...p }));
    setProblem(null);
  };
  const setValue = (key: string, value: string) => {
    setDraft((d) => ({ ...d, values: { ...d.values, [key]: value } }));
    setProblem(null);
  };
  const setExtra = (index: number, p: Partial<ExtraDraft>) =>
    patch({ extras: draft.extras.map((e, i) => (i === index ? { ...e, ...p } : e)) });

  const save = () => {
    const found = validateDraft(draft);
    if (found) {
      setProblem(found);
      form.current?.querySelector<HTMLElement>(`[data-field="${found.field}"]`)?.focus();
      return;
    }
    try {
      const saved = session.saveItem(id, finishDraft(draft));
      nav.setGuard(null);
      if (id === null) nav.replace({ view: "detail", id: saved });
      else nav.back();
      toast({ text: "保存しました" });
    } catch (e) {
      toast({ text: errorMessage(e), tone: "error" });
    }
  };

  const error = (field: string) => (problem?.field === field ? problem.message : undefined);

  return (
    <div
      className={s.pane}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && (e.key === "Enter" || e.key === "s")) {
          e.preventDefault();
          save();
        }
      }}
    >
      <header className={s.bar}>
        <button type="button" className={shared.iconButton} aria-label="やめる" onClick={nav.back}>
          <Icon name="close" size={22} />
        </button>
        <h1>{id === null ? `${def.label}を追加` : "編集"}</h1>
      </header>

      <div className={s.scroll} ref={form}>
        <div className={s.form}>
          <Input
            def={{ key: "Title", label: `${def.titleLabel}（必須）` }}
            value={draft.title}
            error={error("Title")}
            onChange={(title) => patch({ title })}
            autoFocus={id === null}
          />
          {def.fields.map((f) => (
            <Input
              key={`${def.id}-${f.key}`}
              def={f}
              value={draft.values[f.key] ?? ""}
              error={error(f.key)}
              onChange={(v) => setValue(f.key, v)}
            />
          ))}

          {draft.extras.map((e, i) => (
            <ExtraInput
              key={i}
              extra={e}
              index={i}
              error={error(`extra-${i}`)}
              onChange={(p) => setExtra(i, p)}
              onRemove={() => patch({ extras: draft.extras.filter((_, j) => j !== i) })}
            />
          ))}
          <button
            type="button"
            className={`${shared.quiet} ${s.add}`}
            onClick={() => patch({ extras: [...draft.extras, { key: "", value: "", protected: false }] })}
          >
            <Icon name="plus" size={18} />
            項目を足す
          </button>

          <TagInput tags={draft.tags} all={allTags} onChange={(tags) => patch({ tags })} />

          <label className={shared.field}>
            <span>タイプ</span>
            <select
              className={shared.input}
              value={draft.type}
              onChange={(e) => {
                setDraft((d) => convertDraft(d, e.target.value as ItemType));
                setProblem(null);
              }}
            >
              {ITEM_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <footer className={s.actions}>
        <button type="button" className={`${shared.primary} ${s.save}`} onClick={save}>
          保存
        </button>
        <button type="button" className={shared.button} onClick={nav.back}>
          やめる
        </button>
      </footer>
    </div>
  );
}

interface InputProps {
  def: FieldDef;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}

function Input({ def, value, error, onChange, autoFocus }: InputProps) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const [making, setMaking] = useState(false);
  const masked = !!def.protected && !shown;
  const common = {
    ...noAssist,
    id,
    "data-field": def.key,
    value,
    placeholder: def.placeholder,
    autoFocus,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? `${id}-error` : undefined,
    className: [shared.input, def.protected && shared.mono, def.multiline && masked && shared.masked]
      .filter(Boolean)
      .join(" "),
  } as const;
  return (
    <div className={shared.field}>
      <label htmlFor={id}>{def.label}</label>
      <div className={def.protected ? shared.inputWrap : undefined}>
        {def.multiline ? (
          <textarea {...common} rows={4} onChange={(e) => onChange(e.target.value)} />
        ) : (
          <input
            {...common}
            type={masked ? "password" : "text"}
            inputMode={
              def.kind === "digits" || def.kind === "cardNumber"
                ? "numeric"
                : def.kind === "url"
                  ? "url"
                  : undefined
            }
            list={def.suggestions && `${id}-list`}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
        {def.protected && (
          <button
            type="button"
            className={shared.inputButton}
            aria-pressed={shown}
            aria-label={shown ? `${def.label}を隠す` : `${def.label}を表示`}
            onClick={() => setShown(!shown)}
          >
            <Icon name={shown ? "eyeOff" : "eye"} />
          </button>
        )}
      </div>
      {def.key === "Password" && (
        <button
          type="button"
          className={`${shared.quiet} ${s.add}`}
          aria-expanded={making}
          onClick={() => setMaking(!making)}
        >
          <Icon name="generate" size={18} />
          {making ? "生成を閉じる" : "パスワードを生成"}
        </button>
      )}
      {making && (
        <div className={s.extra}>
          <Generator
            onUse={(password) => {
              onChange(password);
              setShown(true);
              setMaking(false);
            }}
          />
        </div>
      )}
      {def.suggestions && (
        <datalist id={`${id}-list`}>
          {def.suggestions.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      )}
      {error && (
        <p id={`${id}-error`} className={shared.error} role="alert">
          <Icon name="alert" size={18} />
          {error}
        </p>
      )}
    </div>
  );
}

interface ExtraProps {
  extra: ExtraDraft;
  index: number;
  error: string | undefined;
  onChange: (p: Partial<ExtraDraft>) => void;
  onRemove: () => void;
}

/** 利用者が足した項目と、ほかのタイプやアプリから引き継いだ項目。 */
function ExtraInput({ extra, index, error, onChange, onRemove }: ExtraProps) {
  // 固定キーの項目（タイプ変更で残ったもの）は名前を変えさせない
  const [fixed] = useState(() => isReservedKey(extra.key));
  const known = fixed ? knownField(extra.key) : undefined;
  const label = known?.label ?? (extra.key || "値");
  return (
    <fieldset className={s.extra}>
      <legend>{known ? known.label : "追加した項目"}</legend>
      {!fixed && (
        <div className={shared.field}>
          <label htmlFor={`extra-key-${index}`}>項目の名前</label>
          <input
            {...noAssist}
            id={`extra-key-${index}`}
            data-field={`extra-${index}`}
            className={shared.input}
            value={extra.key}
            placeholder="例：秘密の質問"
            autoFocus={extra.key === ""}
            aria-invalid={error ? true : undefined}
            onChange={(e) => onChange({ key: e.target.value })}
          />
          {error && (
            <p className={shared.error} role="alert">
              <Icon name="alert" size={18} />
              {error}
            </p>
          )}
        </div>
      )}
      <Input
        def={{
          key: `extra-value-${index}`,
          label,
          protected: extra.protected,
          multiline: extra.value.includes("\n") || !!known?.multiline,
        }}
        value={extra.value}
        error={undefined}
        onChange={(value) => onChange({ value })}
      />
      <div className={s.extraActions}>
        {!known?.protected && (
          <label className={s.checkbox}>
            <input
              type="checkbox"
              checked={extra.protected}
              onChange={(e) => onChange({ protected: e.target.checked })}
            />
            伏せ字にする
          </label>
        )}
        <span className={s.spacer} />
        <button type="button" className={`${shared.quiet} ${s.remove}`} onClick={onRemove}>
          この項目を外す
        </button>
      </div>
    </fieldset>
  );
}

function TagInput({
  tags,
  all,
  onChange,
}: {
  tags: string[];
  all: string[];
  onChange: (tags: string[]) => void;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const add = (raw: string) => {
    const next = raw
      .split(/[,、;]/)
      .map(cleanTag)
      .filter((t) => t && !tags.includes(t));
    if (next.length) onChange([...tags, ...new Set(next)]);
    setText("");
  };
  return (
    <div className={shared.field}>
      <label htmlFor={id}>タグ</label>
      {tags.length > 0 && (
        <ul className={s.tags}>
          {tags.map((t) => (
            <li key={t}>
              #{t}
              <button
                type="button"
                aria-label={`タグ「${t}」を外す`}
                onClick={() => onChange(tags.filter((x) => x !== t))}
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        {...noAssist}
        id={id}
        className={shared.input}
        value={text}
        list={`${id}-list`}
        placeholder="入力して Enter で追加"
        enterKeyHint="done"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text && add(text)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            add(text);
          }
        }}
      />
      <datalist id={`${id}-list`}>
        {all
          .filter((t) => !tags.includes(t))
          .map((t) => (
            <option key={t} value={t} />
          ))}
      </datalist>
    </div>
  );
}
