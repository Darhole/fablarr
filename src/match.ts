// Decides whether a release is the book we want, then picks the best one.
// Rank by verdict, format, preferred words, protocol and ideal size, then indexer priority and seeders.
// Usenet has no seeders, so there the indexer's download count, age and size break the ties.
// Anything the title doesn't clearly settle is "unsure" and left to a person.
import type { Choosing, Item, Judgement, Kind, Quality, Release } from "./types.ts";

export const FORMATS: Record<Kind, string[]> = {
  audiobook: ["m4b", "mp3", "m4a", "flac", "opus", "ogg", "aac"],
  ebook: ["epub", "azw3", "mobi", "azw", "pdf", "fb2", "cbz", "cbr"],
};

export const UNKNOWN = "unknown";
export const DEFAULT_QUALITY: Record<Kind, Quality> = {
  audiobook: { formats: ["m4b"], smallest: 0, ideal: 0, largest: 0 },
  ebook: { formats: ["epub"], smallest: 0, ideal: 0, largest: 0 },
};
const qualityOf = (kind: Kind, settings: Choosing) => (settings.quality ?? DEFAULT_QUALITY)[kind];
/** Every format, best first: the chosen ones, then the rest in the usual order. */
export function formatOrder(kind: Kind, settings: Choosing): string[] {
  const chosen = qualityOf(kind, settings).formats.filter((f) => f !== UNKNOWN);
  return [...chosen, ...FORMATS[kind].filter((f) => !chosen.includes(f))];
}
/** MB per hour for audiobooks and MB for ebooks, or null if it can't be known. */
function sizeOf(size: number, want: Pick<Item, "kind"> & { runtimeMin?: number | null }): number | null {
  if (!(size > 0)) return null;
  if (want.kind === "ebook") return size / 1e6;
  return want.runtimeMin ? size / 1e6 / (want.runtimeMin / 60) : null;
}

/** Formats a release may name beside a better one. By themselves they count as "Format not stated". */
const OTHER_FORMATS = "lit lrf prc pdb rtf txt doc docx djvu htmlz aax aaxc wma wav alac";
const UNUSABLE = new Set(OTHER_FORMATS.split(" "));
const NOISE = new Set(
  ("a an the and by of read narrated narrator written author audiobook audiobooks audio book books novel ebook ebooks " +
    "unabridged eng english en series vol volume bk no number chapterized chaptered chapters kbps khz vbr cbr " + OTHER_FORMATS + " " +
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
/** At the end of a title these say something about the book, so they're never who posted it. */
const NOT_A_POSTER = new RegExp("^([a-z]{2}|[a-z]\\d+|(parts?|pt|cds?|dvd|dis[ck]s?|tape|side|books?|bk|vols?|volumes?|no|nr|chapters?|ch|episodes?|ep|series|v|samples?|previews?|excerpts?)_?" +
  "(\\d.*|one|two|three|four|five|six|seven|eight|nine|ten|[ivx]+|[a-d])?|extract|summary|abridged|" +
  "romanian|bulgarian|ukrainian|catalan|croatian|serbian|slovak|slovenian|lithuanian|latvian|estonian|icelandic|persian|farsi|hebrew|vietnamese|thai|indonesian|malay|tamil|telugu|bengali|urdu|afrikaans|latin|welsh|irish|brazilian|multi)$", "i");
/** Words that say a release without a format is the other kind of book. */
const OTHER_KIND = {
  audiobook: / (e ?books?) /,
  ebook: / (audio|audiobooks?|unabridged|narrated|narrator|read by|vbr|chapterized|chaptered|\d*(p\d+)? ?(kbps|kbs|khz|hrs?|hours|mins?|minutes)|\d+(p\d+)? ?(kb|k|hz|h|m)) /,
};
export const BOX_SET_REASON = "Looks like a box set";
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
/** Writes "Un-Abridged" and "Audio Book" the usual way. */
const usual = (text: string) => text.replace(/un-?\s?abridged/gi, "unabridged").replace(/audio[ -]books?/gi, "audiobook");
const words = (text: string) => norm(text).split(" ").filter(Boolean);
/** The words, both as "carls" and as "carl s", since releases write apostrophes either way. */
const spellings = (text: string) => [words(text), words(text.replace(/['’‘`]/g, " "))];
export const withoutZeros = (number: string) => number.replace(/^0+(?=\d)/, "");

/** Whether a title's words include a word or phrase. */
const has = (tokens: string[], phrase: string) => norm(phrase) !== "" && ` ${tokens.join(" ")} `.includes(` ${norm(usual(phrase))} `);

/** Removes every occurrence of a phrase, or puts one word in its place. Returns whether it was there. */
function cut(tokens: string[], phrase: string[], marker?: string): boolean {
  if (!phrase.length) return false;
  let found = false;
  for (let i = 0; i + phrase.length <= tokens.length; ) {
    if (phrase.every((w, j) => tokens[i + j] === w)) {
      tokens.splice(i, phrase.length, ...(marker ? [marker] : []));
      if (marker) i++;
      found = true;
    } else i++;
  }
  return found;
}

/** Splits "Title: Rest", and says whether the rest is more than a label such as "A Novel". */
export function splitTitle(title: string): { main: string; rest: string; matters: boolean } {
  const [, main, rest] = /^(.+?)(?:: ?| - )(.+)$/.exec(title) ?? [null, title, ""];
  const label = /^(an?|the) (\w+ ){0,2}(novel|novella|memoir|thriller|romance|biography|autobiography)$|^(an? )?(litrpg|gamelit)( \w+)? adventure$/;
  return { main: main!, rest: rest!, matters: rest !== "" && !label.test(norm(rest!)) };
}

/** Splits "Title (Full-Cast Edition)". Releases seldom name the edition, so it can't be part of the title. */
export function splitEdition(title: string): { title: string; edition: string } {
  const [, main, edition] = /^(.+?)\s*[([]([^()[\]]*\b(?:editions?|full[- ]cast|dramati[sz]ed|unabridged)\b[^()[\]]*)[)\]]\s*$/i.exec(title) ?? [];
  return main ? { title: main, edition: norm(edition!) === "unabridged" ? "" : edition! } : { title, edition: "" };
}

/** Well-known books with another name in another country. */
const OTHER_NAMES = [["Sorcerer's Stone", "Philosopher's Stone"], ["The Golden Compass", "Northern Lights"]];
export function namesOf(title: string): string[] {
  const plain = title.replace(/[’‘`]/g, "'");
  for (const pair of OTHER_NAMES) for (const [a, b] of [pair, [...pair].reverse()])
    if (plain.toLowerCase().endsWith(a!.toLowerCase())) return [title, plain.slice(0, -a!.length) + b];
  return [title];
}

const withoutArticle = (t: string[]) => (t.length > 1 && /^(the|a|an)$/.test(t[0]!) ? t.slice(1) : t);

function surname(name: string): string {
  const parts = words(name).filter((w) => !/^(jr|sr|ii|iii|iv|phd|md)$/.test(w));
  return parts.at(-1) ?? "";
}

/** Looks for the narrator: first in "read by ...", then anywhere once the authors' names are set aside. */
function narratorNamed(all: string[], tokens: string[], narrator: string, authors: string[]): boolean {
  const wanted = spellings(narrator).filter((n) => n.length);
  const shared = authors.some((a) => surname(a) === surname(narrator));
  const isThem = (words: string[], at: number) =>
    wanted.some((n) => {
      const last = surname(n.join(" "));
      if (words[at] !== last) return false;
      const before = words.slice(Math.max(0, at - n.length + 1), at);
      const first = n[0]!;
      if (before.includes(first) || before.includes(first[0]!)) return true;
      // The surname alone will do, but not if it's also the author's, or follows someone else's first name.
      return !shared && (!words[at - 1] || NOISE.has(words[at - 1]!));
    });
  const credit = all.findIndex((w, i) => w === "by" && /^(read|narrated|performed)$/.test(all[i - 1] ?? ""));
  if (credit >= 0) {
    const named = all.slice(credit + 1, credit + 12);
    return named.some((_, i) => isThem(named, i));
  }
  const rest = [...tokens];
  for (const a of authors) for (const name of spellings(a)) {
    // In full, first and last, and with an initial: "J. West" by itself is the author.
    const last = name.at(-1)!;
    for (const form of [name, [name[0]!, last], [name[0]![0]!, last]]) cut(rest, form);
  }
  return rest.some((_, i) => isThem(rest, i));
}

export type Wanted = Pick<
  Item,
  "kind" | "title" | "subtitle" | "authors" | "narrators" | "series" | "seriesNo" | "wantNarrator"
> & { year?: number | null; runtimeMin?: number | null };

interface Options extends Choosing {
  /** Leaves out what someone prefers, for finding which book something is. */
  anyFormat?: boolean;
  /** Left out for something already downloaded. */
  size?: number;
  protocol?: Release["protocol"];
  /** When the release was uploaded. */
  published?: number | null;
}
export function judge(releaseTitle: string, want: Wanted, opts: Options = {}): Judgement {
  const { title, edition } = splitEdition(want.title);
  const series = want.series && splitEdition(want.series).title;
  const under = namesOf(title).map((name) => judgeAs(releaseTitle, { ...want, title: name, series }, edition, opts));
  return under.find((j) => j.reasons[0] !== "Different title") ?? under[0]!;
}

function judgeAs(releaseTitle: string, want: Wanted, edition: string, opts: Options): Judgement {
  const all = words(usual(releaseTitle));
  const format = formatOrder(want.kind, opts).find((f) => all.includes(f)) ?? null; // the best one it names
  const no = (reason: string): Judgement => ({ verdict: "no", format, reasons: [reason] });

  const rest = [...all];
  const { main: mainTitle, rest: afterColon, matters } = splitTitle(want.title);
  // Leaves a marker for the series name, so a number right after it is known to be the book's number.
  const marker = want.series && norm(mainTitle) === norm(want.series) ? "series" : undefined;
  // Every spelling is cut, not just the first one found, as a release may use both.
  const cutAll = (phrases: string[][]) => phrases.map((p) => cut(rest, p, marker)).includes(true);
  const whole = cutAll(spellings(want.title));
  const main = cutAll([...spellings(mainTitle), ...spellings(mainTitle).map(withoutArticle)]);
  if (!whole && !main) return no("Different title");
  const remove = (part: string, inItsPlace?: string) =>
    spellings(part).map((p) => cut(rest, p, inItsPlace) || cut(rest, withoutArticle(p), inItsPlace)).includes(true);
  const fullTitle = remove(afterColon) || whole || !matters;
  // "Tides, Book 3" has to stay when the series number is known, so the 3 is checked against it.
  const subtitle = want.subtitle ?? "";
  const checkSubtitle = want.seriesNo && /\d/.test(subtitle);
  if (!checkSubtitle) remove(subtitle);
  remove(want.series ?? "", "series");

  // "Full-Cast Edition" may be written as "Full Cast", or as "Dramatized".
  const acted = /full.?cast|dramati[sz]/i;
  const editionNamed = !edition || (acted.test(edition) ? acted.test(releaseTitle) : remove(edition));
  if (edition) {
    remove(edition);
    for (const w of ["full cast editions", "full cast edition", "full cast", "dramatized", "dramatised", "dramatization", "adaptation"]) if (acted.test(edition)) remove(w);
  }

  const authorNamed = want.authors.some((a) => spellings(a).some((name) => rest.includes(surname(name.join(" ")))));
  const names = new Set([...want.authors, ...want.narrators, want.wantNarrator ?? ""].flatMap((n) => spellings(n).flat()).flatMap((n) => [n, n[0]!])); // and their initials
  const other = rest.filter((w) => !names.has(w));

  if (other.includes("abridged")) return no("Abridged");
  if (other.some((w) => OTHER_LANGUAGE.has(w)) && !other.some((w) => /^(english|eng|en)$/.test(w)))
    return no("Not in English");
  const otherKind = FORMATS[want.kind === "ebook" ? "audiobook" : "ebook"];
  if (!format && all.some((w) => otherKind.includes(w)))
    return no(want.kind === "ebook" ? "An audiobook, not an ebook" : "An ebook, not an audiobook");

  if (edition && want.year && opts.published && new Date(opts.published).getUTCFullYear() < want.year)
    return no("Uploaded before this edition came out");

  const reasons: string[] = [];
  const range = /\b(books?|vols?|volumes?)\s*#?\d+\s*(-|–|to|&|,)\s*#?\d+/i.test(releaseTitle);
  if (range || other.some((w) => BOX_SET.has(w)) || / box set /.test(` ${other.join(" ")} `))
    reasons.push(BOX_SET_REASON);
  if (/\b\d+ ?of ?\d+\b/i.test(releaseTitle)) reasons.push("Looks like only part of the book");

  if (!editionNamed) reasons.push(`Doesn't say it's the ${edition}`);
  if (!fullTitle) reasons.push(`"${afterColon}" isn't named`);

  const seriesNo = want.seriesNo ? withoutZeros(norm(want.seriesNo)) : null;
  // "Mira.West.Low.Tide.2019.EPUB-GROUP" ends with who posted it. Torrents seldom use this form, so there it stays a doubt.
  // So does an ordinary word, as in "EPUB-Returns".
  const [, before = "", group = ""] = (opts.protocol === "usenet" && /^\S*?([a-z0-9]+)-([a-z]\w*)$/i.exec(releaseTitle.trim())) || [];
  const posted = !group.split("_").some((part) => NOT_A_POSTER.test(part)) && !/^[A-Z]?[a-z]+$/.test(group) && (/^(e?book|audiobook|retail|web|(19|20)\d\d)$/i.test(before) || NUMBER_WITH_UNIT.test(norm(before)) || FORMATS[want.kind].includes(norm(before)));
  const poster = posted ? words(group) : [];
  if (poster.length && other.slice(-poster.length).join() === poster.join()) other.splice(-poster.length);
  const ignore = new Set([...(opts.ignoreWords ?? []), posted ? "web" : "", checkSubtitle ? subtitle.replace(/\d+/g, " ") : ""].flatMap(words));
  // Whole phrases only, leaving a word that means nothing so a number keeps its neighbors.
  // Numbers and their labels stay, as they may be the book's.
  for (const w of opts.preferWords ?? []) if (!/\d|\b(books?|bk|vol|volumes?|no|number|part|series)\b/i.test(w)) cut(other, words(usual(w)), "audiobook");
  const extra: string[] = [];
  for (let i = 0; i < other.length; i++) {
    const w = other[i]!;
    if (NUMBER_WITH_UNIT.test(w)) continue;
    if (/^\d+(p\d+)?$/.test(w)) {
      const before = other[i - 1] ?? "";
      const number = withoutZeros(w);
      const readable = number.replace("p", ".");
      const labelled = /^(book|bk|vol|volume|no|number)$/.test(before) || new RegExp(`#\\s*0*${readable.replace(".", "\\.")}\\b`).test(releaseTitle);
      if (UNIT.test(other[i + 1] ?? "")) {
        i++;
        continue;
      }
      if (before !== "part") {
        const year = !labelled && /^(19|20)\d\d$/.test(w);
        const bitrate = !labelled && BITRATES.has(w);
        // "Tidewater 32" could be a bitrate or a book number, so it's left to a person.
        if (number === seriesNo || year || (bitrate && before !== "series")) continue;
        if (seriesNo && !bitrate && !reasons.length) return no(`Number ${readable} in the series, not ${want.seriesNo}`);
      }
      extra.push(w);
    } else if (!NOISE.has(w) && !BOX_SET.has(w) && !ignore.has(w)) extra.push(w);
  }
  if (extra.length) reasons.push(`Extra words: ${extra.slice(0, 6).join(" ").replace(/(\d)p(\d)/g, "$1.$2")}`);
  if (!authorNamed) reasons.push("Author not named");
  if (want.wantNarrator && !narratorNamed(all, rest, want.wantNarrator, want.authors)) reasons.push("Your narrator isn't named");
  const { formats, smallest, largest } = qualityOf(want.kind, opts);
  if (!opts.anyFormat) {
    // One that only names a format Fablarr can't use, such as LIT, isn't unknown.
    if (!format) {
      if (!formats.includes(UNKNOWN) || all.some((w) => UNUSABLE.has(w)) || OTHER_KIND[want.kind].test(` ${rest.join(" ")} `)) reasons.push("Format not stated");
    } else if (!formats.includes(format)) reasons.push(`Only ${format.toUpperCase()}`);
  }
  if ((smallest || largest) && opts.size !== undefined) {
    const size = sizeOf(opts.size, want);
    if (size === null) reasons.push("Can't check its size against your limits");
    else if (size < smallest) reasons.push("Smaller than your limit");
    else if (largest && size > largest) reasons.push("Larger than your limit");
  }
  const avoided = (opts.avoidWords ?? []).filter((w) => has(rest, w));
  if (avoided.length) reasons.push(`Has words you avoid: ${avoided.join(", ")}`);
  return { verdict: reasons.length ? "unsure" : "match", format, reasons };
}

const ORDER = { match: 0, unsure: 1, no: 2 };

/** Sorts by the first number, then by the second where that's equal, and so on. Lower is better. */
function compare(a: number[], b: number[]): number {
  const at = a.findIndex((n, i) => n !== b[i]);
  return at < 0 ? 0 : a[at]! < b[at]! ? -1 : 1;
}
/** 1 to 9 is one step, 10 to 99 the next, so small differences don't decide. */
const steps = (n: number) => (n >= 1 ? Math.floor(Math.log10(n)) + 1 : 0);

type Sized = Pick<Item, "kind"> & { runtimeMin?: number | null };
export function rank<T extends Release & Judgement>(releases: T[], item: Sized, settings: Choosing = {}, now = Date.now()): T[] {
  const { formats, ideal } = qualityOf(item.kind, settings);
  const { preference = "torrent", preferWords = [] } = settings;
  const place = (r: T): number[] => {
    const news = r.protocol === "usenet";
    const format = formats.indexOf(r.format ?? UNKNOWN);
    const title = words(usual(r.title));
    const size = ideal ? sizeOf(r.size, item) : null;
    return [
      ORDER[r.verdict],
      format < 0 ? formats.length : format,
      -preferWords.filter((w) => has(title, w)).length,
      preference === "none" ? 0 : Number(news !== (preference === "usenet")),
      // Within a fifth or so of the ideal size is as good as exact.
      !ideal ? 0 : size === null ? Infinity : Math.round(Math.abs(Math.log2(size / ideal)) * 2),
      r.priority ?? 25,
      news ? -9.5 : -(r.seeders ?? 0.5), // unknown is better than none
      ...(news ? [-steps(r.grabs ?? 0), r.published ? steps((now - r.published) / 86_400_000) : Infinity, -r.size] : [0, 0, 0]),
    ];
  };
  return releases.map((r) => ({ r, at: place(r) })).sort((a, b) => compare(a.at, b.at)).map(({ r }) => r);
}

/** The releases that can be downloaded without asking, best first. */
export function clearMatches<T extends Release & Judgement>(releases: T[], item: Sized, settings: Choosing = {}): T[] {
  return rank(releases, item, settings).filter((r) => r.verdict === "match" && !r.password && (r.protocol === "usenet" || r.seeders !== null && r.seeders >= (r.minimum ?? 1)));
}
