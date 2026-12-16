/**
 * タイプ別の項目定義。編集フォーム・詳細表示・（M4 の）インポートはすべてここから作る。
 * タイプや項目を足すときは、この表だけを変える。
 */
export type ItemType = "login" | "card" | "bank" | "server" | "apikey" | "wifi" | "identity" | "note";

export type FieldKind = "text" | "url" | "cardNumber" | "digits" | "expiry" | "date" | "otp";

export interface FieldDef {
  /** KDBX 上のフィールド名（固定キー） */
  key: string;
  /** 画面上の表示名 */
  label: string;
  protected?: boolean;
  multiline?: boolean;
  kind?: FieldKind;
  placeholder?: string;
  /** 入力候補。候補以外も入力できる */
  suggestions?: readonly string[];
}

export interface ItemTypeDef {
  id: ItemType;
  label: string;
  titleLabel: string;
  fields: readonly FieldDef[];
}

export const TITLE = "Title";
export const ITEM_TYPE = "ItemType";
export const FAVORITE_TAG = "Favorite";
export const STANDARD_FIELDS = ["Title", "UserName", "Password", "URL", "Notes"] as const;

const userName = (label: string): FieldDef => ({ key: "UserName", label });
const password = (label: string): FieldDef => ({ key: "Password", label, protected: true });
const url = (label: string): FieldDef => ({ key: "URL", label, kind: "url", placeholder: "https://" });
const notes: FieldDef = { key: "Notes", label: "メモ", multiline: true };

export const ITEM_TYPES: readonly ItemTypeDef[] = [
  {
    id: "login",
    label: "Web ログイン",
    titleLabel: "サービス名",
    fields: [
      userName("ユーザー名・メール"),
      password("パスワード"),
      url("URL"),
      {
        key: "otp",
        label: "ワンタイムパスワード",
        protected: true,
        kind: "otp",
        placeholder: "otpauth://… または秘密鍵",
      },
      notes,
    ],
  },
  {
    id: "card",
    label: "クレジットカード",
    titleLabel: "カード名",
    fields: [
      { key: "CardNumber", label: "カード番号", protected: true, kind: "cardNumber" },
      { key: "Expiry", label: "有効期限", kind: "expiry", placeholder: "MM/YY" },
      { key: "SecurityCode", label: "セキュリティコード", protected: true, kind: "digits" },
      { key: "CardholderName", label: "名義" },
      {
        key: "Brand",
        label: "ブランド",
        suggestions: ["Visa", "Mastercard", "JCB", "American Express", "Diners Club"],
      },
      { key: "CardPIN", label: "暗証番号", protected: true, kind: "digits" },
      url("会員サイト"),
      notes,
    ],
  },
  {
    id: "bank",
    label: "銀行口座",
    titleLabel: "口座の呼び名",
    fields: [
      { key: "BankName", label: "銀行名" },
      { key: "BranchName", label: "支店名" },
      { key: "AccountType", label: "口座種別", suggestions: ["普通", "当座", "貯蓄"] },
      { key: "AccountNumber", label: "口座番号", protected: true, kind: "digits" },
      { key: "AccountHolder", label: "口座名義" },
      { key: "BankPIN", label: "暗証番号", protected: true, kind: "digits" },
      userName("ネットバンキング ID"),
      password("ネットバンキングのパスワード"),
      url("URL"),
      notes,
    ],
  },
  {
    id: "server",
    label: "サーバー・SSH",
    titleLabel: "サーバー名",
    fields: [
      { key: "Host", label: "ホスト" },
      { key: "Port", label: "ポート", kind: "digits", placeholder: "22" },
      userName("ユーザー名"),
      password("パスワード"),
      { key: "PrivateKey", label: "秘密鍵", protected: true, multiline: true },
      { key: "KeyPassphrase", label: "秘密鍵のパスフレーズ", protected: true },
      notes,
    ],
  },
  {
    id: "apikey",
    label: "API キー・ライセンス",
    titleLabel: "サービス名",
    fields: [
      password("キー"),
      { key: "ExpiresOn", label: "有効期限", kind: "date", placeholder: "YYYY-MM-DD" },
      url("URL"),
      notes,
    ],
  },
  {
    id: "wifi",
    label: "Wi-Fi",
    titleLabel: "呼び名",
    fields: [
      { key: "SSID", label: "SSID" },
      password("パスワード"),
      { key: "Security", label: "セキュリティ方式", suggestions: ["WPA3", "WPA2", "WPA2/WPA3", "なし"] },
      notes,
    ],
  },
  {
    id: "identity",
    label: "身分証",
    titleLabel: "呼び名",
    fields: [
      {
        key: "IDType",
        label: "種類",
        suggestions: ["運転免許証", "パスポート", "健康保険証", "職員証", "会員証"],
      },
      { key: "IDNumber", label: "番号", protected: true },
      { key: "ExpiresOn", label: "有効期限", kind: "date", placeholder: "YYYY-MM-DD" },
      notes,
    ],
  },
  {
    id: "note",
    label: "セキュアメモ",
    titleLabel: "タイトル",
    fields: [{ key: "SecureText", label: "本文（伏せ字で表示）", protected: true, multiline: true }, notes],
  },
];

const byId = new Map<string, ItemTypeDef>(ITEM_TYPES.map((t) => [t.id, t]));
const login = ITEM_TYPES[0] as ItemTypeDef;

/** ItemType がない項目や知らない値の項目は login として扱う。 */
export function typeDef(id: string | undefined): ItemTypeDef {
  return (id !== undefined && byId.get(id)) || login;
}

/** どのタイプかを問わず、固定キーの定義を引く。タイプ変更で残った項目の表示名に使う。 */
const knownFields = new Map<string, FieldDef>();
for (const type of ITEM_TYPES) {
  for (const f of type.fields) if (!knownFields.has(f.key)) knownFields.set(f.key, f);
}
knownFields.set("UserName", userName("ユーザー名"));
knownFields.set("Password", password("パスワード"));

export function knownField(key: string): FieldDef | undefined {
  return knownFields.get(key);
}

/** 利用者が追加する任意項目の名前に使えないもの。 */
export function isReservedKey(key: string): boolean {
  return key === TITLE || key === ITEM_TYPE || knownFields.has(key);
}
