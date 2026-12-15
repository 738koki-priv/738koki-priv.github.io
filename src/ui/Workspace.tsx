import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { SessionSnapshot } from "../core/session/session";
import { ITEM_TYPES, type ItemType } from "../core/vault/schema";
import { matches } from "../core/vault/search";
import type { ItemSummary } from "../core/vault/vault";
import { useApp } from "./context";
import { DetailPane } from "./DetailPane";
import { EditPane, TypePicker } from "./EditPane";
import { formatRecent } from "./format";
import { Icon, type IconName } from "./Icon";
import { ItemList } from "./ItemList";
import { quickName } from "./device";
import { nav, useView } from "./nav";
import { QuickRegister } from "./QuickRegister";
import { SettingsPane } from "./SettingsPane";
import shared from "./shared.module.css";
import s from "./Workspace.module.css";

type Filter =
  { kind: "all" } | { kind: "favorite" } | { kind: "type"; type: ItemType } | { kind: "tag"; tag: string };

const ALL: Filter = { kind: "all" };
const collator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });
const sameFilter = (a: Filter, b: Filter) => JSON.stringify(a) === JSON.stringify(b);

function accepts(f: Filter, item: ItemSummary): boolean {
  switch (f.kind) {
    case "all":
      return true;
    case "favorite":
      return item.favorite;
    case "type":
      return item.type === f.type;
    case "tag":
      return item.tags.includes(f.tag);
  }
}

export function Workspace({ snap }: { snap: SessionSnapshot }) {
  const { session, settings, updateSettings } = useApp();
  const view = useView();
  const [query, setQuery] = useState("");
  const [chosen, setFilter] = useState<Filter>(ALL);
  const search = useRef<HTMLInputElement>(null);
  const { items } = snap;

  const filters = useMemo(() => {
    const count = (f: Filter) => items.reduce((n, i) => n + (accepts(f, i) ? 1 : 0), 0);
    const make = (filter: Filter, label: string, icon: IconName | null) => ({
      filter,
      label,
      icon,
      count: count(filter),
    });
    const tags = [...new Set(items.flatMap((i) => i.tags))].sort(collator.compare);
    return {
      main: [make(ALL, "すべて", "list"), make({ kind: "favorite" }, "お気に入り", "star")],
      types: ITEM_TYPES.map((t) => make({ kind: "type", type: t.id }, t.label, t.id)).filter(
        (f) => f.count > 0,
      ),
      tags: tags.map((tag) => make({ kind: "tag", tag }, tag, null)),
    };
  }, [items]);

  // 絞り込みに使っていたタグやタイプの最後の1件が消えたら「すべて」に戻す
  const filter = [...filters.main, ...filters.types, ...filters.tags].some((f) =>
    sameFilter(f.filter, chosen),
  )
    ? chosen
    : ALL;

  const deferred = useDeferredValue(query);
  const visible = useMemo(() => {
    const found = items.filter((i) => accepts(filter, i) && matches(i.searchText, deferred));
    return found.sort((a, b) =>
      settings.sort === "modified" ? b.modified - a.modified : collator.compare(a.title, b.title),
    );
  }, [items, filter, deferred, settings.sort]);

  const select = (next: Filter) => {
    setFilter(next);
    if (view.view === "settings") void nav.leaveTo(nav.back);
  };
  const openItem = (id: string) =>
    void nav.leaveTo(() => {
      if (view.view === "detail" && view.id === id) return;
      (view.view === "list" ? nav.push : nav.replace)({ view: "detail", id });
    });
  const goNew = () =>
    void nav.leaveTo(() => (view.view === "list" ? nav.push : nav.replace)({ view: "edit", id: null }));
  const goSettings = () =>
    void nav.leaveTo(() => (view.view === "list" ? nav.push : nav.replace)({ view: "settings" }));
  const goList = () => {
    if (view.view !== "list") void nav.leaveTo(nav.back);
  };

  /* キーボード操作 */
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.isComposing || document.querySelector("dialog[open]")) return;
    const typing = e.target instanceof HTMLElement && e.target.matches("input, textarea, select");
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if ((mod && key === "k") || (key === "/" && !typing && !mod)) {
      e.preventDefault();
      const focus = () => (search.current?.focus(), search.current?.select());
      if (search.current?.offsetParent) focus();
      else void nav.leaveTo(() => (nav.back(), setTimeout(focus, 50)));
    } else if (mod && key === "l") {
      e.preventDefault();
      void session.lock();
    } else if (key === "escape") {
      if (e.target === search.current && query) setQuery("");
      else if (view.view !== "list") nav.back();
      else (document.activeElement as HTMLElement | null)?.blur();
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const selectedId = view.view === "detail" || view.view === "edit" ? view.id : null;
  const selectedGone = view.view === "detail" && !items.some((i) => i.id === view.id);

  return (
    <div className={s.workspace} data-view={view.view}>
      <nav className={s.sidebar} aria-label="絞り込み">
        <FilterGroup list={filters.main} current={filter} onSelect={select} />
        {filters.types.length > 0 && (
          <FilterGroup title="タイプ" list={filters.types} current={filter} onSelect={select} />
        )}
        {filters.tags.length > 0 && (
          <FilterGroup title="タグ" list={filters.tags} current={filter} onSelect={select} />
        )}
        <div className={s.sidebarEnd}>
          <button
            type="button"
            className={s.sideRow}
            aria-current={view.view === "settings" || undefined}
            onClick={goSettings}
          >
            <Icon name="sliders" />
            <span>設定</span>
          </button>
          <button type="button" className={s.sideRow} onClick={() => void session.lock()}>
            <Icon name="lock" />
            <span>ロック</span>
            <kbd>Ctrl+L</kbd>
          </button>
        </div>
      </nav>

      <section className={s.listPane} aria-label="項目の一覧">
        <header className={s.listHead}>
          <div className={s.searchRow}>
            <div className={s.search}>
              <Icon name="search" />
              <input
                ref={search}
                type="text"
                inputMode="search"
                enterKeyHint="search"
                placeholder="検索"
                aria-label="項目を検索"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    document.querySelector<HTMLElement>("[data-item-row]")?.focus();
                  }
                }}
              />
              {query && (
                <button
                  type="button"
                  aria-label="検索を消す"
                  onClick={() => (setQuery(""), search.current?.focus())}
                >
                  <Icon name="close" size={18} />
                </button>
              )}
            </div>
            <button
              type="button"
              className={`${shared.iconButton} ${s.midOnly}`}
              aria-label="設定"
              onClick={goSettings}
            >
              <Icon name="sliders" />
            </button>
            <button
              type="button"
              className={`${shared.iconButton} ${s.notWide}`}
              aria-label="ロックする"
              onClick={() => void session.lock()}
            >
              <Icon name="lock" />
            </button>
            <button
              type="button"
              className={`${shared.primary} ${s.newButton}`}
              aria-label="追加"
              onClick={goNew}
            >
              <Icon name="plus" size={18} />
              <span>追加</span>
            </button>
          </div>
          <div className={s.chips} role="group" aria-label="絞り込み">
            {[...filters.main, ...filters.types, ...filters.tags].map((f) => (
              <button
                key={JSON.stringify(f.filter)}
                type="button"
                className={s.chip}
                aria-pressed={sameFilter(f.filter, filter)}
                onClick={() => setFilter(f.filter)}
              >
                {f.filter.kind === "tag" ? `#${f.label}` : f.label}
              </button>
            ))}
          </div>
          <div className={s.listMeta}>
            <SaveStatus snap={snap} onOpen={goSettings} />
            <label className={s.sort}>
              <span className={s.srOnly}>並び順</span>
              <select
                value={settings.sort}
                onChange={(e) => updateSettings({ sort: e.target.value as "name" | "modified" })}
              >
                <option value="name">名前順</option>
                <option value="modified">更新日時順</option>
              </select>
            </label>
          </div>
        </header>
        {snap.quickSupported && !snap.quick && !settings.quickPromptClosed && (
          <section className={s.prompt} aria-labelledby="quick-prompt">
            <h2 id="quick-prompt">次から {quickName} で開けるようにしますか</h2>
            <QuickRegister onClose={() => updateSettings({ quickPromptClosed: true })} />
          </section>
        )}
        {visible.length > 0 ? (
          <ItemList items={visible} selectedId={selectedId} onOpen={openItem} />
        ) : (
          <div className={s.empty}>
            {items.length === 0 ? (
              <>
                <h2>まだ項目がありません</h2>
                <p>よく使うログインを1つ登録してみてください。</p>
                <button type="button" className={shared.primary} onClick={goNew}>
                  <Icon name="plus" size={18} />
                  最初の項目を追加
                </button>
              </>
            ) : (
              <>
                <h2>見つかりません</h2>
                <p>
                  {query ? `「${query}」に一致する項目はありません。` : "この条件に合う項目はありません。"}
                  パスワードなどの伏せ字の項目は検索の対象外です。
                </p>
                <button
                  type="button"
                  className={shared.button}
                  onClick={() => (setQuery(""), setFilter(ALL))}
                >
                  条件を消す
                </button>
              </>
            )}
          </div>
        )}
      </section>

      <main className={s.mainPane}>
        {(view.view === "list" || selectedGone) && (
          <div className={s.placeholder}>
            <p>一覧から項目を選ぶと、ここに表示します。</p>
          </div>
        )}
        {view.view === "detail" && !selectedGone && <DetailPane key={view.id} id={view.id} items={items} />}
        {view.view === "edit" && view.id === null && !view.type && <TypePicker />}
        {view.view === "edit" && (view.id !== null || view.type) && (
          <EditPane
            key={view.id ?? view.type}
            id={view.id}
            type={view.type}
            allTags={filters.tags.map((t) => t.label)}
          />
        )}
        {view.view === "settings" && <SettingsPane snap={snap} />}
      </main>

      <nav className={s.bottomNav} aria-label="メイン">
        <button type="button" aria-current={view.view === "list" || undefined} onClick={goList}>
          <Icon name="list" size={22} />
          一覧
        </button>
        <button type="button" className={s.bottomNew} onClick={goNew}>
          <Icon name="plus" size={24} />
          <span className={s.srOnly}>項目を追加</span>
        </button>
        <button type="button" aria-current={view.view === "settings" || undefined} onClick={goSettings}>
          <Icon name="sliders" size={22} />
          設定
        </button>
      </nav>
    </div>
  );
}

interface FilterEntry {
  filter: Filter;
  label: string;
  icon: IconName | null;
  count: number;
}

function FilterGroup(p: {
  title?: string;
  list: FilterEntry[];
  current: Filter;
  onSelect: (f: Filter) => void;
}) {
  return (
    <div className={s.filterGroup}>
      {p.title && <h2>{p.title}</h2>}
      {p.list.map((f) => (
        <button
          key={JSON.stringify(f.filter)}
          type="button"
          className={s.sideRow}
          aria-pressed={sameFilter(f.filter, p.current)}
          onClick={() => p.onSelect(f.filter)}
        >
          {f.icon ? <Icon name={f.icon} /> : <span className={s.hash}>#</span>}
          <span>{f.label}</span>
          <span className={s.count}>{f.count}</span>
        </button>
      ))}
    </div>
  );
}

function SaveStatus({ snap, onOpen }: { snap: SessionSnapshot; onOpen: () => void }) {
  const { session } = useApp();
  if (snap.saveState === "error") {
    return (
      <button type="button" className={`${s.status} ${s.statusError}`} onClick={session.retrySave}>
        <Icon name="alert" size={16} />
        保存できていません。再試行
      </button>
    );
  }
  return (
    <button type="button" className={s.status} onClick={onOpen}>
      <Icon name={snap.saveState === "saving" ? "device" : "check"} size={16} />
      {snap.saveState === "saving" ? "保存しています…" : `この端末に保存済み ${formatRecent(snap.savedAt)}`}
    </button>
  );
}
