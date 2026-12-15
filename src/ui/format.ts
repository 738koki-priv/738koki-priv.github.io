const time = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit" });
const date = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long", day: "numeric" });

export const formatDate = (ms: number): string => (ms ? date.format(ms) : "不明");
export const formatDateTime = (ms: number): string => (ms ? `${date.format(ms)} ${time.format(ms)}` : "不明");
export function formatRecent(ms: number): string {
  return new Date(ms).toDateString() === new Date().toDateString() ? time.format(ms) : formatDate(ms);
}

const cardDigits = (s: string): string => s.replace(/[\s-]/g, "");
/** カード番号は4桁区切りで見せ、コピーするときは区切りを除く。 */
export const showCardNumber = (s: string): string => cardDigits(s).replace(/(.{4})(?=.)/g, "$1 ");
export const copyValue = (kind: string | undefined, s: string): string =>
  kind === "cardNumber" ? cardDigits(s) : s;

/** http(s) だけを開けるようにする。javascript: などは開かない。 */
export function safeUrl(s: string): string | null {
  const value = s.trim();
  if (!value) return null;
  try {
    const url = new URL(
      /^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[^/]+:\d+(\/|$)/.test(value) ? value : `https://${value}`,
    );
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}
