/** CSV・TSV の読み取り。 */
import { VaultError } from "../errors";

/** UTF-8 として読み、不正なら Shift_JIS で読み直す。 */
export function decodeText(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes); // BOM は取り除かれる
  } catch {
    return new TextDecoder("shift_jis").decode(bytes);
  }
}

/** 引用符・引用符の中の改行・"" による引用符を扱う。区切りは1行目から判定する。 */
export function parseTable(source: string): string[][] {
  const text = source.replace(/^﻿/, "");
  const head = text.slice(0, text.search(/\r|\n|$/));
  const separator = head.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  const endCell = () => {
    row.push(cell);
    cell = "";
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    if (row.some((c) => c.trim() !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === "" && !wasQuoted) quoted = wasQuoted = true;
    else if (c === separator) endCell();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else cell += c;
  }
  // 引用符が閉じないまま終わったら、途中から1つのセルに飲み込まれている
  if (quoted) throw new VaultError("bad-table");
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}
