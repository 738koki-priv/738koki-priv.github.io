import { toOtpauth } from "../totp/totp";
import { knownField, typeDef, type ItemType } from "./schema";
import type { ItemDraft } from "./vault";

export function emptyDraft(type: ItemType): ItemDraft {
  return { type, title: "", tags: [], favorite: false, values: {}, extras: [] };
}

/** タイプを変える。新しいタイプにない項目は「その他の項目」へ移し、値を失わない。 */
export function convertDraft(draft: ItemDraft, type: ItemType): ItemDraft {
  const own = new Set(typeDef(type).fields.map((f) => f.key));
  const values: Record<string, string> = {};
  const extras = draft.extras.filter((e) => {
    if (!own.has(e.key)) return true;
    values[e.key] = e.value;
    return false;
  });
  for (const f of typeDef(draft.type).fields) {
    const value = draft.values[f.key] ?? "";
    if (own.has(f.key)) values[f.key] = value;
    else if (value) extras.push({ key: f.key, value, protected: !!knownField(f.key)?.protected });
  }
  return { ...draft, type, values, extras };
}

/** 保存する形にそろえる。ワンタイムパスワードの秘密鍵は otpauth:// URI にする。 */
export function finishDraft(draft: ItemDraft): ItemDraft {
  const otp = draft.values["otp"]?.trim();
  if (!otp) return draft;
  const uri = toOtpauth(otp, draft.title, draft.values["UserName"] ?? "");
  return uri ? { ...draft, values: { ...draft.values, otp: uri } } : draft;
}

/** 保存前の検査。問題がなければ null、あれば画面に出す文言を返す。 */
export function validateDraft(draft: ItemDraft): { field: string; message: string } | null {
  const def = typeDef(draft.type);
  if (!draft.title.trim()) return { field: "Title", message: `${def.titleLabel}を入力してください` };
  const otp = draft.values["otp"]?.trim();
  // 読めない otpauth:// は、ほかのアプリが書いた設定かもしれないので、そのまま残す
  if (otp && def.id === "login" && !/^otpauth:/i.test(otp) && !toOtpauth(otp, "", "")) {
    return {
      field: "otp",
      message: "otpauth:// で始まる URI か、英字と 2〜7 の数字でできた秘密鍵を入れてください",
    };
  }
  const used = new Set<string>(["Title", "ItemType", ...def.fields.map((f) => f.key)]);
  for (const [i, e] of draft.extras.entries()) {
    const key = e.key.trim();
    if (!key) return { field: `extra-${i}`, message: "項目の名前を入力してください" };
    if (used.has(key)) return { field: `extra-${i}`, message: `「${key}」はすでに使われています` };
    used.add(key);
  }
  return null;
}
