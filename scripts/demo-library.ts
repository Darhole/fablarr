// A made-up library for the demo: every book, author and narrator here is invented.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { App } from "../src/app.ts";
import { targetDir } from "../src/importer.ts";
import { judge, rank } from "../src/match.ts";
import type { Book, Kind } from "../src/types.ts";

type Series = [author: string, narrator: string, series: string | null, genres: string[], titles: string[]];
const SHELVES: Series[] = [
  ["Mira J. Holloway", "Tom Reyes", "Tidewater", ["Fantasy", "Sea stories"], ["Tidewater", "The Glass Harbor", "Low Tide", "A Map of Salt", "The Drowned Bell"]],
  ["Idris Vane", "Naomi Okafor", "The Lantern Office", ["Mystery", "Historical"], ["The Lantern Office", "Ink and Alibi", "The Clerk Who Wasn't", "Nine Quiet Rooms"]],
  ["Petra Lindqvist", "Sam Whitlock", "Orbit's Edge", ["Science fiction"], ["First Light Protocol", "The Cold Array", "Perihelion", "Slow Burn Home", "The Last Relay", "Afterglow"]],
  ["Caro Mendes", "Caro Mendes", null, ["Memoir", "Food"], ["Salt, Fat, Regret", "The Long Table"]],
  ["Hollis Grant", "Naomi Okafor", "Barrow Hill", ["Horror", "Mystery"], ["Barrow Hill", "What the Orchard Kept", "The Winter Tenant"]],
  ["Anselm Okoro", "Jude Farrow", null, ["History", "Non-fiction"], ["The Bridge Builders", "A Short History of Fog", "Paper Empires"]],
  ["Wren Castellan", "Ivy Thorne", "The Ember Crown", ["Fantasy", "Romance"], ["The Ember Crown", "A Court of Ash and Rain", "The Hollow Queen", "Oathlight"]],
  ["Dmitri Faulk", "Sam Whitlock", null, ["Thriller"], ["Dead Letter Drop", "The Ninth Passenger", "Cutout"]],
  ["Lena Abara", "Ivy Thorne", null, ["Self-help", "Non-fiction"], ["Small Doors", "The Unhurried Year"]],
  ["Bram Oakes", "Jude Farrow", "Pocket Dragons", ["Children's", "Fantasy"], ["Pocket Dragons", "Pocket Dragons at Sea", "Pocket Dragons and the Very Long Night of Storms, Biscuits and Bad Ideas"]],
];
const EBOOK_FORMATS = ["epub", "epub", "epub", "azw3", "pdf"];
const AUDIO_FORMATS = ["m4b", "m4b", "m4b", "mp3"];

function cover(title: string, n: number, tall: boolean): string {
  const h = tall ? 640 : 400;
  const hue = (n * 47) % 360;
  const safe = title.replace(/[&<>]/g, "").split(/\s+/).slice(0, 5);
  const lines = safe.map((w, i) => `<text x="32" y="${90 + i * 48}">${w}</text>`).join("");
  return "data:image/svg+xml," + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 ${h}"><rect width="400" height="${h}" fill="hsl(${hue} 38% 30%)"/><circle cx="${120 + (n * 53) % 200}" cy="${h - 110}" r="${70 + (n * 17) % 50}" fill="hsl(${(hue + 40) % 360} 60% 62%)"/><g fill="#fff" font-family="Georgia,serif" font-size="40" font-weight="700">${lines}</g></svg>`);
}

function makeBook(shelf: Series, i: number, n: number, kind: Kind): Book {
  const [author, narrator, series, genres, titles] = shelf;
  return {
    title: titles[i]!, subtitle: null, authors: [author], narrators: kind === "audiobook" ? [narrator] : [], series,
    seriesNo: series ? String(i + 1) : null, seriesId: series ? `demo:${series}` : null, year: 2004 + ((n * 7) % 22),
    cover: n % 9 === 4 ? null : cover(titles[i]!, n, kind === "ebook"), sourceId: `demo:${n}`, genres,
    description: `${titles[i]} is a made-up book by ${author}, here to show what a full page looks like.\nIt has a second paragraph, so you can see how longer descriptions read.`,
    runtimeMin: kind === "audiobook" ? 240 + ((n * 83) % 900) : null, publisher: ["Marlow & Finch", "Northlight", "Quarto Lane"][n % 3]!, language: "English",
  };
}

/** Fills the demo's list, and teaches its lookup about the made-up series and recordings. */
export function fillDemo(app: App): void {
  const media = app.cfg.mediaDir;
  let n = 0;
  for (const [, , series, , titles] of SHELVES) if (series) app.store.saveSeries(`demo:${series}`, titles.length);
  for (const shelf of SHELVES)
    for (let i = 0; i < shelf[4].length; i++)
      for (const kind of ["audiobook", "ebook"] as const) {
        n++;
        // Leave gaps, so a series has something missing.
        if ((shelf[2] && i === 2) || (kind === "ebook" && n % 3 === 0)) continue;
        const book = makeBook(shelf, i, n, kind);
        const format = (kind === "ebook" ? EBOOK_FORMATS : AUDIO_FORMATS)[n % (kind === "ebook" ? 5 : 4)]!;
        const dir = targetDir({ mediaDir: media, qbitMediaDir: media }, { ...book, kind });
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, `book.${format}`), "made up");
        const item = app.store.addItem(kind, book, "have", dir, Date.now() - n * 36e5 * 9);
        app.store.updateItem(item.id, { format, size: kind === "ebook" ? 4e5 + n * 90_000 : 18e7 + n * 11e6 });
        app.store.log(`${book.title} is in the library`, item.id);
      }

  const want = (kind: Kind, book: Book, titles: [string, number | null, number][], note: string | null, narrator: string | null = null) => {
    const item = app.store.addItem(kind, book, "wanted", null);
    app.store.updateItem(item.id, { note, wantNarrator: narrator, lastSearch: titles.length ? Date.now() - 36e5 : null });
    const wanted = app.store.item(item.id);
    app.store.setReleases(item.id, rank(titles.map(([title, seeders, size]) => ({
      title, seeders, size, site: "Example Books", siteId: 1, url: `${app.cfg.prowlarr.url}/1/download?file=${encodeURIComponent(title)}.m4b`, ...judge(title, wanted),
    })), wanted));
    app.store.log(`Added ${book.title} (${kind}) to the wanted list`, item.id);
  };
  const tide = "Low Tide - Mira J. Holloway";
  want("audiobook", makeBook(SHELVES[0]!, 2, 101, "audiobook"), [
    [`${tide} [MP3]`, 812, 41e7], [`${tide} [M4B] Anniversary Recording`, null, 62e7], [`Tidewater Books 1-5 - ${tide} [M4B]`, 1310, 31e8], [`${tide} [Abridged M4B]`, 2204, 15e7],
  ], "3 possible matches need your choice");
  want("audiobook", makeBook(SHELVES[2]!, 2, 102, "audiobook"), [["Perihelion - Petra Lindqvist [M4B]", 45, 5e8], ["Perihelion - Petra Lindqvist (Sam Whitlock) [MP3]", 230, 4e8]],
    "2 possible matches need your choice", "Sam Whitlock");
  want("ebook", makeBook(SHELVES[6]!, 2, 103, "ebook"), [["The Hollow Queen by Wren Castellan [PDF]", 77, 9e6], ["The Hollow Queen by Wren Castellan [EPUB] Deluxe", 31, 6e6]], "2 possible matches need your choice");
  want("audiobook", makeBook(SHELVES[1]!, 2, 104, "audiobook"), [], "Nothing found yet");
  want("audiobook", { ...makeBook(SHELVES[3]!, 0, 105, "audiobook"), title: "Pride and Prejudice", authors: ["Jane Austen"], narrators: [], genres: ["Classics"], description: null, year: 1813 }, [], null);

  const series = app.lookup.series.bind(app.lookup);
  app.lookup.series = async (id) => {
    const shelf = SHELVES.find((s) => id === `demo:${s[2]}`);
    return shelf ? shelf[4].map((_, i) => makeBook(shelf, i, 200 + i, "audiobook")) : series(id);
  };
  const editions = app.lookup.editions.bind(app.lookup);
  app.lookup.editions = async (book) => {
    const shelf = SHELVES.find((s) => s[4].includes(book.title));
    if (!shelf) return editions(book);
    const base = makeBook(shelf, shelf[4].indexOf(book.title), 300, "audiobook");
    return [base, { ...base, sourceId: "demo:e2", narrators: ["Priya Nair"], year: 2021, runtimeMin: 702 }, { ...base, sourceId: "demo:e3", narrators: ["Full cast", "Tom Reyes"], year: 2024, runtimeMin: 655, cover: cover("Full cast", 9, false) }];
  };
}
