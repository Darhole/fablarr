import { signedIn } from "./setup.ts";
// The list of books: adding, scanning, changing details and keeping records.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { judge } from "../src/match.ts";
import { testConfig } from "./fakes.ts";
import { book, harbor, serveApp, setup } from "./setup.ts";

test("scanning lists what's already in the library", async () => {
  const { app, cfg } = await setup();
  const dir = path.join(cfg.mediaDir, "Audiobooks/Mira J. Holloway/Tidewater/02 - The Glass Harbor");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "book.m4b"), "x");
  app.scan();
  app.scan();
  assert.deepEqual(app.store.items().map((i) => [i.title, i.series, i.seriesNo, i.status, i.format]), [["The Glass Harbor", "Tidewater", "2", "have", "m4b"]]);
  assert.equal(app.add("audiobook", harbor).status, "have");
});

test("the library lists each folder once", async () => {
  const { app, cfg } = await setup();
  const put = (dir: string) => {
    mkdirSync(path.join(cfg.mediaDir, "Audiobooks/Mira West", dir), { recursive: true });
    writeFileSync(path.join(cfg.mediaDir, "Audiobooks/Mira West", dir, "b.m4b"), "x");
  };
  put("The Subtle Art of Fck");
  app.add("audiobook", book("The Subtle Art of F*ck"));
  put("Shining");
  app.scan();
  assert.equal(app.store.items().length, 2);
  app.add("audiobook", book("The Shining"));
  app.scan();
  assert.equal(app.store.items().length, 2);
});

test("a series folder isn't a book you own", async () => {
  const { app, cfg } = await setup();
  const dir = path.join(cfg.mediaDir, "Audiobooks/Mira West/Ocean/01 - Low Tide/Disc 1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "1.mp3"), "x");
  assert.equal(app.add("audiobook", book("Ocean")).status, "wanted");
  assert.equal(app.add("audiobook", book("Low Tide", { series: "Ocean", seriesNo: "1" })).status, "have");
});

test("books that share the start of a title stay separate", async () => {
  const { app } = await setup();
  const first = app.add("audiobook", book("Tidewater: First Light"));
  assert.notEqual(app.add("audiobook", book("Tidewater: Last Light")).id, first.id);
  assert.throws(() => app.setEdition(first.id, book("Tidewater: Last Light")), /different book/);
});

const saved = (title: string, verdict: "match" | "unsure" | "no", seeders: number) => ({ title, verdict, seeders, format: "m4b", reasons: [], site: "x", siteId: 1, size: 1, url: "http://hidden.invalid/" });
test("choosing an edition or fixing details judges saved results again", async () => {
  const { app } = await setup();
  const item = app.add("audiobook", harbor);
  const a = "The Glass Harbor by Mira J. Holloway";
  app.store.setReleases(item.id, [saved(`${a} (Tom Reyes) M4B`, "match", 5), saved(`${a} M4B`, "match", 90), saved("Something else", "no", 900)]);
  assert.equal(app.store.choices().get(item.id), 2);
  app.setEdition(item.id, { ...harbor, narrators: ["Tom Reyes"], runtimeMin: 600 });
  assert.equal(app.store.item(item.id).wantNarrator, "Tom Reyes");
  assert.deepEqual(app.store.releases(item.id).map((r) => [r.seeders, r.verdict]), [[5, "match"], [90, "unsure"], [900, "no"]]);
  assert.throws(() => app.setEdition(item.id, { ...harbor, title: "Low Tide" }), /different book/);
  app.setDetails(item.id, { title: "The Glass Harbour", authors: ["Mira J. Holloway"], series: "Tidewater", seriesNo: "3" });
  assert.ok(app.store.releases(item.id).every((r) => r.verdict === "no"));
  const other = app.add("audiobook", { ...harbor, title: "Low Tide" });
  assert.throws(() => app.setDetails(other.id, { title: "The Glass Harbour", authors: ["Mira J. Holloway"], series: null, seriesNo: null }), /already on the list/);
  app.store.updateItem(item.id, { status: "have" });
  assert.throws(() => app.setNarrator(item.id, null), /can't be changed/);
});

test("a corrected series number replaces the one in the subtitle", async () => {
  const { app } = await setup();
  const item = app.add("audiobook", book("Low Tide", { series: "Tides", seriesNo: "3", subtitle: "Tides, Book 3" }));
  const verdict = () => judge("Low Tide - Tides, Book 3 - Mira West M4B", app.store.item(item.id)).verdict;
  assert.equal(verdict(), "match");
  app.setDetails(item.id, { title: "Low Tide", authors: ["Mira West"], series: "Tides", seriesNo: "2" });
  assert.equal(verdict(), "no");
});

test("one failed lookup doesn't hold up the rest or undo a correction", async () => {
  const { app } = await setup();
  const { genres: _g, ...bare } = book("Low Tide");
  const one = app.store.addItem("audiobook", bare, "wanted", null);
  const two = app.store.addItem("audiobook", { ...bare, title: "High Tide" }, "wanted", null);
  app.lookup.byId = async () => { throw new Error("down"); };
  app.lookup.find = async (q) => {
    if (q.startsWith("Low")) throw new Error("down");
    app.setDetails(two.id, { title: "Higher Tide", authors: ["Mira West"], series: null, seriesNo: null });
    return [book("High Tide", { genres: ["Sea"] })];
  };
  await assert.rejects(app.fillDetails());
  await app.fillDetails();
  assert.equal(app.store.item(two.id).title, "Higher Tide");
  await app.fillDetails(); // both are waiting, so nothing is asked
  assert.equal(app.store.item(one.id).title, "Low Tide");
});

/** A file from the first version, which had no genres, formats or history for each book. */
const oldDatabase = (dataDir: string, rows: { id: number; title: string; path?: string }[]) => {
  const db = new DatabaseSync(path.join(dataDir, "fablarr.db"));
  db.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, key TEXT NOT NULL, book TEXT NOT NULL, wantNarrator TEXT, status TEXT NOT NULL,
      path TEXT, note TEXT, addedAt INTEGER NOT NULL, lastSearch INTEGER, UNIQUE (kind, key));
    CREATE TABLE history (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, text TEXT NOT NULL);`);
  for (const { id, title, path } of rows) {
    const { genres: _g, ...old } = book(title);
    db.prepare("INSERT INTO items VALUES (?, 'audiobook', ?, ?, NULL, ?, ?, NULL, 1, NULL)").run(id, `old ${id}`, JSON.stringify(old), path ? "have" : "wanted", path ?? null);
  }
  db.close();
};

test("starts when the disk is away, with records from the first version", () => {
  const cfg = testConfig();
  oldDatabase(cfg.dataDir, [{ id: 4, title: "Tidewater: First Light", path: "/gone/book" }]);
  rmSync(cfg.mediaDir, { recursive: true });
  const app = new App(cfg);
  app.scan();
  const [item] = app.store.items();
  assert.deepEqual([item!.status, item!.format, item!.genres], ["have", null, []]);
  assert.equal(app.store.findItem("audiobook", book("Tidewater: First Light"))!.id, 4);
  assert.equal(app.store.addItem("audiobook", book("New"), "wanted", null).id, 5);
});

test("an upgrade keeps two books whose keys now agree, and never uses an ID again", () => {
  const cfg = testConfig();
  oldDatabase(cfg.dataDir, [{ id: 3, title: "Tidewater: First Light" }, { id: 7, title: "Tidewater - First Light" }, { id: 9, title: "Low Tide" }]);
  const first = new App(cfg);
  assert.deepEqual(first.store.items().map((i) => i.id), [3, 7, 9]);
  first.store.removeItem(9);
  assert.equal(first.add("audiobook", book("High Tide")).id, 10);
  first.store.close();
  assert.equal(new App(cfg).store.items().length, 3);
});

test("a grab that was cut off goes back to wanted", () => {
  const cfg = testConfig();
  const first = new App(cfg);
  const item = first.add("audiobook", book("Low Tide"));
  first.store.updateItem(item.id, { status: "downloading" });
  first.store.close();
  assert.equal(new App(cfg).store.item(item.id).status, "wanted");
});

test("counts a series by its highest whole number, and only looks it up now and then", async () => {
  const { app } = await setup();
  let asked = 0;
  app.lookup.series = async () => { asked++; return ["1", "2.5", "4", null].map((seriesNo, i) => book(`Tide ${i}`, { seriesNo })); };
  app.add("audiobook", book("Low Tide", { series: "Tides", seriesNo: "1", seriesId: "B000000001" }));
  app.add("ebook", book("No Series"));
  const now = Date.now();
  await app.countSeries(now);
  await app.countSeries(now + 1);
  assert.deepEqual([asked, app.store.series().get("B000000001")!.total], [1, 4]);
  const url = await serveApp(app);
  const { items } = (await (await signedIn(`${url}/api/state`)).json()) as any;
  assert.deepEqual(items.map((i: any) => i.seriesTotal), [4, null]);
  app.lookup.series = async () => { asked++; throw new Error("down"); };
  const later = now + 31 * 24 * 60 * 60 * 1000;
  await assert.rejects(app.countSeries(later));
  await app.countSeries(later + 1); // waits before asking again, and keeps the old count
  assert.deepEqual([asked, app.store.series().get("B000000001")!.total], [2, 4]);
});

test("changing library roots stops counting books left in the old folder", async () => {
  const { app, cfg } = await setup();
  const layout = app.connections.media(cfg);
  const put = () => {
    const dir = path.join(layout.audiobook.library, "Mira West/Low Tide");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "book.m4b"), "x");
    return dir;
  };
  put();
  app.scan();
  const id = app.store.items("have")[0]!.id;
  layout.audiobook.library += "-new";
  mkdirSync(layout.audiobook.library);
  await app.saveLayout(layout);
  assert.equal(app.store.item(id).status, "attention");
  assert.equal(app.store.item(id).path, null);
  const dir = put();
  app.scan();
  assert.equal(app.store.item(id).path, dir);
  assert.equal(app.store.item(id).status, "have");
});

test("a folder that can't be read, or a book put beside its series, is handled as before", async () => {
  const { app, cfg } = await setup();
  const author = path.join(cfg.mediaDir, "Audiobooks/Frank Vale");
  mkdirSync(path.join(author, "Sand/02 - Messiah"), { recursive: true });
  writeFileSync(path.join(author, "Sand/02 - Messiah/m.m4b"), "x");
  app.scan();
  writeFileSync(path.join(author, "Sand/Sand.m4b"), "x");
  app.scan();
  assert.deepEqual(app.store.items("have").map((i) => i.title).sort(), ["Messiah", "Sand"]);
  chmodSync(author, 0);
  try {
    app.scan();
    assert.equal(app.store.items().length, 2);
  } finally {
    chmodSync(author, 0o755);
  }
});

test("a scanned title can match a longer catalogue title once details supply the series ID", async () => {
  const { app, cfg } = await setup();
  const series = { series: "Percy Jackson and the Olympians", seriesId: "audible123", seriesNo: "3" };
  const dir = path.join(cfg.mediaDir, "Audiobooks/Mira West", series.series, "03 - The Titan's Curse");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "book.m4b"), "x");
  app.scan();
  const listed = book("Percy Jackson and the Titan's Curse", series);
  assert.equal(app.store.findItem("audiobook", listed), null);
  app.lookup.find = async () => [book("The Titan's Curse", { ...series, sourceId: "test:2" })];
  await app.fillDetails();
  assert.equal(app.add("audiobook", listed).path, dir);
  assert.equal(app.store.items().length, 1);
});
