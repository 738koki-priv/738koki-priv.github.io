/** 全角半角・大文字小文字の違いを吸収する。 */
export function normalize(s: string): string {
  return s.normalize("NFKC").toLowerCase();
}

/** 空白区切りの語をすべて含むものだけを残す。haystack は normalize 済みであること。 */
export function matches(haystack: string, query: string): boolean {
  return normalize(query)
    .split(/\s+/)
    .every((term) => haystack.includes(term));
}
