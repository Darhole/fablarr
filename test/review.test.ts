// One test for each defect found in review, so none of them can come back.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { groupFiles, linkBook, planFiles } from "../src/importer.ts";
import { bookKey } from "../src/lookup.ts";
import { judge, type Wanted } from "../src/match.ts";
import { Prowlarr } from "../src/prowlarr.ts";
import { QBit } from "../src/qbit.ts";
import { createWebServer } from "../src/server.ts";
import type { Book } from "../src/types.ts";
import { fakeProwlarr, fakeQbit, finish, listen, noDetails, tempDir, testConfig, type FakeRelease } from "./fakes.ts";

const open: { close(): unknown }[] = [];
after(() => open.forEach((s) => s.close()));
const serve = async (handler: RequestListener) => {
  const server = createServer(handler);
  open.push(server);
  return listen(server);
};

const book = (title: string, o: Partial<Book> = {}): Book => ({
  title, subtitle: null, authors: ["Mira West"], narrators: [], series: null, seriesNo: null, seriesId: null, year: null, cover: null, sourceId: "test:1", ...noDetails, ...o,
});
async function setup(results: (q: string) => FakeRelease[] = (q) => [{ title: `${q} M4B`, seeders: 5, file: `${q}.m4b` }]) {
  const prowlarr = await fakeProwlarr(results);
  const qbit = await fakeQbit();
  open.push(prowlarr, qbit);
  const cfg = testConfig({ prowlarr: { url: prowlarr.url, apiKey: "test-key" }, qbit: { url: qbit.url, apiKey: "", username: "u", password: "pw" } });
  const app = new App(cfg);
  app.store.saveSettings({ autoSearch: false, siteIds: [1], ignoreWords: [] });
  return { app, cfg, qbit };
}
const file = (name: string) => ({ name, size: 1, wanted: true });

test("1: a file can't open the lock", () => {
  const f = path.join(tempDir(), "x");
  writeFileSync(f, " on\n");
  process.env.TRACKER_ACCESS_FILE = f;
  for (const v of [undefined, "off", " on"]) {
    if (v === undefined) delete process.env.TRACKER_ACCESS;
    else process.env.TRACKER_ACCESS = v;
    assert.equal(loadConfig().locked, true, String(v));
  }
  delete process.env.TRACKER_ACCESS_FILE;
  delete process.env.TRACKER_ACCESS;
});

test("2: redirects are never followed, so keys stay put", async () => {
  let reached = 0;
  const elsewhere = await serve((_q, r) => { reached++; r.end("[]"); });
  const url = await serve((_q, r) => { r.writeHead(302, { location: elsewhere }); r.end(); });
  const p = new Prowlarr({ url, apiKey: "k" }, false);
  await assert.rejects(p.sites());
  await assert.rejects(p.search({ kind: "ebook", title: "x", authors: ["y"] }, () => [1]));
  await assert.rejects(new QBit({ url, apiKey: "k", username: "", password: "" }, false).list("Ebooks"));
  assert.equal(reached, 0);
});

test("3: a search for a removed book can't land on a new one", async () => {
  const { app, qbit } = await setup();
  const low = app.add("audiobook", book("Low Tide"));
  const search = app.prowlarr.search.bind(app.prowlarr);
  app.prowlarr.search = async (...a) => {
    const found = await search(...a);
    app.store.removeItem(low.id);
    app.add("audiobook", book("High Tide"));
    return found;
  };
  await assert.rejects(app.searchAndGrab(low.id), /isn't on the list/);
  const [high] = app.store.items();
  assert.notEqual(high!.id, low.id);
  assert.deepEqual([high!.status, qbit.torrents.length, app.store.history(high!.id).length], ["wanted", 0, 1]);
});

test("4: a second book in another format is never quietly left out", () => {
  assert.throws(() => planFiles("ebook", [file("Set/One/Alpha.pdf"), file("Set/Two/Beta.epub")]), /could be 2 books/);
  assert.throws(() => planFiles("ebook", [file("Set/Alpha.pdf"), file("Set/Beta.epub")]), /could be 2 books/);
  assert.deepEqual(groupFiles("ebook", [file("Set/Alpha.pdf"), file("Set/Beta.epub"), file("Set/Beta.mobi")]).map((g) => g.files).sort(), [["Set/Alpha.pdf"], ["Set/Beta.epub"]]);
  // The same book in several formats is still one book, in one folder or a folder for each.
  assert.equal(planFiles("ebook", [file("B/b.pdf"), file("B/b.epub")]).links.length, 1);
  assert.deepEqual(planFiles("ebook", [file("B/PDF/b.pdf"), file("B/EPUB/b.epub")]).links.map((l) => l.from), ["B/EPUB/b.epub"]);
  assert.throws(() => planFiles("audiobook", [file("B/one.m4b"), file("B/01.mp3"), file("B/02.mp3")]), /could be 2 books/);
});

test("5: a link inside the library can't send a book outside it", () => {
  const cfg = testConfig();
  writeFileSync(path.join(cfg.mediaDir, "Downloads/Audiobooks/a.m4b"), "x");
  const outside = path.join(cfg.mediaDir, "Audiobooks-archive");
  mkdirSync(outside);
  symlinkSync(outside, path.join(cfg.mediaDir, "Audiobooks/Mira West"));
  assert.throws(() => linkBook({ kind: "audiobook", ...book("Low Tide", { series: "Tides" }) }, "/host/media/Downloads/Audiobooks", [file("a.m4b")], cfg), /outside the library/);
  assert.deepEqual(readdirSync(outside), []);
});

test("6: ignoring a download stops its import", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  await app.searchAndGrab(item.id);
  const t = qbit.torrents[0]!;
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["L/l.m4b"]);
  const files = app.qbit.files.bind(app.qbit);
  app.qbit.files = async (h) => {
    const list = await files(h);
    app.ignore(t.hash);
    return list;
  };
  await app.checkDownloads();
  assert.deepEqual([app.store.download(t.hash)!.status, app.store.item(item.id).status, readdirSync(path.join(cfg.mediaDir, "Audiobooks"))], ["ignored", "wanted", []]);
});

test("7: it starts when the disk is away, with records from the first version", () => {
  const cfg = testConfig();
  const db = new DatabaseSync(path.join(cfg.dataDir, "fablarr.db"));
  db.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, key TEXT NOT NULL, book TEXT NOT NULL, wantNarrator TEXT, status TEXT NOT NULL,
      path TEXT, note TEXT, addedAt INTEGER NOT NULL, lastSearch INTEGER, UNIQUE (kind, key));
    CREATE TABLE history (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, text TEXT NOT NULL);`);
  const { genres: _g, ...old } = book("Tidewater: First Light");
  db.prepare("INSERT INTO items VALUES (4, 'audiobook', 'mira west|tidewater', ?, NULL, 'have', ?, NULL, 1, NULL)").run(JSON.stringify(old), "/gone/book");
  db.close();
  rmSync(cfg.mediaDir, { recursive: true });
  const app = new App(cfg);
  app.scan();
  const [item] = app.store.items();
  assert.deepEqual([item!.status, item!.format, item!.genres], ["have", null, []]);
  assert.equal(app.store.findItem("audiobook", book("Tidewater: First Light"))!.id, 4);
  assert.equal(app.store.addItem("audiobook", book("New"), "wanted", null).id, 5);
});

test("8: one failed lookup doesn't hold up the rest or undo a correction", async () => {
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

test("9: two books can't claim one download", async () => {
  const { app } = await setup((q) => [{ title: `${q} M4B`, seeders: 5, file: "same.m4b" }]);
  const [one, two] = ["Low Tide", "High Tide"].map((t) => app.add("audiobook", book(t)));
  await app.searchAndGrab(one!.id);
  assert.equal(await app.searchAndGrab(two!.id), false);
  await assert.rejects(app.grab(app.store.releases(two!.id)[0]!.id), /already used for Low Tide/);
  assert.deepEqual([one, two].map((i) => app.store.item(i!.id).status), ["downloading", "wanted"]);
});

test("10: a refused change leaves everything as it was", async () => {
  const { app, qbit } = await setup();
  const [one, two] = ["Low Tide", "High Tide"].map((t) => app.add("audiobook", book(t)));
  await app.searchAndGrab(one!.id);
  await assert.rejects(app.assign(qbit.torrents[0]!.hash, two!.id, ["x.m4b"]), /Wait until/);
  assert.deepEqual([one, two].map((i) => app.store.item(i!.id).status), ["downloading", "wanted"]);
  assert.equal(app.store.download(qbit.torrents[0]!.hash)!.itemId, one!.id);
});

test("11: a different number or a shared surname isn't a match", () => {
  const want: Wanted = { kind: "audiobook", ...book("Low Tide", { series: "Tidewater", seriesNo: "2" }), wantNarrator: null };
  for (const t of ["Low Tide Book 32 Mira West M4B", "Low Tide #64 Mira West M4B", "Low Tide Vol 128 - Mira West M4B"]) assert.equal(judge(t, want).verdict, "no", t);
  assert.equal(judge("Tidewater 32 - Low Tide - Mira West M4B", want).verdict, "unsure");
  assert.equal(judge("Tidewater 2 - Low Tide - Mira West 2019 [M4B 64 kbps]", want).verdict, "match");
  assert.equal(judge("Low Tide - Mira West [M4B 128]", want).verdict, "match");
  const alex = { ...want, wantNarrator: "Alex West" };
  assert.equal(judge("Low Tide Mira West M4B", alex).verdict, "unsure");
  assert.equal(judge("Low Tide Mira West read by Alex West M4B", alex).verdict, "match");
});

test("12: books that share the start of a title stay separate", async () => {
  const { app } = await setup();
  const first = app.add("audiobook", book("Tidewater: First Light"));
  assert.notEqual(app.add("audiobook", book("Tidewater: Last Light")).id, first.id);
  assert.throws(() => app.setEdition(first.id, book("Tidewater: Last Light")), /different book/);
  assert.equal(bookKey(book("Tidewater: A Novel")), bookKey(book("Tidewater")));
  assert.equal(bookKey(book("Tidewater - First Light")), bookKey(book("Tidewater: First Light")));
  const want: Wanted = { kind: "audiobook", ...book("Tidewater: First Light"), wantNarrator: null };
  assert.equal(judge("Tidewater by Mira West M4B", want).verdict, "unsure");
  assert.equal(judge("Tidewater - First Light by Mira West M4B", want).verdict, "match");
});

test("13: a series folder isn't a book you own", async () => {
  const { app, cfg } = await setup();
  const dir = path.join(cfg.mediaDir, "Audiobooks/Mira West/Ocean/01 - Low Tide/Disc 1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "1.mp3"), "x");
  assert.equal(app.add("audiobook", book("Ocean")).status, "wanted");
  assert.equal(app.add("audiobook", book("Low Tide", { series: "Ocean", seriesNo: "1" })).status, "have");
});

test("14: outside links aren't kept and broken answers aren't shown", async () => {
  const { app } = await setup(() => [{ title: "Low Tide Mira West M4B", seeders: 5, file: "x", downloadUrl: "http://site.invalid/MARKER" }]);
  const item = app.add("audiobook", book("Low Tide"));
  await assert.rejects(app.search(item.id), /don't go through Prowlarr/);
  assert.equal(app.store.releases(item.id).length, 0);

  const url = await serve((_q, r) => r.end("MARKER {"));
  const broken = new App(testConfig({ prowlarr: { url, apiKey: "k" } }));
  const web = createWebServer(broken);
  open.push(web);
  const res = await fetch(`${await listen(web)}/api/sites`);
  assert.doesNotMatch(await res.text(), /MARKER/);
});

test("a grab that was cut off goes back to wanted", () => {
  const cfg = testConfig();
  const first = new App(cfg);
  const item = first.add("audiobook", book("Low Tide"));
  first.store.updateItem(item.id, { status: "downloading" });
  first.store.close();
  assert.equal(new App(cfg).store.item(item.id).status, "wanted");
  assert.ok(existsSync(cfg.mediaDir));
});

// Second review.

const oldDatabase = (dataDir: string, rows: [id: number, title: string][]) => {
  const db = new DatabaseSync(path.join(dataDir, "fablarr.db"));
  db.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, key TEXT NOT NULL, book TEXT NOT NULL, wantNarrator TEXT, status TEXT NOT NULL,
    path TEXT, note TEXT, addedAt INTEGER NOT NULL, lastSearch INTEGER, UNIQUE (kind, key))`);
  for (const [id, title] of rows) db.prepare("INSERT INTO items VALUES (?, 'audiobook', ?, ?, NULL, 'wanted', NULL, NULL, 1, NULL)").run(id, `old ${id}`, JSON.stringify(book(title)));
  db.close();
};

test("upgrade: books whose keys now agree are both kept, and IDs aren't used again", () => {
  const cfg = testConfig();
  oldDatabase(cfg.dataDir, [[3, "Tidewater: First Light"], [7, "Tidewater - First Light"], [9, "Low Tide"]]);
  const first = new App(cfg);
  assert.deepEqual(first.store.items().map((i) => i.id), [3, 7, 9]);
  first.store.removeItem(9);
  assert.equal(first.add("audiobook", book("High Tide")).id, 10);
  first.store.close();
  assert.equal(new App(cfg).store.items().length, 3);
});

test("ignoring wins over a discovery or a failure still on its way", async () => {
  const { app, cfg, qbit } = await setup();
  const t = { hash: "e".repeat(40), name: "Low Tide - Mira West", category: "Audiobooks", save_path: "/host/media/Downloads/Audiobooks", progress: 0, state: "downloading", files: [] };
  qbit.torrents.push(t);
  await app.checkDownloads();
  const item = app.add("audiobook", book("Low Tide"));
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["L/l.m4b"]);
  const files = app.qbit.files.bind(app.qbit);
  app.qbit.files = async (h) => { const list = await files(h); app.ignore(t.hash); return list; };
  await app.checkDownloads();
  assert.deepEqual([app.store.download(t.hash)!.status, app.store.item(item.id).status], ["ignored", "wanted"]);

  app.qbit.files = files;
  await app.searchAndGrab(item.id);
  const own = qbit.torrents[1]!;
  finish(own, cfg.mediaDir, cfg.qbitMediaDir, ["M/m.m4b"]);
  app.qbit.files = async () => { app.ignore(own.hash); throw new Error("gone"); };
  await app.checkDownloads();
  assert.deepEqual([app.store.download(own.hash)!.status, app.store.item(item.id).status], ["ignored", "wanted"]);
});

test("a finished download can't be grabbed again for another book", async () => {
  const { app, cfg, qbit } = await setup((q) => [{ title: `${q} M4B`, seeders: 5, file: "same.m4b" }]);
  const [one, two] = ["Low Tide", "High Tide"].map((t) => app.add("audiobook", book(t)));
  await app.searchAndGrab(one!.id);
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["S/same.m4b"]);
  await app.checkDownloads();
  assert.equal(await app.searchAndGrab(two!.id), false);
  assert.deepEqual([one, two].map((i) => app.store.item(i!.id).status), ["have", "wanted"]);
});

test("confirming files never drops one of them", async () => {
  const mixed = [file("Set/Alpha.m4b"), file("Set/Beta.mp3")];
  assert.throws(() => planFiles("audiobook", mixed, true), /could be 2 books/);
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const t = { hash: "f".repeat(40), name: "Set", category: "Audiobooks", save_path: "/host/media/Downloads/Audiobooks", progress: 0, state: "downloading", files: [] };
  qbit.torrents.push(t);
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, mixed.map((f) => f.name));
  await app.checkDownloads();
  for (const files of [undefined, mixed.map((f) => f.name)]) await assert.rejects(app.assign(t.hash, item.id, files), /could be 2 books/);
  assert.deepEqual([app.store.download(t.hash)!.status, app.store.item(item.id).status], ["unmatched", "wanted"]);
  await app.assign(t.hash, item.id, ["Set/Beta.mp3"]);
  assert.deepEqual(readdirSync(app.store.item(item.id).path!), ["Beta.mp3"]);
});

test("a broken Hardcover answer isn't quoted", async () => {
  const { Hardcover } = await import("../src/hardcover.ts");
  const h = new Hardcover({ url: await serve((_q, r) => r.end("MARKER {")), apiKey: "k" });
  await assert.rejects(h.find("x"));
  assert.equal(h.problem, "It sent an answer Fablarr can't read");
});

test("switching a site off stops the second try of a search", async () => {
  let asked = 0;
  const { app } = await setup(() => { asked++; app.store.saveSettings({ autoSearch: false, siteIds: [], ignoreWords: [] }); return []; });
  await assert.rejects(app.search(app.add("audiobook", book("Low Tide")).id), /No sites/);
  assert.equal(asked, 1);
});

test("a book in format folders goes in as one plain book", () => {
  const cfg = testConfig();
  const names = ["Low/EPUB/Low.epub", "Low/PDF/Low.pdf", "Low/EPUB/cover.jpg", "Low/PDF/cover.jpg"];
  for (const n of names) {
    const f = path.join(cfg.mediaDir, "Downloads/Ebooks", n);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, n);
  }
  const app = new App(cfg);
  const dir = linkBook({ kind: "ebook", ...book("Low Tide") }, "/host/media/Downloads/Ebooks", names.map(file), cfg);
  assert.deepEqual(readdirSync(dir).sort(), ["Low.epub", "cover.jpg"]);
  app.scan();
  assert.deepEqual(app.store.items().map((i) => [i.title, i.format]), [["Low Tide", "epub"]]);
});

test("an old download can't undo a book that arrived another way", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const t = { hash: "a".repeat(40), name: "Low Tide - Mira West", category: "Audiobooks", save_path: "/host/media/Downloads/Audiobooks", progress: 0, state: "downloading", files: [] };
  qbit.torrents.push(t);
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["C/One/1.m4b", "C/Two/2.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "attention");
  await app.searchAndGrab(item.id);
  finish(qbit.torrents[1]!, cfg.mediaDir, cfg.qbitMediaDir, ["L/l.m4b"]);
  await app.checkDownloads();
  app.ignore(t.hash);
  assert.equal(app.store.item(item.id).status, "have");
});

test("a copy found during a grab stops it", async () => {
  const { app, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const list = app.qbit.list.bind(app.qbit);
  app.qbit.list = async (c) => { app.store.updateItem(item.id, { status: "have", path: "/x" }); return list(c); };
  await assert.rejects(app.searchAndGrab(item.id), /changed while/);
  assert.deepEqual([qbit.torrents.length, app.store.item(item.id).status, app.store.downloads().length], [0, "have", 0]);
});

test("believable titles are judged as a person would", () => {
  const cases: [Partial<Wanted>, string, string][] = [
    [{ title: "Low Tide - Book 2" }, "Low Tide - Mira West - M4B", "unsure"],
    [{ title: "Low Tide - A Ghost Story" }, "Low Tide - Mira West - M4B", "unsure"],
    [{ title: "Low Tide: A LitRPG/Gamelit Adventure" }, "Low Tide - Mira West - M4B", "match"],
    [{ title: "Low Tide: A Harbor Novel" }, "Low Tide - Mira West - M4B", "match"],
    [{ title: "Tidewater", series: "Tidewater", seriesNo: "2" }, "Tidewater 32 - Mira West M4B", "unsure"],
    [{ title: "Tidewater", series: "Tidewater", seriesNo: "1" }, "Tidewater 01 - Tidewater - Mira West M4B", "match"],
    [{ title: "Tidewater", series: "Tidewater", seriesNo: "1" }, "Tidewater - Mira West [M4B 64kbps]", "match"],
    [{ wantNarrator: "Mira West" }, "Low Tide Mira West read by Mira West M4B", "match"],
    [{ wantNarrator: "Mira West" }, "Low Tide Mira West M4B", "unsure"],
    [{ wantNarrator: "Jo Reed", narrators: ["Sam Reed"] }, "Low Tide Mira West read by Sam Reed M4B", "unsure"],
    [{ wantNarrator: "Jo Reed" }, "Low Tide Mira West read by Jo Reed M4B", "match"],
    [{ wantNarrator: "Jo Reed" }, "Low Tide - Mira West (Reed) M4B", "match"],
    [{ wantNarrator: "Jo Reed", narrators: ["Jo Reed"] }, "Low Tide - Mira West - Jo Reed M4B", "match"],
    [{ series: "Tides", seriesNo: "2" }, "Low Tide Mira West [Audio Book 2021] M4B", "match"],
  ];
  for (const [want, title, verdict] of cases) {
    const j = judge(title, { kind: "audiobook", ...book("Low Tide"), wantNarrator: null, ...want });
    assert.equal(j.verdict, verdict, `${want.title ?? "Low Tide"} / ${title}: ${j.reasons.join("; ")}`);
  }
});

test("ordinary downloads of one book aren't questioned", () => {
  const links = (kind: "audiobook" | "ebook", ...names: string[]) => planFiles(kind, names.map(file)).links.map((l) => l.from);
  assert.deepEqual(links("audiobook", "Low Tide.m4b", "Low Tide.mp3"), ["Low Tide.m4b"]);
  assert.equal(links("ebook", "Low Tide Part 1.epub", "Low Tide Part 2.epub").length, 2);
  assert.deepEqual(links("ebook", "Low Tide.epub", "Low Tide (PDF).pdf"), ["Low Tide.epub"]);
  assert.equal(links("audiobook", "L/Low Tide Part 1.m4b", "L/Low Tide Part 2.m4b").length, 2);
  assert.throws(() => links("audiobook", "L/Alpha Part 1.m4b", "L/Alpha Part 2.m4b", "L/Beta Part 1.m4b", "L/Beta Part 2.m4b"), /could be 2 books/);
});

// Third review.

test("a torrent imported before this app can't become another book", async () => {
  const { app, cfg, qbit } = await setup((q) => [{ title: `${q} M4B`, seeders: 5, file: "same.m4b" }]);
  const low = app.add("audiobook", book("Low Tide"));
  await app.searchAndGrab(low.id);
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["S/same.m4b"]);
  await app.checkDownloads();
  // A new record, as if the app had only just been installed.
  const later = new App({ ...cfg, dataDir: tempDir() });
  later.store.saveSettings({ autoSearch: false, siteIds: [1], ignoreWords: [] });
  await later.checkDownloads();
  const high = later.add("audiobook", book("High Tide"));
  assert.equal(await later.searchAndGrab(high.id), false);
  await assert.rejects(later.grab(later.store.releases(high.id)[0]!.id), /already used for another book/);
  assert.equal(later.store.item(high.id).status, "wanted");
});

test("parts and separate titles are never quietly merged or dropped", () => {
  const groups = (kind: "audiobook" | "ebook", ...names: string[]) => groupFiles(kind, names.map(file)).map((g) => g.files.join("+")).sort();
  const plan = (kind: "audiobook" | "ebook", names: string[], confirmed = false) => planFiles(kind, names.map(file), confirmed).links.length;
  const mixed = ["Sea Part 1.epub", "Sea Part 2.pdf"];
  assert.deepEqual(groups("ebook", ...mixed), mixed);
  for (const confirmed of [false, true]) assert.throws(() => plan("ebook", mixed, confirmed), /could be 2 books/);
  assert.deepEqual(groups("audiobook", "Set/One.mp3", "Set/Two.mp3"), ["Set/One.mp3", "Set/Two.mp3"]);
  assert.throws(() => plan("audiobook", ["Set/One.mp3", "Set/Two.mp3"]), /could be 2 books/);
  assert.equal(plan("audiobook", ["Set/One.mp3", "Set/Two.mp3"], true), 2);
  // Ordinary books still go straight in.
  assert.equal(plan("audiobook", ["B/Intro.mp3", "B/01 - One.mp3", "B/02 - Two.mp3", "B/03.mp3"]), 4);
  assert.equal(plan("audiobook", ["B/Low Tide.mp3"]), 1);
  assert.equal(plan("audiobook", ["B/Disc 1/01.mp3", "B/Disc 2/01.mp3"]), 2);
  assert.equal(plan("ebook", ["Sea Part 1.epub", "Sea Part 2.epub", "Sea Part 1.pdf", "Sea Part 2.pdf"]), 2);
});

test("a corrected number and a shared surname are both respected", async () => {
  const { app } = await setup();
  const item = app.add("audiobook", book("Low Tide", { series: "Tides", seriesNo: "3", subtitle: "Tides, Book 3" }));
  const verdict = () => judge("Low Tide - Tides, Book 3 - Mira West M4B", app.store.item(item.id)).verdict;
  assert.equal(verdict(), "match");
  app.setDetails(item.id, { title: "Low Tide", authors: ["Mira West"], series: "Tides", seriesNo: "2" });
  assert.equal(verdict(), "no");
  const jo: Wanted = { kind: "audiobook", ...book("Low Tide"), wantNarrator: "Jo West" };
  for (const [title, expected] of [["Low Tide - West M4B", "unsure"], ["Low Tide - Mira West read by West M4B", "unsure"], ["Low Tide - Mira West (Jo West) M4B", "match"], ["Low Tide - Mira West read by J. West M4B", "match"]])
    assert.equal(judge(title!, jo).verdict, expected, title);
});

test("switching automatic search off also stops one that's waiting", async () => {
  const { app, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const on = (autoSearch: boolean) => app.store.saveSettings({ autoSearch, siteIds: [1], ignoreWords: [] });
  on(true);
  const check = app.checkDownloads();
  const search = app.autoSearch();
  on(false);
  await Promise.all([check, search]);
  assert.deepEqual([qbit.torrents.length, app.store.item(item.id).lastSearch], [0, null]);

  on(true);
  const fetchTorrent = app.prowlarr.fetchTorrent.bind(app.prowlarr);
  app.prowlarr.fetchTorrent = async (u) => { on(false); return fetchTorrent(u); };
  await app.autoSearch();
  assert.deepEqual([qbit.torrents.length, app.store.item(item.id).status], [0, "wanted"]);
});

test("a book that arrived meanwhile keeps its place", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide", { series: "Tides", seriesNo: "1" }));
  await app.searchAndGrab(item.id);
  const dir = path.join(cfg.mediaDir, "Audiobooks/Mira West/Low Tide");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "own.m4b"), "x");
  app.scan();
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["L/l.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).path, dir);
  assert.deepEqual(readdirSync(path.join(cfg.mediaDir, "Audiobooks/Mira West")), ["Low Tide"]);
});

test("a failed import by hand says so", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const t = { hash: "c".repeat(40), name: "Mystery", category: "Audiobooks", save_path: "/host/media/Downloads/Audiobooks", progress: 0, state: "downloading", files: [] };
  qbit.torrents.push(t);
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["C/c.m4b"]);
  await app.checkDownloads();
  mkdirSync(path.join(cfg.mediaDir, "Audiobooks/Mira West/Low Tide"), { recursive: true });
  await assert.rejects(app.assign(t.hash, item.id), /already exists/);
  assert.equal(app.store.item(item.id).status, "attention");
});

// Fourth review.

test("the app never picks a download you ignored, and tries the next one", async () => {
  const { app, cfg, qbit } = await setup((q) => [{ title: `${q} (Unabridged) M4B`, seeders: 90, file: "wrong.m4b" }, { title: `${q} M4B`, seeders: 5, file: "right.m4b" }]);
  const item = app.add("audiobook", book("Low Tide"));
  await app.searchAndGrab(item.id);
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["W/wrong.m4b"]);
  app.ignore(qbit.torrents[0]!.hash);
  await app.searchAndGrab(item.id);
  assert.deepEqual([qbit.torrents.map((t) => t.name), app.store.item(item.id).status], [["wrong.m4b", "right.m4b"], "downloading"]);
  app.ignore(qbit.torrents[1]!.hash);
  assert.equal(await app.searchAndGrab(item.id), false);
  assert.match(app.store.item(item.id).note!, /ignored or used before/);
  // A person can still choose it.
  await app.grab(app.store.releases(item.id)[0]!.id);
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "have");
});

test("a download that's only missing for a moment carries on", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  await app.searchAndGrab(item.id);
  const t = qbit.torrents.pop()!;
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "attention");
  qbit.torrents.push(t);
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["L/l.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "have");
});

test("removing a book keeps its download within reach", async () => {
  const { app, cfg, qbit } = await setup();
  const low = app.add("audiobook", book("Low Tide"));
  await app.searchAndGrab(low.id);
  app.store.removeItem(low.id);
  assert.equal(app.store.downloads()[0]!.status, "unmatched");
  const again = app.add("audiobook", book("Low Tide"));
  qbit.torrents[0]!.name = "Low Tide - Mira West M4B";
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["L/l.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(again.id).status, "have");
  app.store.removeItem(again.id);
  assert.equal(app.store.downloads()[0]!.status, "imported");
});

test("ordinary disc folders are one book, with names Silo knows", () => {
  const to = (names: string[], confirmed = false) => planFiles("audiobook", names.map(file), confirmed).links.map((l) => l.to);
  assert.deepEqual(to(["L/Low Tide CD1/01.mp3", "L/Low Tide CD2/01.mp3", "L/cover.jpg"]), ["Disc 1/01.mp3", "Disc 2/01.mp3", "cover.jpg"]);
  assert.deepEqual(to(["L/Disc 1 - Dawn/01.mp3", "L/Disc 2 - Dusk/01.mp3"]), ["Disc 1/01.mp3", "Disc 2/01.mp3"]);
  assert.deepEqual(to(["L/CD1/01.mp3", "L/CD2/01.mp3"]), ["CD1/01.mp3", "CD2/01.mp3"]);
  assert.throws(() => to(["L/01/a1.mp3", "L/02/a1.mp3"]), /could be 2 books/);
  assert.deepEqual(to(["L/10/a1.mp3", "L/2/a1.mp3"], true), ["Disc 2/a1.mp3", "Disc 1/a1.mp3"]); // 2 comes before 10
  assert.throws(() => to(["S/Low Tide CD1/01.mp3", "S/High Tide CD1/01.mp3"]), /could be 2 books/);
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

test("one search at a time for a book, and a removed book isn't Prowlarr's fault", async () => {
  let asked = 0;
  const { app } = await setup((q) => { asked++; return [{ title: `${q} M4B`, seeders: 5, file: "x.m4b" }]; });
  const item = app.add("audiobook", book("Low Tide"));
  app.store.saveSettings({ autoSearch: true, siteIds: [1], ignoreWords: [] });
  await Promise.all([app.searchAndGrab(item.id), app.autoSearch()]);
  assert.equal(asked, 1);
  assert.ok(!app.store.history().some((h) => h.text.includes("paused")));
  const other = app.add("audiobook", book("High Tide"));
  const search = app.prowlarr.search.bind(app.prowlarr);
  app.prowlarr.search = async (...a) => { const r = await search(...a); app.store.removeItem(other.id); return r; };
  await assert.rejects(app.searchAndGrab(other.id));
  assert.equal(app.problems.prowlarr, null);
});

test("editing details keeps the other authors", async () => {
  const { app } = await setup();
  const item = app.add("ebook", book("Low Tide", { authors: ["Mira West", "Jo Reed"] }));
  const web = createWebServer(app);
  open.push(web);
  const url = await listen(web);
  const save = (author: string) => fetch(`${url}/api/items/${item.id}/details`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Low Tide", author, series: "", seriesNo: "" }) });
  assert.equal((await save("Mira Weste")).status, 200);
  assert.deepEqual(app.store.item(item.id).authors, ["Mira Weste", "Jo Reed"]);
});

// Fifth review.

test("discs in different formats and numbered books are kept apart", () => {
  const groups = (...names: string[]) => groupFiles("audiobook", names.map(file)).map((g) => g.files.join("+")).sort();
  const discs = ["L/CD1/01.m4a", "L/CD2/01.mp3"];
  assert.deepEqual(groups(...discs), discs);
  for (const confirmed of [false, true]) assert.throws(() => planFiles("audiobook", discs.map(file), confirmed), /could be 2 books/);
  const set = ["S/Book 1 - Low Tide.mp3", "S/Book 2 - High Tide.mp3"];
  assert.deepEqual(groups(...set), set);
  assert.throws(() => planFiles("audiobook", set.map(file)), /could be 2 books/);
  // One book's chapters, and the same disc in two formats, are still simple.
  assert.equal(planFiles("audiobook", ["B/Tides Book 2 - 01.mp3", "B/Tides Book 2 - 02.mp3"].map(file)).links.length, 2);
  assert.deepEqual(planFiles("audiobook", ["B/CD1/01.m4a", "B/CD1/01.mp3"].map(file)).links.map((l) => l.from), ["B/CD1/01.mp3"]);
});

test("a download that comes back has to fit what's wanted now", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  await app.searchAndGrab(item.id);
  const t = qbit.torrents.pop()!;
  t.name = "Low Tide - Mira West read by John Reed M4B";
  await app.checkDownloads();
  app.setNarrator(item.id, "Jane Lake");
  assert.equal(app.store.item(item.id).status, "wanted");
  qbit.torrents.push(t);
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["L/l.m4b"]);
  await app.checkDownloads();
  assert.deepEqual([app.store.item(item.id).status, app.store.downloads()[0]!.status], ["wanted", "unmatched"]);
});

test("an author's initial isn't a narrator", () => {
  const want = (title: string, author: string, wantNarrator: string): Wanted => ({ kind: "audiobook", ...book(title, { authors: [author] }), wantNarrator });
  assert.equal(judge("Low Tide - J. West [M4B]", want("Low Tide", "Jane West", "John West")).verdict, "unsure");
  assert.equal(judge("On Writing - S. King [M4B]", want("On Writing", "Stephen King", "Stephen King")).verdict, "unsure");
  assert.equal(judge("On Writing - S. King read by S. King [M4B]", want("On Writing", "Stephen King", "Stephen King")).verdict, "match");
});

test("a box set asks which files, and parts are never taken for the whole", async () => {
  const { app, cfg, qbit } = await setup(() => [{ title: "Tides Trilogy Books 1-3 - Dawn - Mira West [MP3]", seeders: 5, file: "x" }]);
  const item = app.add("audiobook", book("Dawn", { series: "Tides", seriesNo: "1" }));
  await app.search(item.id);
  await app.grab(app.store.releases(item.id)[0]!.id);
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["T/01 - Dawn.mp3", "T/02 - Noon.mp3"]);
  await app.checkDownloads();
  assert.match(app.store.item(item.id).note!, /box set/);
  await app.assign(qbit.torrents[0]!.hash, item.id, ["T/01 - Dawn.mp3"]);
  assert.deepEqual(readdirSync(app.store.item(item.id).path!), ["01 - Dawn.mp3"]);
  const nested = ["Part 1/CD1/01.mp3", "Part 1/CD2/01.mp3", "Part 2/CD1/01.mp3"].map(file);
  assert.deepEqual(planFiles("audiobook", nested, true).links.map((l) => l.to), ["Disc 1/01.mp3", "Disc 2/01.mp3", "Disc 3/01.mp3"]);
  const second: Wanted = { kind: "audiobook", ...book("Low Tide", { series: "Tides", seriesNo: "2" }), wantNarrator: null };
  assert.equal(judge("Low Tide (2 of 2) - Mira West [M4B]", second).verdict, "unsure");
});
