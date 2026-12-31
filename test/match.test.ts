import assert from "node:assert/strict";
import { test } from "node:test";
import { clearMatches, judge, type Wanted } from "../src/match.ts";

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
  check("The Glass Harbor by Mira Holloway M4B", "unsure", /narrator/, { wantNarrator: "Tom Reyes" });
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

test("most seeders wins, but only among clear matches in the right format", () => {
  const r = (title: string, seeders: number) => ({ title, seeders, site: "x", siteId: 1, size: 1, url: "", ...judge(title, want()) });
  const a = "The Glass Harbor by Mira Holloway";
  assert.equal(clearMatches([r(`${a} M4B`, 20), r(`${a} (Tom Reyes) M4B`, 90), r(`${a} MP3`, 900), r(`${a} Abridged M4B`, 5000)])[0]!.seeders, 90);
  assert.equal(clearMatches([r(`${a} M4B`, 0), r(`${a} MP3`, 900)]).length, 0);
});
