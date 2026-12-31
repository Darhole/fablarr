import assert from "node:assert/strict";
import { test } from "node:test";
import { clearMatches, judge, namesOf, rank, type Wanted } from "../src/match.ts";
import { book } from "./setup.ts";

const want = (o: Partial<Wanted> = {}): Wanted => ({
  kind: "audiobook", title: "The Glass Harbor", subtitle: null, authors: ["Mira J. Holloway"], narrators: ["Tom Reyes"],
  series: "Tidewater", seriesNo: "2", wantNarrator: null, ...o,
});
const check = (title: string, verdict: string, reason?: RegExp, o: Partial<Wanted> = {}, opts = {}) => {
  const j = judge(title, want(o), opts);
  assert.equal(j.verdict, verdict, `${title}: ${j.reasons.join("; ")}`);
  if (reason) assert.match(j.reasons.join("; "), reason);
};

test("accepts the right book however it's written", () => {
  for (const t of [
    "The Glass Harbor by Mira J. Holloway [ENG / M4B]",
    "Mira J Holloway - Tidewater 02 - The Glass Harbor (Tom Reyes) [m4b 128 kbps]",
    "Glass Harbor, The Glass Harbor - Mira Holloway - Tidewater, Book 2 (Unabridged) M4B",
    "Holloway - The Glass Harbor 2019 64kbps 13h M4B",
    "The Glass Harbor (Un-abridged) read by Tom Reyes, written by Mira Holloway .m4b",
  ]) check(t, "match");
});

test("rejects other books, editions and languages", () => {
  check("The Glass Tower by Mira J. Holloway [M4B]", "no", /Different title/);
  check("The Glass Harbor by Mira J. Holloway [Abridged M4B]", "no", /Abridged/);
  check("The Glass Harbor by Mira J. Holloway [German / M4B]", "no", /English/);
  check("The Glass Harbor by Mira J. Holloway [EPUB]", "no", /ebook/);
  check("Tidewater 3 - The Glass Harbor - Mira Holloway M4B", "no", /Number 3/);
  // Book 1 shares its name with the series.
  check("Tidewater 02 - The Glass Harbor - Mira Holloway M4B", "no", /Number 2/, { title: "Tidewater", seriesNo: "1" });
});

test("asks a person when the title doesn't settle it", () => {
  check("Tidewater Books 1-4 The Glass Harbor Mira Holloway M4B", "unsure", /box set/);
  check("The Glass Harbor Trilogy by Mira Holloway M4B", "unsure", /box set/);
  check("The Glass Harbor Messiah by Mira Holloway M4B", "unsure", /messiah/);
  check("The Glass Harbor M4B", "unsure", /Author/);
  check("The Glass Harbor by Mira Holloway", "unsure", /Format/);
  check("The Glass Harbor by Mira Holloway [MP3]", "unsure", /Only MP3/);
  check("The Glass Harbor by Mira Holloway Part 1 M4B", "unsure", /Extra/);
  check("The Glass Harbor by Mira Holloway read by Someone Else M4B", "unsure", /someone else/);
});

test("reads apostrophes either way", () => {
  const o = { title: "Holloway's Last Tide", authors: ["Fin O'Dare"], series: "The Keeper's Log" };
  for (const t of ["Holloway's Last Tide", "Holloways Last Tide", "Holloway s Last Tide", "Holloway’s Last Tide"])
    for (const a of ["Fin O'Dare", "Fin O Dare", "Fin ODare"]) check(`${t} - Keeper's Log 2 - ${a} M4B`, "match", undefined, o);
});

test("handles numbers in titles, decimals and ignored words", () => {
  check("1977 by Ann Poe [EPUB]", "match", undefined, { kind: "ebook", title: "1977", authors: ["Ann Poe"], series: null, seriesNo: null });
  check("Tidewater 1.5 - Low Tide - Mira Holloway M4B", "match", undefined, { title: "Low Tide", seriesNo: "1.5" });
  check("The Glass Harbor by Mira Holloway M4B [Freeleech]", "match", undefined, {}, { ignoreWords: ["freeleech"] });
  check("Tidewater: A Novel by Mira Holloway EPUB MOBI PDF", "match", undefined, { kind: "ebook", title: "Tidewater: A Novel", series: null, seriesNo: null });
});

/** The same check for a plain book: "Low Tide" by Mira West, in no series. */
const checkLowTide = (title: string, verdict: string, o: Partial<Wanted> = {}) => check(title, verdict, undefined, { ...book("Low Tide"), ...o });

test("a different number in the series isn't a match", () => {
  const second = { series: "Tidewater", seriesNo: "2" };
  for (const t of ["Low Tide Book 32 Mira West M4B", "Low Tide #64 Mira West M4B", "Low Tide Vol 128 - Mira West M4B"]) checkLowTide(t, "no", second);
  checkLowTide("Tidewater 32 - Low Tide - Mira West M4B", "unsure", second); // a number or a bitrate
  checkLowTide("Tidewater 2 - Low Tide - Mira West 2019 [M4B 64 kbps]", "match", second);
  checkLowTide("Low Tide - Mira West [M4B 128]", "match", second);
  checkLowTide("Low Tide Mira West [Audio Book 2021] M4B", "match", second);
  checkLowTide("Low Tide (2 of 2) - Mira West [M4B]", "unsure", second); // only part of it
  // When the first book shares its name with the series.
  const tidewater = { title: "Tidewater", series: "Tidewater" };
  checkLowTide("Tidewater 32 - Mira West M4B", "unsure", { ...tidewater, seriesNo: "2" });
  checkLowTide("Tidewater 01 - Tidewater - Mira West M4B", "match", { ...tidewater, seriesNo: "1" });
  checkLowTide("Tidewater - Mira West [M4B 64kbps]", "match", { ...tidewater, seriesNo: "1" });
});

test("the second half of a title counts, unless it's only a label", () => {
  checkLowTide("Tidewater by Mira West M4B", "unsure", { title: "Tidewater: First Light" });
  checkLowTide("Tidewater - First Light by Mira West M4B", "match", { title: "Tidewater: First Light" });
  checkLowTide("Low Tide - Mira West - M4B", "unsure", { title: "Low Tide - Book 2" });
  checkLowTide("Low Tide - Mira West - M4B", "unsure", { title: "Low Tide - A Ghost Story" });
  checkLowTide("Low Tide - Mira West - M4B", "match", { title: "Low Tide: A LitRPG/Gamelit Adventure" });
  checkLowTide("Low Tide - Mira West - M4B", "match", { title: "Low Tide: A Harbor Novel" });
});

test("a chosen narrator has to be named", () => {
  check("The Glass Harbor by Mira Holloway M4B", "unsure", /narrator/, { wantNarrator: "Tom Reyes" });
  const jo = { wantNarrator: "Jo Reed" };
  checkLowTide("Low Tide Mira West read by Jo Reed M4B", "match", jo);
  checkLowTide("Low Tide - Mira West (Reed) M4B", "match", jo);
  checkLowTide("Low Tide - Mira West - Jo Reed M4B", "match", { ...jo, narrators: ["Jo Reed"] });
  checkLowTide("Low Tide Mira West read by Sam Reed M4B", "unsure", { ...jo, narrators: ["Sam Reed"] });
});

test("an author's name isn't taken for a narrator who shares it", () => {
  const alex = { wantNarrator: "Alex West" };
  checkLowTide("Low Tide Mira West M4B", "unsure", alex);
  checkLowTide("Low Tide Mira West read by Alex West M4B", "match", alex);
  const jo = { wantNarrator: "Jo West" };
  checkLowTide("Low Tide - West M4B", "unsure", jo);
  checkLowTide("Low Tide - Mira West read by West M4B", "unsure", jo);
  checkLowTide("Low Tide - Mira West (Jo West) M4B", "match", jo);
  checkLowTide("Low Tide - Mira West read by J. West M4B", "match", jo);
  checkLowTide("Low Tide - J. West [M4B]", "unsure", { authors: ["Jane West"], wantNarrator: "John West" });
  // The author reading their own book has to be credited for it.
  const own = { wantNarrator: "Mira West" };
  checkLowTide("Low Tide Mira West read by Mira West M4B", "match", own);
  checkLowTide("Low Tide Mira West M4B", "unsure", own);
  const king = { title: "On Writing", authors: ["Stephen King"], wantNarrator: "Stephen King" };
  checkLowTide("On Writing - S. King [M4B]", "unsure", king);
  checkLowTide("On Writing - S. King read by S. King [M4B]", "match", king);
});

test("most seeders wins, but only among clear matches in the right format", () => {
  const r = (title: string, seeders: number) => ({ title, seeders, site: "x", siteId: 1, size: 1, url: "", ...judge(title, want()) });
  const a = "The Glass Harbor by Mira Holloway";
  assert.equal(clearMatches([r(`${a} M4B`, 20), r(`${a} (Tom Reyes) M4B`, 90), r(`${a} MP3`, 900), r(`${a} Abridged M4B`, 5000)], want())[0]!.seeders, 90);
  assert.equal(clearMatches([r(`${a} M4B`, 0), r(`${a} MP3`, 900)], want()).length, 0);
});

test("a release with several formats is judged by its best one", () => {
  const ebook = { kind: "ebook" as const, title: "The Glass Harbor", authors: ["Mira J. Holloway"] };
  check("The Glass Harbor by Mira J. Holloway [ENG / AZW3 EPUB LIT MOBI PDF]", "match", undefined, ebook);
  check("The Glass Harbor by Mira J. Holloway [ENG / LIT]", "unsure", /Format not stated/, ebook);
  const r = (title: string, seeders: number) => ({ title, seeders, site: "x", siteId: 1, size: 1, url: "", ...judge(title, want(ebook)) });
  const list = [r("The Glass Harbor by Mira J. Holloway [PDF]", 2000), r("The Glass Harbor by Mira J. Holloway Oddword [EPUB]", 916),
    r("The Glass Harbor by Mira J. Holloway [EPUB LIT PDF]", 22)];
  assert.deepEqual(rank(list, want(ebook)).map((x) => x.seeders), [22, 916, 2000]); // clear match, then the preferred format
  assert.deepEqual(clearMatches(list, want(ebook)).map((x) => x.seeders), [22]);
});

test("an edition is found under the plain title, and older uploads can't be it", () => {
  const cast = { title: "The Glass Harbor (Full-Cast Edition)", series: "Tidewater (Full-Cast Editions)", year: 2025 };
  const at = (date: string) => ({ published: Date.parse(date) });
  check("The Glass Harbor by Mira J. Holloway [ENG / M4B]", "unsure", /^Doesn't say it's the Full-Cast Edition$/, cast, at("2025-11-04"));
  check("The Glass Harbor by Mira J. Holloway [ENG / M4B]", "no", /before this edition/, cast, at("2015-11-20"));
  check("The Glass Harbor Full Cast by Mira J. Holloway [M4B]", "no", /before this edition/, cast, at("2015-11-20"));
  check("The Glass Harbor (Full-Cast Edition) by Mira J. Holloway [M4B]", "match", undefined, cast, at("2025-11-04"));
  check("Tidewater 2 - The Glass Harbor - Mira J. Holloway - Full Cast M4B", "match", undefined, cast);
  check("The Glass Harbor by Mira J. Holloway Full Cast M4B", "unsure", /Extra words: full cast/); // not the edition asked for
  check("The Glass Harbor by Mira J. Holloway M4B", "match", undefined, { title: "The Glass Harbor (Unabridged)" });
  check("The Drowned Bell by Mira J. Holloway M4B", "no", /Different title/, cast);
});

test("a book with two names is found under both", () => {
  const stone = { title: "Harry Potter and the Sorcerer’s Stone (Full-Cast Edition)", authors: ["J.K. Rowling"], narrators: [], series: "Harry Potter (Full-Cast Editions)", seriesNo: "1", year: 2025 };
  for (const name of ["Sorcerer's", "Philosopher's"])
    check(`Harry Potter and the ${name} Stone by J K Rowling [ENG / M4B]`, "unsure", /^Doesn't say it's the Full-Cast Edition$/, stone);
  check("Harry Potter and the Chamber of Secrets by J K Rowling [ENG / M4B]", "no", undefined, stone);
  assert.deepEqual(namesOf("Low Tide"), ["Low Tide"]);
});
