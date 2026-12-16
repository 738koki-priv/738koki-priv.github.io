/**
 * 表の1行を1つの項目に変える。
 *
 * 1行目は見出し。列の意味は見出しで決める。順番は問わない。
 *  - 共通: 種類、名前、ユーザー名、パスワード、URL、メモ、ワンタイムパスワード、タグ
 *  - タイプごとの項目: schema.ts の表示名（「カード番号」など）か固定キー（CardNumber など）
 *  - それ以外の列は、見出しを名前にした任意項目になる
 * Chrome・Edge・iPhone の「パスワード」の書き出しは、共通の別名で読める。
 */
import { VaultError } from "../errors";
import { toOtpauth } from "../totp/totp";
import { ITEM_TYPES, TITLE, isReservedKey, knownField, typeDef, type ItemType } from "../vault/schema";
import type { ExtraDraft, ItemDraft, ItemSummary } from "../vault/vault";
import { normalize } from "../vault/search";
import { parseTable } from "./table";

const simplify = (s: string): string => normalize(s).replace(/[\s_\-・]/g, "");

const COMMON: Record<string, readonly string[]> = {
  type: ["種類", "タイプ", "type"],
  [TITLE]: ["名前", "タイトル", "サービス名", "title", "name"],
  UserName: [
    "ユーザー名",
    "ユーザー名・メール",
    "ユーザーID",
    "ログインID",
    "ID",
    "メール",
    "メールアドレス",
    "username",
    "user",
    "email",
    "login",
  ],
  Password: ["パスワード", "password", "pass"],
  URL: ["URL", "アドレス", "サイト", "website", "web site", "login uri"],
  Notes: ["メモ", "備考", "note", "notes", "comment"],
  otp: ["ワンタイムパスワード", "otpauth", "otp", "totp", "2fa"],
  tags: ["タグ", "tags", "tag"],
};
const COMMON_KEYS = new Map(
  Object.entries(COMMON).flatMap(([key, names]) => names.map((n) => [simplify(n), key] as const)),
);
const TYPE_ALIASES: Partial<Record<ItemType, readonly string[]>> = {
  login: ["ログイン", "web"],
  card: ["カード"],
  bank: ["銀行", "口座"],
  server: ["サーバー", "ssh"],
  apikey: ["apiキー", "ライセンス"],
  note: ["メモ"],
};
const TYPE_NAMES = new Map(
  ITEM_TYPES.flatMap((t) =>
    [t.id, t.label, ...(TYPE_ALIASES[t.id] ?? [])].map((n) => [simplify(n), t.id] as const),
  ),
);
const SECRET_HEADER = /パス|暗証|秘密|pass|pin|secret|key|token/i;

export interface ImportResult {
  drafts: ItemDraft[];
  /** 名前の列が空で、URL などから名前を付けた行 */
  unnamed: number;
  /** 種類を読み取れず、Web ログインとして扱う行 */
  unknownTypes: number;
  /** ワンタイムパスワードを読み取れず、任意項目として残す行 */
  badOtp: number;
}

export function readImport(source: string): ImportResult {
  const [header, ...rows] = parseTable(source);
  const names = (header ?? []).map((h) => h.trim());
  const common = names.map((n) => COMMON_KEYS.get(simplify(n)));
  if (!common.includes(TITLE) && !common.includes("URL")) throw new VaultError("no-header");
  const result: ImportResult = { drafts: [], unnamed: 0, unknownTypes: 0, badOtp: 0 };

  for (const row of rows) {
    const cell = (key: string) => row[common.indexOf(key)]?.trim() ?? "";
    const typeName = common.includes("type") ? cell("type") : "";
    const type = TYPE_NAMES.get(simplify(typeName));
    if (typeName && !type) result.unknownTypes++;
    const def = typeDef(type);
    const own = new Map(
      def.fields.flatMap((f) => [f.key, f.label].map((n) => [simplify(n), f.key] as const)),
    );
    const ownKeys = new Set(def.fields.map((f) => f.key));
    const values: Record<string, string> = {};
    const extras: ExtraDraft[] = [];
    const used = new Set<string>();

    const addExtra = (name: string, value: string, secret: boolean) => {
      let key = name || "項目";
      for (let n = 2; used.has(key) || ownKeys.has(key) || key === TITLE || key === "ItemType"; n++)
        key = `${name || "項目"} ${n}`;
      used.add(key);
      extras.push({ key, value, protected: secret });
    };

    names.forEach((name, i) => {
      // パスワードは前後の空白も値の一部とみなす
      const raw = row[i] ?? "";
      if (raw.trim() === "") return;
      const key = own.get(simplify(name)) ?? common[i];
      if (key === "type" || key === TITLE || key === "tags") return;
      const value = key && (knownField(key)?.protected ?? false) ? raw : raw.trim();
      if (key === undefined) addExtra(name, value, SECRET_HEADER.test(name));
      else if (key === "otp") {
        const uri = toOtpauth(value, cell(TITLE), cell("UserName"));
        if (!uri) {
          result.badOtp++;
          addExtra(name, value, true);
        } else if (ownKeys.has("otp")) values["otp"] = uri;
        else addExtra("otp", uri, true);
      } else if (ownKeys.has(key) && values[key] === undefined) values[key] = value;
      else if (isReservedKey(key) && !used.has(key) && !ownKeys.has(key))
        addExtra(key, value, !!knownField(key)?.protected);
      else addExtra(name, value, !!knownField(key)?.protected);
    });

    let title = cell(TITLE);
    if (!title) {
      title = hostOf(cell("URL")) || cell("UserName") || "名前なし";
      result.unnamed++;
    }
    const tags = cell("tags")
      .split(/[,、;]/)
      .map((t) => t.trim())
      .filter(Boolean);
    result.drafts.push({ type: def.id, title, tags, favorite: false, values, extras });
  }
  if (result.drafts.length === 0) throw new VaultError("no-rows");
  result.drafts = withoutRepeats(result.drafts);
  return result;
}

function hostOf(url: string): string {
  try {
    return new URL(/^[a-z]+:/i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** 表の中でまったく同じ行は1つにする。パスワードだけ違う行は両方残す。 */
function withoutRepeats(drafts: ItemDraft[]): ItemDraft[] {
  return [...new Map(drafts.map((d) => [JSON.stringify(d), d])).values()];
}

const valueOf = (d: ItemDraft, key: string): string =>
  d.values[key] ?? d.extras.find((e) => e.key === key)?.value ?? "";
const identity = (title: string, user: string, url: string) =>
  JSON.stringify([title.trim(), user.trim(), url.trim()]);

/** 名前・ユーザー名・URL がすべて一致する、登録済みの項目を引く。 */
export function duplicateFinder(items: readonly ItemSummary[]): (draft: ItemDraft) => string | undefined {
  const known = new Map(items.map((i) => [identity(i.title, i.userName, i.url), i.id]));
  return (d) => known.get(identity(d.title, valueOf(d, "UserName"), valueOf(d, "URL")));
}

export const importTag = (now: Date = new Date()): string => {
  const two = (n: number) => String(n).padStart(2, "0");
  return `imported-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
};

/** ひな形。見出しと、種類ごとの書き方の例。Excel で開けるよう BOM を付ける。 */
export function importTemplate(): string {
  const head = ["種類", "名前", "ユーザー名", "パスワード", "URL", "メモ", "ワンタイムパスワード", "タグ"];
  const cardHead = ["カード番号", "有効期限", "セキュリティコード", "名義"];
  const rows = [
    [...head, ...cardHead],
    [
      "Web ログイン",
      "（例）サンプルサイト",
      "user@example.com",
      "example-password",
      "https://example.com",
      "この行は消してください",
      "",
      "仕事,共有",
      "",
      "",
      "",
      "",
    ],
    [
      "クレジットカード",
      "（例）サンプルカード",
      "",
      "",
      "",
      "この行は消してください",
      "",
      "",
      "4111 1111 1111 1111",
      "08/29",
      "123",
      "TARO YAMADA",
    ],
  ];
  const quote = (c: string) => (/[",\r\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c);
  return `﻿${rows.map((r) => r.map(quote).join(",")).join("\r\n")}\r\n`;
}
