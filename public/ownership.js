/** Lower case, no accents or punctuation. "1.5" becomes "1p5" so it stays one word.
 * @param {string} text
 */
export function norm(text) {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’‘`]/g, "")
    .replace(/&/g, " and ")
    .replace(/(\d)\.(\d)/g, "$1p$2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export const ONLY_HEARD = /\bfull[- ]cast\b|\bdramati[sz]ed\b/i;

// Catalogue subtitles often just repeat the series and number.
function edition(book) {
  const text = norm(book.title + " " + (book.subtitle ?? ""));
  const abridged = /\babridged\b/.test(text);
  const acted = ONLY_HEARD.test(text) || /\bdramati[sz]ation\b/.test(text);
  const label = text.replace(/\b(?:un)?abridged(?: edition)?\b/g, "")
    .match(/\b(graphic novel|illustrated|adaptation|[a-z]+ edition)\b/)?.[0];
  return (abridged ? "abridged " : "") + (acted ? "acted" : label ?? "");
}

const withoutThe = title => title.replace(/^the /, "");

// Only remove a prefix from the longer title. The whole shorter title must remain.
/**
 * @typedef {Pick<import("../src/types.ts").Book, "title" | "authors"> & Partial<import("../src/types.ts").Book>} SeriesBook
 * @param {SeriesBook} a
 * @param {SeriesBook} b
 */
export function sameSeriesBook(a, b) {
  if (!a.seriesId || a.seriesId !== b.seriesId || !a.seriesNo || a.seriesNo !== b.seriesNo) return false;
  const author = norm(a.authors[0] ?? "");
  if (!author || author !== norm(b.authors[0] ?? "")) return false;
  if (edition(a) !== edition(b)) return false;
  const left = withoutThe(norm(a.title)), right = withoutThe(norm(b.title));
  const [short, long] = left.length < right.length ? [left, right] : [right, left];
  if (!short) return false;
  if (short === long) return true;
  if (!long.endsWith(" " + short)) return false;
  const prefix = long.slice(0, -short.length - 1).replace(/ the$/, "");
  return [a.series, b.series].some(name => {
    const series = withoutThe(norm(name ?? ""));
    return series === prefix || (prefix.includes(" ") && series.startsWith(prefix + " "));
  });
}

// Older libraries may already have the longer title on Wanted and the shorter one on disk.
/**
 * @template {SeriesBook & {status: string}} T
 * @param {SeriesBook} book
 * @param {T | null} exact
 * @param {T[]} candidates
 */
export function preferOwned(book, exact, candidates) {
  if (exact?.status === "have") return exact;
  let match = exact;
  for (const item of candidates ?? []) {
    if (!sameSeriesBook(item, book)) continue;
    if (item.status === "have") return item;
    match ??= item;
  }
  return match;
}

/**
 * The same for books whose names were changed by hand, by what they were called before.
 * @template {{status: string}} T
 * @param {T | null | undefined} match
 * @param {T[]} renamed
 */
export function orRenamed(match, renamed) {
  if (match?.status === "have" || !renamed.length) return match;
  return renamed.find(item => item.status === "have") ?? match ?? renamed[0];
}

/** Build once per library snapshot. The server supplies the exact book keys. */
export function ownership(items) {
  const exact = new Map(), series = new Map(), renamed = items.filter(item => item.was);
  const slot = (kind, b) => JSON.stringify([kind, b.seriesId, b.seriesNo]);
  for (const item of items) {
    const id = item.kind + item.key;
    if (!exact.has(id) || item.status === "have") exact.set(id, item);
    if (!item.seriesId || !item.seriesNo) continue;
    const key = slot(item.kind, item);
    if (!series.has(key)) series.set(key, []);
    series.get(key).push(item);
  }
  return (kind, book) => orRenamed(preferOwned(book, exact.get(kind + book.key), series.get(slot(kind, book))),
    renamed.filter(item => item.kind === kind && (item.was.key === book.key || sameSeriesBook(item.was, book))));
}
