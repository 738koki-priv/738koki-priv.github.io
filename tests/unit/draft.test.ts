import { expect, it } from "vitest";
import { convertDraft, validateDraft } from "../../src/core/vault/draft";
import { draft } from "../helpers";

it("タイプを変えて戻すと、元の値に戻る", () => {
  const d = draft({ type: "card", values: { CardNumber: "4111", URL: "https://x", Expiry: "" } });
  const note = convertDraft(d, "note");
  expect(note.extras).toEqual([
    { key: "CardNumber", value: "4111", protected: true },
    { key: "URL", value: "https://x", protected: false },
  ]);
  expect(convertDraft(note, "card")).toMatchObject({
    values: { CardNumber: "4111", URL: "https://x" },
    extras: [],
  });
});

it("保存前の検査", () => {
  expect(validateDraft(draft())).toBeNull();
  expect(validateDraft(draft({ title: " " }))?.field).toBe("Title");
  expect(validateDraft(draft({ values: { otp: "JBSWY3DP" } }))?.field).toBe("otp");
  const extra = (key: string) => ({ key, value: "", protected: false });
  expect(validateDraft(draft({ extras: [extra("a"), extra("a ")] }))?.field).toBe("extra-1");
  expect(validateDraft(draft({ extras: [extra("UserName")] }))?.field).toBe("extra-0");
});
