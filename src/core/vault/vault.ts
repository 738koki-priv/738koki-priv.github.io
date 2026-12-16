/** 保管庫（KDBX）の読み書き。UI はこのクラスの戻り値だけを扱い、kdbxweb には触れない。 */
import { VaultError } from "../errors";
import { wipe } from "../unlock/master-password";
import {
  applyDefaultKdf,
  kdbxweb,
  readKdf,
  stripIllegalXmlChars,
  upgradeIfWeak,
  type KdfInfo,
} from "./engine";
import { convertDraft } from "./draft";
import {
  FAVORITE_TAG,
  ITEM_TYPE,
  STANDARD_FIELDS,
  TITLE,
  isReservedKey,
  knownField,
  typeDef,
  type FieldDef,
  type ItemType,
} from "./schema";
import { normalize } from "./search";

const { ProtectedValue } = kdbxweb;
type Entry = kdbxweb.KdbxEntry;
type Group = kdbxweb.KdbxGroup;
type FieldValue = kdbxweb.KdbxEntryField;

export const HISTORY_MAX = 10;

/** 一覧に出す情報。機密値は含まない。 */
export interface ItemSummary {
  id: string;
  type: ItemType;
  title: string;
  userName: string;
  url: string;
  tags: string[];
  favorite: boolean;
  modified: number;
  searchText: string;
}

export interface FieldView {
  key: string;
  label: string;
  protected: boolean;
  multiline: boolean;
  kind: FieldDef["kind"];
  /** 保護フィールドは null。表示やコピーの直前に Vault.readField で取り出す */
  value: string | null;
}

export interface ItemDetail extends ItemSummary {
  fields: FieldView[];
  /** 定義にない項目（利用者が足したもの、他のアプリが書いたもの） */
  extras: FieldView[];
  groupPath: string;
  attachments: string[];
  created: number;
  historyCount: number;
}

export interface TrashedItem extends ItemSummary {
  trashedAt: number;
}

/** 以前の版。at（更新日時）で見分ける。同期で並びが変わっても同じ版を指せるようにするため */
export interface HistoryVersion {
  at: number;
  title: string;
  tags: string[];
  fields: FieldView[];
  /** 1つ新しい版で値が変わった項目 */
  changed: string[];
}

export interface ExtraDraft {
  key: string;
  value: string;
  protected: boolean;
}

export interface ItemDraft {
  type: ItemType;
  title: string;
  tags: string[];
  favorite: boolean;
  values: Record<string, string>;
  extras: ExtraDraft[];
}

const text = (v: FieldValue | undefined): string =>
  v === undefined ? "" : typeof v === "string" ? v : v.getText();

/**
 * 更新日時を進める。KDBX は秒までしか記録しないため秒にそろえ、前の値より必ず新しくする。
 * そろえないと、保存して読み直した側が古く見え、統合で誤った履歴ができる。
 */
function nextTime(previous: Date | undefined): Date {
  const now = Math.floor(Date.now() / 1000) * 1000;
  return new Date(Math.max(now, (previous?.getTime() ?? 0) + 1000));
}
function touch(entry: Entry): void {
  const time = nextTime(entry.times.lastModTime);
  entry.times.lastModTime = time;
  entry.times.lastAccessTime = time;
}
function truncateTimes({ times }: Entry): void {
  const toSecond = (d: Date | undefined) => d && new Date(Math.floor(d.getTime() / 1000) * 1000);
  times.lastModTime = toSecond(times.lastModTime);
  times.locationChanged = toSecond(times.locationChanged);
}
function touchLocation(entry: Entry, previous: Date | undefined): void {
  entry.times.locationChanged = nextTime(previous);
}

export class Vault {
  private constructor(private readonly db: kdbxweb.Kdbx) {}

  static create(credentials: kdbxweb.Credentials, name = "保管庫"): Vault {
    const db = kdbxweb.Kdbx.create(credentials, name);
    applyDefaultKdf(db);
    db.meta.historyMaxItems = HISTORY_MAX;
    return new Vault(db);
  }

  static async open(bytes: ArrayBuffer, credentials: kdbxweb.Credentials): Promise<Vault> {
    let db: kdbxweb.Kdbx;
    try {
      db = await kdbxweb.Kdbx.load(bytes, credentials);
    } catch (e) {
      wipe(credentials.passwordHash);
      throw toVaultError(e);
    }
    db.xml = undefined; // 読み込みに使った XML を抱え続けない
    return new Vault(db);
  }

  /** 外から取り込んだファイルを、このアプリの要件に合わせる。中身は変えない。 */
  adopt(): { upgraded: boolean } {
    const upgraded = upgradeIfWeak(this.db);
    this.db.createRecycleBin();
    return { upgraded };
  }

  async toBytes(): Promise<ArrayBuffer> {
    const bytes = await this.db.save();
    this.db.xml = undefined;
    return bytes;
  }

  /** クイック解錠で包むための、パスワードのハッシュの写し。受け取った側がゼロ埋めすること。 */
  copyPasswordHash(): Uint8Array<ArrayBuffer> {
    const hash = this.db.credentials.passwordHash;
    if (!hash) throw new VaultError("no-vault");
    return new Uint8Array(hash.getBinary());
  }

  get kdf(): KdfInfo {
    return readKdf(this.db);
  }

  get formatVersion(): string {
    return `KDBX ${this.db.versionMajor}.${this.db.versionMinor}`;
  }

  /* ---------- 読み取り ---------- */

  list(): ItemSummary[] {
    const out: ItemSummary[] = [];
    for (const entry of this.db.getDefaultGroup().allEntries()) {
      if (!this.inRecycleBin(entry)) out.push(summarize(entry));
    }
    return out;
  }

  detail(id: string): ItemDetail | null {
    const entry = this.find(id);
    if (!entry || this.inRecycleBin(entry)) return null;
    const summary = summarize(entry);
    const def = typeDef(summary.type);
    return {
      ...summary,
      fields: def.fields
        .map((f) => viewField(entry, f.key, f))
        .filter((f) => text(entry.fields.get(f.key)) !== ""),
      extras: extraKeys(entry).map((key) => viewField(entry, key, knownField(key))),
      groupPath: groupPath(entry.parentGroup),
      attachments: [...entry.binaries.keys()],
      created: entry.times.creationTime?.getTime() ?? 0,
      historyCount: entry.history.length,
    };
  }

  /** ごみ箱の中身。新しく消した順。 */
  trash(): TrashedItem[] {
    return [...this.db.getDefaultGroup().allEntries()]
      .filter((e) => this.inRecycleBin(e))
      .map((e) => ({ ...summarize(e), trashedAt: e.locationChanged }))
      .sort((a, b) => b.trashedAt - a.trashedAt);
  }

  /** 以前の版。新しい順。 */
  history(id: string): HistoryVersion[] {
    const entry = this.find(id);
    if (!entry) return [];
    const versions = [...entry.history].sort((a, b) => b.lastModTime - a.lastModTime);
    return versions.map((v, i) => {
      const newer = versions[i - 1] ?? entry;
      const def = typeDef(text(v.fields.get(ITEM_TYPE)));
      const keys = [...def.fields.map((f) => f.key), ...extraKeys(v)];
      const all = new Set([TITLE, ...keys, ...newer.fields.keys()]);
      all.delete(ITEM_TYPE);
      return {
        at: v.lastModTime,
        title: text(v.fields.get(TITLE)),
        tags: v.tags.filter((t) => t !== FAVORITE_TAG),
        fields: keys
          .filter((key) => text(v.fields.get(key)) !== "")
          .map((key) => viewField(v, key, def.fields.find((f) => f.key === key) ?? knownField(key))),
        changed: [...all]
          .filter((key) => text(v.fields.get(key)) !== text(newer.fields.get(key)))
          .map((key) => (key === TITLE ? "名前" : (knownField(key)?.label ?? key))),
      };
    });
  }

  readHistoryField(id: string, at: number, key: string): string {
    return text(this.version(id, at)?.fields.get(key));
  }

  /** 1つのフィールドの値を平文で返す。戻り値を state などに長く持たないこと。 */
  readField(id: string, key: string): string {
    return text(this.find(id)?.fields.get(key));
  }

  draft(id: string): ItemDraft | null {
    const entry = this.find(id);
    if (!entry) return null;
    const summary = summarize(entry);
    const values: Record<string, string> = {};
    for (const f of typeDef(summary.type).fields) values[f.key] = text(entry.fields.get(f.key));
    return {
      type: summary.type,
      title: summary.title,
      tags: summary.tags,
      favorite: summary.favorite,
      values,
      extras: extraKeys(entry).map((key) => {
        const v = entry.fields.get(key);
        return { key, value: text(v), protected: v instanceof ProtectedValue };
      }),
    };
  }

  /* ---------- 書き込み ---------- */

  /** id が null なら新規作成。変更がなければ履歴も更新日時も動かさない。 */
  save(id: string | null, draft: ItemDraft): string {
    const title = clean(draft.title).trim();
    if (!title) throw new VaultError("invalid-input", "title is empty");
    const def = typeDef(draft.type);

    const existing = id === null ? null : this.find(id);
    if (id !== null && !existing) throw new VaultError("invalid-input", "item not found");

    const next = new Map<string, FieldValue>();
    const put = (key: string, value: string, protect: boolean) =>
      next.set(key, protect ? ProtectedValue.fromString(value) : clean(value));
    const keepProtected = (key: string) => existing?.fields.get(key) instanceof ProtectedValue;

    put(TITLE, title, keepProtected(TITLE));
    for (const f of def.fields) {
      const value = draft.values[f.key] ?? "";
      if (value !== "" || isStandard(f.key)) put(f.key, value, !!f.protected || keepProtected(f.key));
    }
    for (const extra of draft.extras) {
      const key = clean(extra.key).trim();
      if (key === "") throw new VaultError("invalid-input", "field name is empty");
      if (next.has(key) || key === ITEM_TYPE) throw new VaultError("invalid-input", "duplicate field name");
      put(key, extra.value, extra.protected || !!knownField(key)?.protected);
    }
    for (const key of STANDARD_FIELDS) if (!next.has(key)) put(key, "", key === "Password");
    // ItemType のない既存の項目は、login のままならフィールドを足さない
    if (def.id !== "login" || !existing || existing.fields.has(ITEM_TYPE)) next.set(ITEM_TYPE, def.id);

    const tags = toTags(draft.tags, draft.favorite);

    if (existing) {
      if (sameFields(existing.fields, next) && sameTags(existing.tags, tags)) return existing.uuid.id;
      this.remember(existing);
      existing.fields = next;
      existing.tags = tags;
      touch(existing);
      return existing.uuid.id;
    }
    const entry = this.db.createEntry(this.db.getDefaultGroup());
    entry.fields = next;
    entry.tags = tags;
    return entry.uuid.id;
  }

  /** 取り込みによる上書き。draft にある値だけを差し替え、ほかの項目は残す。 */
  overwrite(id: string, draft: ItemDraft): void {
    const old = this.draft(id);
    if (!old) throw new VaultError("invalid-input", "item not found");
    const next = convertDraft(old, draft.type);
    const added = new Map(draft.extras.map((e) => [e.key, e]));
    this.save(id, {
      ...next,
      tags: [...new Set([...next.tags, ...draft.tags])],
      values: { ...next.values, ...draft.values },
      extras: [
        ...next.extras.map((e) => {
          const replacement = added.get(e.key);
          added.delete(e.key);
          return replacement ?? e;
        }),
        ...added.values(),
      ],
    });
  }

  setFavorite(id: string, favorite: boolean): void {
    const entry = this.find(id);
    if (!entry) return;
    entry.tags = toTags(
      entry.tags.filter((t) => t !== FAVORITE_TAG),
      favorite,
    );
    touch(entry);
  }

  duplicate(id: string): string {
    const source = this.find(id);
    if (!source) throw new VaultError("invalid-input", "item not found");
    const copy = this.db.createEntry(source.parentGroup ?? this.db.getDefaultGroup());
    const { uuid, times } = copy;
    copy.copyFrom(source);
    copy.uuid = uuid;
    copy.times = times;
    copy.fields.set(TITLE, `${text(source.fields.get(TITLE))} のコピー`);
    return uuid.id;
  }

  /** 以前の版の内容に戻す。いまの内容は履歴に残る。添付とグループは変えない。 */
  revert(id: string, at: number): void {
    const entry = this.find(id);
    const version = this.version(id, at);
    if (!entry || !version) return;
    const source = new kdbxweb.KdbxEntry();
    source.copyFrom(version); // 保護フィールドも別の実体にする
    this.remember(entry);
    entry.fields = source.fields;
    entry.tags = source.tags;
    touch(entry);
  }

  /** ごみ箱へ移す。 */
  remove(id: string): void {
    const entry = this.find(id);
    if (!entry || this.inRecycleBin(entry)) return;
    this.db.createRecycleBin(); // 無効なままだと完全に消えてしまうため、必ず用意する
    const moved = entry.times.locationChanged;
    this.db.remove(entry);
    touchLocation(entry, moved);
  }

  /** ごみ箱から元のグループへ戻す。元のグループがなければルート直下に置く。 */
  restore(id: string): void {
    const entry = this.find(id);
    if (!entry || !this.inRecycleBin(entry)) return;
    const previous = entry.previousParentGroup && this.db.getGroup(entry.previousParentGroup);
    const target = previous && !this.groupInRecycleBin(previous) ? previous : this.db.getDefaultGroup();
    const moved = entry.times.locationChanged;
    this.db.move(entry, target);
    touchLocation(entry, moved);
  }

  /** ごみ箱の項目を完全に消す。id を省くと、ごみ箱を空にする。元に戻せない。 */
  purge(id?: string): void {
    const entries = [...this.db.getDefaultGroup().allEntries()];
    for (const entry of entries) {
      if (this.inRecycleBin(entry) && (id === undefined || entry.uuid.id === id)) this.db.move(entry, null);
    }
    const bin = this.db.meta.recycleBinUuid && this.db.getGroup(this.db.meta.recycleBinUuid);
    if (id === undefined && bin) for (const group of [...bin.groups]) this.db.move(group, null);
  }

  /* ---------- 統合 ---------- */

  /**
   * ほかの端末で変わった保管庫を取り込む。どちらの変更も残す。
   * 同じ項目を両方で編集していたら、新しいほうを採り、古いほうは履歴に入れる。
   * もとが別々の保管庫なら、相手の項目を足す。
   */
  merge(other: Vault): void {
    if (!this.sharesOrigin(other)) return this.include(other);
    const root = this.db.getDefaultGroup();
    // ファイルから読んだ側は秒までしか持たない。手元も秒にそろえないと、同じ版が別物に見える
    for (const entry of root.allEntries()) for (const e of [entry, ...entry.history]) truncateTimes(e);
    const mine = new Map([...root.allEntries()].map((e) => [e.uuid.id, e]));
    for (const theirs of other.db.getDefaultGroup().allEntries()) {
      const entry = mine.get(theirs.uuid.id);
      if (!entry) continue;
      // 同じ秒に別々の編集をすると、kdbxweb は相手の編集を捨てる。手元を1秒進めて、相手を履歴に残す
      if (entry.lastModTime === theirs.lastModTime && !sameContent(entry, theirs)) touchPast(entry);
    }
    for (const entry of mine.values()) {
      // 手元の履歴はすべて残す。指定しないと、途中の版が相手側で消されたものとみなされる
      entry._editState = { added: entry.history.map((h) => h.lastModTime), deleted: [] };
    }
    this.db.merge(other.db); // 履歴の件数も、ここで上限にそろう
    this.db.removeLocalEditState();
  }

  /** 同じ保管庫から分かれたものか */
  sharesOrigin(other: Vault): boolean {
    return this.db.getDefaultGroup().uuid.equals(other.db.getDefaultGroup().uuid);
  }

  /** もとが別の保管庫の項目を足す。内容がまったく同じものは足さない。ごみ箱は対象にしない。 */
  private include(other: Vault): void {
    const mine = [...this.db.getDefaultGroup().allEntries()].filter((e) => !this.inRecycleBin(e));
    for (const entry of other.db.getDefaultGroup().allEntries()) {
      if (other.inRecycleBin(entry) || mine.some((e) => sameContent(e, entry))) continue;
      const names: string[] = [];
      for (let g = entry.parentGroup; g?.parentGroup; g = g.parentGroup) names.unshift(g.name ?? "");
      let group = this.db.getDefaultGroup();
      for (const name of names) {
        group = group.groups.find((g) => g.name === name) ?? this.db.createGroup(group, name);
      }
      const modified = entry.times.lastModTime;
      const added = this.db.importEntry(entry, group, other.db);
      added.times.lastModTime = modified;
    }
  }

  /** マスターパスワードを変えた日時。どちらの端末のパスワードを残すかを決めるのに使う */
  get passwordChangedAt(): number {
    return this.db.meta.keyChanged?.getTime() ?? 0;
  }

  /** マスターパスワードを変える。次の保存から、新しいものが要る。 */
  changePassword(credentials: kdbxweb.Credentials): void {
    this.setCredentials(credentials);
    this.db.meta.keyChanged = nextTime(this.db.meta.keyChanged);
  }

  /** 資格情報を差し替える。次の保存から、新しいマスターパスワードで暗号化される。 */
  setCredentials(credentials: kdbxweb.Credentials): void {
    wipe(this.db.credentials.passwordHash);
    this.db.credentials = credentials;
  }

  /** 資格情報と保護フィールドをゼロ埋めする。以後このインスタンスは使えない。 */
  dispose(): void {
    wipe(this.db.credentials.passwordHash);
    wipe(this.db.credentials.keyFileHash);
    for (const entry of this.db.getDefaultGroup().allEntries()) {
      for (const e of [entry, ...entry.history]) {
        for (const v of e.fields.values()) if (v instanceof ProtectedValue) wipe(v);
        e.fields.clear();
      }
    }
    this.db.groups = [];
    this.db.xml = undefined;
  }

  /* ---------- 内部 ---------- */

  private find(id: string): Entry | null {
    for (const entry of this.db.getDefaultGroup().allEntries()) if (entry.uuid.id === id) return entry;
    return null;
  }

  private version(id: string, at: number): Entry | undefined {
    return this.find(id)?.history.find((h) => h.lastModTime === at);
  }

  private remember(entry: Entry): void {
    entry.pushHistory();
    const max = this.db.meta.historyMaxItems ?? HISTORY_MAX;
    if (max >= 0 && entry.history.length > max) entry.removeHistory(0, entry.history.length - max);
  }

  private inRecycleBin(entry: Entry): boolean {
    return this.groupInRecycleBin(entry.parentGroup);
  }

  private groupInRecycleBin(group: Group | undefined): boolean {
    const bin = this.db.meta.recycleBinUuid;
    if (!bin) return false;
    for (let g = group; g; g = g.parentGroup) if (g.uuid.equals(bin)) return true;
    return false;
  }
}

function sameContent(a: Entry, b: Entry): boolean {
  return (
    sameFields(a.fields, b.fields) &&
    sameTags(a.tags, b.tags) &&
    a.binaries.size === b.binaries.size &&
    [...a.binaries.keys()].every((name) => b.binaries.has(name))
  );
}

function touchPast(entry: Entry): void {
  entry.times.lastModTime = new Date(entry.lastModTime + 1000);
}

function summarize(entry: Entry): ItemSummary {
  const field = (key: string) => text(entry.fields.get(key));
  const tags = entry.tags.filter((t) => t !== FAVORITE_TAG);
  const searchable = [field(TITLE), field("UserName"), field("URL"), field("Notes"), ...tags];
  for (const [key, value] of entry.fields) {
    if (typeof value === "string" && !isStandard(key) && key !== ITEM_TYPE) searchable.push(value);
  }
  return {
    id: entry.uuid.id,
    type: typeDef(field(ITEM_TYPE)).id,
    title: field(TITLE),
    userName: field("UserName"),
    url: field("URL"),
    tags,
    favorite: entry.tags.includes(FAVORITE_TAG),
    modified: entry.times.lastModTime?.getTime() ?? 0,
    searchText: normalize(searchable.join("\n")),
  };
}

/** 現在のタイプの定義にない項目。空の標準フィールドは出さない。 */
function extraKeys(entry: Entry): string[] {
  const own = new Set(typeDef(text(entry.fields.get(ITEM_TYPE))).fields.map((f) => f.key));
  return [...entry.fields.keys()].filter(
    (key) =>
      key !== TITLE &&
      key !== ITEM_TYPE &&
      !own.has(key) &&
      !(isReservedKey(key) && text(entry.fields.get(key)) === ""),
  );
}

function viewField(entry: Entry, key: string, def: FieldDef | undefined): FieldView {
  const value = entry.fields.get(key);
  const isProtected = !!def?.protected || value instanceof ProtectedValue;
  const plain = text(value);
  return {
    key,
    label: def?.label ?? key,
    protected: isProtected,
    multiline: !!def?.multiline || plain.includes("\n"),
    kind: def?.kind,
    value: isProtected ? null : plain,
  };
}

function groupPath(group: Group | undefined): string {
  const names: string[] = [];
  for (let g = group; g?.parentGroup; g = g.parentGroup) names.unshift(g.name ?? "");
  return names.join(" / ");
}

const isStandard = (key: string): boolean => (STANDARD_FIELDS as readonly string[]).includes(key);
const clean = (s: string): string => stripIllegalXmlChars(s).replace(/\r\n?/g, "\n");

/** KDBX のタグは , と ; で区切られるため、名前の中には使えない。 */
export function cleanTag(tag: string): string {
  return clean(tag)
    .replace(/[,;\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function toTags(tags: string[], favorite: boolean): string[] {
  const set = new Set(tags.map(cleanTag).filter(Boolean));
  if (favorite) set.add(FAVORITE_TAG);
  return [...set];
}

function sameFields(a: Map<string, FieldValue>, b: Map<string, FieldValue>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of b) {
    const old = a.get(key);
    if (old === undefined || typeof old !== typeof value || text(old) !== text(value)) return false;
  }
  return true;
}

const sameTags = (a: string[], b: string[]): boolean =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

function toVaultError(e: unknown): VaultError {
  if (e instanceof VaultError) return e;
  const codes = kdbxweb.Consts.ErrorCodes;
  if (e instanceof kdbxweb.KdbxError) {
    if (e.code === codes.InvalidKey) return new VaultError("wrong-password");
    if (e.code === codes.BadSignature) return new VaultError("not-kdbx");
    if (e.code === codes.InvalidVersion || e.code === codes.Unsupported) return new VaultError("unsupported");
  }
  return new VaultError("corrupt");
}
