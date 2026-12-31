// Decides whether a release is the book we want, then picks the best one.
// Rule: right book first, then preferred format, then most seeders.
// Anything the title doesn't clearly settle is "unsure" and left to a person.
import type { Item, Judgement, Kind, Release } from "./types.ts";

export const FORMATS: Record<Kind, string[]> = {
  audiobook: ["m4b", "mp3", "m4a", "flac", "opus", "ogg", "aac"],
  ebook: ["epub", "azw3", "mobi", "azw", "pdf", "fb2", "cbz", "cbr"],
};

const NOISE = new Set(
  ("a an the and by of read narrated narrator written author audiobook audiobooks audio book books novel ebook ebooks " +
    "unabridged eng english en series vol volume bk no number chapterized chaptered chapters kbps khz vbr cbr " +
    [...FORMATS.audiobook, ...FORMATS.ebook].join(" ")).split(" "),
);
const BOX_SET = new Set(
  "boxset boxed omnibus collection trilogy duology quartet saga complete compilation bundle anthology".split(" "),
);
const OTHER_LANGUAGE = new Set(
  ("german ger deu deutsch french fre fra francais spanish spa espanol italian ita dutch dut nld polish pol russian rus " +
    "portuguese por swedish swe danish dan norwegian nor finnish fin hungarian hun czech cze ces japanese jpn chinese chi " +
    "zho korean kor greek gre ell hindi hin arabic ara turkish tur").split(" "),
);
const UNIT = /^(kbps|kbs|kb|khz|hz|h|hr|hrs|hours|min|mins|minutes|mb|gb|mib|gib)$/;
const NUMBER_WITH_UNIT = /^\d+(p\d+)?(kbps|kbs|kb|k|khz|hz|h|hr|hrs|min|mins|m|mb|gb|mib|gib)$/;
const BITRATES = new Set(["32", "48", "56", "62", "63", "64", "96", "125", "126", "127", "128", "192", "256", "320"]);

/** Lower case, no accents or punctuation. "1.5" becomes "1p5" so it stays one word. */
export function norm(text: string): string {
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
const words = (text: string) => norm(text).split(" ").filter(Boolean);
/** The words, both as "carls" and as "carl s", since releases write apostrophes either way. */
const spellings = (text: string) => [words(text), words(text.replace(/['’‘`]/g, " "))];
const number = (text: string) => text.replace(/^0+(?=\d)/, "");

/** Removes every occurrence of a phrase. Returns whether it was there. */
function cut(tokens: string[], phrase: string[]): boolean {
  if (!phrase.length) return false;
  let found = false;
  for (let i = 0; i + phrase.length <= tokens.length; ) {
    if (phrase.every((w, j) => tokens[i + j] === w)) {
      tokens.splice(i, phrase.length);
      found = true;
    } else i++;
  }
  return found;
}

const withoutArticle = (t: string[]) => (t.length > 1 && /^(the|a|an)$/.test(t[0]!) ? t.slice(1) : t);

export function surname(name: string): string {
  const parts = words(name).filter((w) => !/^(jr|sr|ii|iii|iv|phd|md)$/.test(w));
  return parts.at(-1) ?? "";
}

export type Wanted = Pick<
  Item,
  "kind" | "title" | "subtitle" | "authors" | "narrators" | "series" | "seriesNo" | "wantNarrator"
>;

export function judge(
  releaseTitle: string,
  want: Wanted,
  opts: { ignoreWords?: string[]; anyFormat?: boolean } = {},
): Judgement {
  const all = words(releaseTitle.replace(/un-?\s?abridged/gi, "unabridged"));
  const formats = FORMATS[want.kind].filter((f) => all.includes(f));
  const format = formats[0] ?? null;
  const no = (reason: string): Judgement => ({ verdict: "no", format, reasons: [reason] });

  const rest = [...all];
  const [mainTitle, ...afterColon] = want.title.split(":");
  const titles = [...spellings(want.title), ...spellings(mainTitle!), ...spellings(mainTitle!).map(withoutArticle)];
  if (!titles.map((t) => cut(rest, t)).includes(true)) return no("Different title");
  for (const part of [afterColon.join(" "), want.subtitle ?? "", want.series ?? ""])
    for (const phrase of spellings(part)) cut(rest, phrase) || cut(rest, withoutArticle(phrase));

  const authorNamed = want.authors.some((a) => spellings(a).some((name) => rest.includes(surname(name.join(" ")))));
  const names = new Set([...want.authors, ...want.narrators, want.wantNarrator ?? ""].flatMap((n) => spellings(n).flat()));
  const other = rest.filter((w) => !names.has(w));

  if (other.includes("abridged")) return no("Abridged");
  if (other.some((w) => OTHER_LANGUAGE.has(w)) && !other.some((w) => /^(english|eng|en)$/.test(w)))
    return no("Not in English");
  const otherKind = FORMATS[want.kind === "ebook" ? "audiobook" : "ebook"];
  if (!format && all.some((w) => otherKind.includes(w)))
    return no(want.kind === "ebook" ? "An audiobook, not an ebook" : "An ebook, not an audiobook");

  const reasons: string[] = [];
  const range = /\b(books?|vols?|volumes?)\s*#?\d+\s*(-|–|to|&|,)\s*#?\d+/i.test(releaseTitle);
  if (range || other.some((w) => BOX_SET.has(w)) || / box set /.test(` ${other.join(" ")} `))
    reasons.push("Looks like a box set");

  const seriesNo = want.seriesNo ? number(norm(want.seriesNo)) : null;
  const ignore = new Set((opts.ignoreWords ?? []).flatMap(words));
  const extra: string[] = [];
  for (let i = 0; i < other.length; i++) {
    const w = other[i]!;
    if (NUMBER_WITH_UNIT.test(w)) continue;
    if (/^\d+(p\d+)?$/.test(w)) {
      if (UNIT.test(other[i + 1] ?? "")) i++;
      else if (other[i - 1] === "part") extra.push(w);
      else if (number(w) === seriesNo || /^(19|20)\d\d$/.test(w) || BITRATES.has(w)) continue;
      else if (seriesNo && !reasons.length) return no(`Number ${number(w).replace("p", ".")} in the series, not ${want.seriesNo}`);
      else extra.push(w);
    } else if (!NOISE.has(w) && !BOX_SET.has(w) && !ignore.has(w)) extra.push(w);
  }
  if (extra.length) reasons.push(`Extra words: ${extra.slice(0, 6).join(" ").replace(/(\d)p(\d)/g, "$1.$2")}`);
  if (!authorNamed) reasons.push("Author not named");
  if (want.wantNarrator && !all.includes(surname(want.wantNarrator))) reasons.push("Your narrator isn't named");
  if (!opts.anyFormat) {
    if (!format) reasons.push("Format not stated");
    else if (!formats.includes(FORMATS[want.kind][0]!)) reasons.push(`Only ${format.toUpperCase()}`);
  }
  return { verdict: reasons.length ? "unsure" : "match", format, reasons };
}

const ORDER = { match: 0, unsure: 1, no: 2 };

export function rank<T extends Release & Judgement>(releases: T[]): T[] {
  return [...releases].sort((a, b) => ORDER[a.verdict] - ORDER[b.verdict] || b.seeders - a.seeders);
}

/** The release to download without asking, if there is one. */
export function best<T extends Release & Judgement>(releases: T[]): T | null {
  return rank(releases).find((r) => r.verdict === "match" && r.seeders > 0) ?? null;
}
