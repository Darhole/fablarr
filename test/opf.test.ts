import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { App } from "../src/app.ts";
import { bookFacts } from "../src/importer.ts";
import { opf } from "../src/opf.ts";
import { identity } from "../src/transfer.ts";
import type { Item } from "../src/types.ts";
import { xml } from "../src/xml.ts";
import { finish, testConfig } from "./fakes.ts";
import { addByHand, book, harbor, serve, serveApp, setup, signedIn } from "./setup.ts";

const item = (o: Partial<Item> = {}): Item => ({
  ...harbor, id: 7, kind: "audiobook", wantNarrator: null, status: "have", path: null, note: null, addedAt: 0, lastSearch: null, format: null, size: null, ...o,
});

/** Reads a file the way Silo's parseBookInfoOPF does (internal/scanner/book_info.go): any prefix, first value wins. */
function silo(text: string) {
  const all: { name: string; attrs: Record<string, string>; text: string }[] = [];
  const bare = (n: string) => n.split(":").pop()!;
  const root = xml(text, (e, parent) => {
    if (parent && bare(parent.name) === "metadata")
      all.push({ name: bare(e.name), text: e.text.trim(), attrs: Object.fromEntries(Object.entries(e.attrs).map(([k, v]) => [bare(k), v])) });
  });
  assert.equal(bare(root), "package");
  const values = (name: string) => all.filter((e) => e.name === name).map((e) => e.text);
  const people = [...all.filter((e) => e.name === "creator"), ...all.filter((e) => e.name === "contributor")];
  const meta = all.filter((e) => e.name === "meta");
  const at = meta.findIndex((e) => e.attrs.name === "calibre:series");
  return {
    title: values("title")[0], description: values("description")[0], publisher: values("publisher")[0], date: values("date")[0],
    language: values("language")[0], genres: values("subject"),
    authors: people.filter((e) => e.attrs.role === "aut").map((e) => e.text), narrators: people.filter((e) => e.attrs.role === "nrt").map((e) => e.text),
    series: meta[at]?.attrs.content, index: meta[at + 1]?.attrs.name === "calibre:series_index" ? meta[at + 1]!.attrs.content : undefined,
    ids: Object.fromEntries(all.filter((e) => e.name === "identifier").map((e) => [e.attrs.scheme!.toLowerCase(), e.text])),
  };
}

test("Silo's parser finds every field it reads, and nothing for unknown ones", () => {
  const full = item({
    subtitle: "A Tidewater Novel", authors: ["Mira J. Holloway", "Jo Reed"], narrators: ["Tom Reyes", "Ivy Thorne"], seriesNo: "2.5",
    description: "First.\nSecond.", publisher: "Salt & Co", language: "English", genres: ["Fantasy", "Sea stories"], sourceId: "audible:B00ABCDEFG",
  });
  assert.deepEqual(silo(opf(full)), {
    title: "The Glass Harbor", description: "First.\nSecond.", publisher: "Salt & Co", date: "2019", language: "eng", genres: ["Fantasy", "Sea stories"],
    authors: ["Mira J. Holloway", "Jo Reed"], narrators: ["Tom Reyes", "Ivy Thorne"], series: "Tidewater", index: "2.5",
    ids: { fablarr: "7", asin: "B00ABCDEFG" },
  });
  assert.match(opf(full), /<dc:subtitle>A Tidewater Novel<\/dc:subtitle>/); // for Audiobookshelf
  const bare = opf(item({ ...book("Low Tide", { sourceId: "library" }) }));
  assert.equal(bare.match(/<dc:|<meta /g)!.length, 3, bare); // our ID, the title and the author
  const ids = (sourceId: string, kind: Item["kind"] = "ebook") => silo(opf(item({ sourceId, kind }))).ids;
  assert.equal(ids("openlibrary:/works/OL45804W").openlibrary, "OL45804W");
  assert.equal(ids("hardcover:1984")["hardcover-id"], "1984");
  assert.equal(ids("apple:123").apple, "123");
  // These belong to the recording.
  assert.deepEqual(ids("audible:B00ABCDEFG"), { fablarr: "7" });
  assert.deepEqual(silo(opf(item({ kind: "ebook" }))).narrators, []);
});

test("markup, quotes and characters XML can't hold don't break the file", () => {
  const nasty = `A "B" <i>&amp;</i> ]]> 'C' 🌊`;
  const text = opf(item({ title: `${nasty}\u0000\u0008\u000b\u001f\ufffe\ud800`, series: `${nasty}\n"x"`, authors: ["\u0001", "Jo <Reed>"], description: "-->\u0007 <!-- a\r\nb" }));
  assert.doesNotMatch(text, /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/);
  assert.ok(text.isWellFormed());
  const read = silo(text);
  assert.deepEqual([read.title, read.series, read.authors], [nasty, `${nasty} "x"`, ["Jo <Reed>"]]);
});

/** A library with one ebook that's hard linked to its download, and the switch on. */
async function library(on = true) {
  const cfg = testConfig();
  const app = new App(cfg);
  const dir = cfg.mediaDir + "/Ebooks/Mira West/North";
  const seed = cfg.mediaDir + "/Downloads/Ebooks/north.epub";
  const bin = cfg.mediaDir + "/Recycled";
  mkdirSync(dir, { recursive: true });
  mkdirSync(bin);
  writeFileSync(seed, "original");
  linkSync(seed, dir + "/north.epub");
  app.scan();
  const layout = app.connections.media(cfg);
  await app.saveLayout({ ...layout, deleteBooks: true, saveDetails: on, ebook: { ...layout.ebook, bin } });
  return { app, cfg, dir, seed, bin, id: app.store.items()[0]!.id, file: dir + "/metadata.opf" };
}
async function saveAll(app: App) {
  app.saveAllDetails();
  while (app.details!.running) await new Promise((r) => setTimeout(r, 2));
  return app.details!;
}
const titleIn = (file: string) => silo(readFileSync(file, "utf8")).title;
const leftovers = (dir: string) => readdirSync(dir).filter((n) => n.startsWith("."));

test("it's off at first, and turning it off leaves files alone", async () => {
  const { app, file, id } = await library(false);
  const url = await serveApp(app) + "/api/";
  const post = (p: string) => signedIn(url + p, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(((await (await signedIn(url + "connections")).json()) as any).layout.saveDetails, false);
  assert.equal((await post("save-details")).status, 400);
  await app.matchBook(id, book("South"));
  assert.ok(!existsSync(file));
  const layout = app.connections.media(app.cfg);
  await app.saveLayout({ ...layout, saveDetails: true });
  assert.ok(!existsSync(file)); // only the button goes through the library
  assert.equal((await post("save-details")).status, 200);
  while (app.details!.running) await new Promise((r) => setTimeout(r, 2));
  assert.equal(((await (await signedIn(url + "save-details")).json()) as any).saved, 1);
  const before = readFileSync(file, "utf8");
  await app.saveLayout({ ...layout, saveDetails: false });
  await app.matchBook(id, book("West"));
  assert.equal(readFileSync(file, "utf8"), before);
});

test("a match updates Fablarr's own file, and an unchanged one isn't written again", async () => {
  const { app, file, id, dir } = await library();
  assert.equal((await saveAll(app)).saved, 1);
  assert.equal(titleIn(file), "North");
  const stamp = identity(file);
  const again = await saveAll(app);
  assert.deepEqual([again.saved, again.failed, again.alone, identity(file)], [0, 0, 0, stamp]);
  await app.matchBook(id, book("South"));
  assert.equal(titleIn(file), "South");
  assert.deepEqual(leftovers(dir), []);
});

test("looking up missing details writes the file once there's something new", async () => {
  const { app, file, cfg } = await library();
  await assert.rejects(app.fillDetails()); // the catalogues are away
  assert.ok(!existsSync(file));
  cfg.openLibraryUrl = await serve((_req, res) => res.end(JSON.stringify({ docs: [{ key: "/works/OL1W", title: "North", author_name: ["Mira West"], first_publish_year: 2001 }] })));
  await app.fillDetails(Date.now() + 2 * 3600_000);
  assert.deepEqual([silo(readFileSync(file, "utf8")).date, silo(readFileSync(file, "utf8")).ids.openlibrary], ["2001", "OL1W"]);
});

test("a metadata file from a download, another app or a person is never changed", async () => {
  for (const how of ["hard link", "json", "other case", "symbolic link", "edited", "same length edit"]) {
    const { app, file, dir, id, cfg } = await library();
    const outside = cfg.mediaDir + "/Downloads/Ebooks/metadata.opf";
    writeFileSync(outside, "seeding");
    const before = identity(outside);
    if (how === "hard link") linkSync(outside, file);
    if (how === "symbolic link") symlinkSync(outside, file);
    if (how === "json") writeFileSync(dir + "/metadata.json", "{}");
    if (how === "other case") writeFileSync(dir + "/Metadata.OPF", "other");
    if (how.includes("edit")) {
      assert.equal((await saveAll(app)).saved, 1);
      const text = readFileSync(file, "utf8");
      writeFileSync(file, how === "edited" ? text + "<!-- mine -->" : text.replace("North", "Nurth"));
      utimesSync(file, new Date(), new Date(Date.now() + 5000));
    }
    const names = readdirSync(dir).sort();
    const contents = () => names.map((n) => readFileSync(dir + "/" + n, "utf8"));
    const was = contents();
    await app.matchBook(id, book("South"));
    const done = await saveAll(app);
    assert.deepEqual([done.saved, done.failed, done.alone, done.left[0]!.title], [0, 0, 1, "South"], how);
    assert.deepEqual([readdirSync(dir).sort(), contents()], [names, was], how);
    assert.deepEqual([identity(outside), readFileSync(outside, "utf8")], [before, "seeding"], how);
  }
});

test("replacing the file leaves a hard link to the old one as it was", async () => {
  const { app, file, id, cfg } = await library();
  await saveAll(app);
  const copy = cfg.mediaDir + "/Downloads/Ebooks/shared.opf";
  linkSync(file, copy);
  await app.matchBook(id, book("South"));
  assert.deepEqual([titleIn(copy), titleIn(file)], ["North", "South"]);
});

test("only a folder that holds one book gets a file", async () => {
  const check = async (kind: "Ebooks" | "Audiobooks", files: string[], expected: boolean) => {
    const cfg = testConfig();
    const dir = `${cfg.mediaDir}/${kind}/Mira West/North`;
    for (const f of files) {
      mkdirSync(path.dirname(dir + "/" + f), { recursive: true });
      writeFileSync(dir + "/" + f, f);
    }
    const app = new App(cfg);
    const b = app.store.addItem(kind === "Ebooks" ? "ebook" : "audiobook", book("North"), "have", dir);
    app.scan();
    await app.saveLayout({ ...app.connections.media(cfg), saveDetails: true });
    await saveAll(app);
    assert.equal(existsSync(dir + "/metadata.opf"), expected, files.join());
    assert.equal(app.store.item(b.id).status, "have");
  };
  await check("Ebooks", ["north.epub", "north.pdf", "cover.jpg"], true);
  await check("Ebooks", ["north.epub", "south.epub"], false);
  await check("Audiobooks", ["CD1/01.mp3", "CD1/02.mp3", "CD2/01.mp3"], true);
  await check("Audiobooks", ["north.m4b", "02 - South/south.m4b"], false);
  await check("Audiobooks", ["cover.jpg"], false);
});

/** Replaces a function of node:fs/promises until the test ends. */
function replace(t: TestContext, name: "open", job: typeof fs.open) {
  const mock = t.mock.method(fs, name, job);
  syncBuiltinESMExports();
  const undo = () => { mock.mock.restore(); syncBuiltinESMExports(); };
  t.after(undo);
  return undo;
}

test("a failed write keeps the import, says so, and can be tried again", async (t) => {
  const { app, cfg, qbit } = await setup();
  await app.saveLayout({ ...app.connections.media(cfg), saveDetails: true });
  const b = app.add("audiobook", book("Low Tide"));
  finish(addByHand(qbit, "a", "Low Tide Mira West M4B"), cfg.mediaDir, cfg.qbitMediaDir, ["Tide/Low Tide.m4b", "Tide/cover.jpg"]);
  const open = fs.open;
  const undo = replace(t, "open", (async (file: string, ...rest: any[]) => {
    if (rest[0] === "wx") throw Object.assign(new Error("read only"), { code: "EROFS" });
    return open(file, ...rest);
  }) as typeof open);
  await app.checkDownloads();
  const { status, path: dir } = app.store.item(b.id);
  assert.deepEqual([status, app.store.downloads()[0]!.status, app.store.downloads()[0]!.note], ["have", "imported", null]);
  assert.match(app.problems.details!, /Low Tide.*EROFS.*Save details for all books/);
  assert.deepEqual(readdirSync(dir!).sort(), ["Low Tide.m4b", "cover.jpg"]);
  undo();
  assert.equal((await saveAll(app)).saved, 1);
  assert.equal(app.problems.details, null);
  assert.equal(titleIn(dir + "/metadata.opf"), "Low Tide");
});

test("an import with its own metadata.opf keeps it, still hard linked", async () => {
  const { app, cfg, qbit } = await setup();
  await app.saveLayout({ ...app.connections.media(cfg), saveDetails: true });
  const b = app.add("audiobook", book("Low Tide"));
  finish(addByHand(qbit, "a", "Low Tide Mira West M4B"), cfg.mediaDir, cfg.qbitMediaDir, ["Tide/Low Tide.m4b", "Tide/metadata.opf"]);
  const source = cfg.mediaDir + "/Downloads/Audiobooks/Tide/metadata.opf";
  const before = [identity(source), readFileSync(source, "utf8")];
  await app.checkDownloads();
  await app.matchBook(b.id, book("High Tide"));
  await saveAll(app);
  const dir = app.store.item(b.id).path!;
  assert.deepEqual([identity(source), readFileSync(source, "utf8")], before);
  assert.equal(statSync(dir + "/metadata.opf").ino, statSync(source).ino);
});

const title = "The Glass Harbor Mira J. Holloway Tom Reyes English 2019 MP3";
test("an upgrade that started before the file was written still goes through, and the new folder gets one", async () => {
  const { app, cfg, qbit } = await setup(() => [{ title: title.replace("MP3", "M4B"), seeders: 5, file: "new.m4b" }]);
  const bin = cfg.mediaDir + "/bin";
  mkdirSync(bin);
  const layout = app.connections.media(cfg);
  layout.audiobook = { ...layout.audiobook, upgrade: true, bin };
  const b = app.add("audiobook", { ...harbor, language: "English" });
  finish(addByHand(qbit, "a", title), cfg.mediaDir, cfg.qbitMediaDir, ["old/old.mp3"]);
  await app.checkDownloads();
  const dir = app.store.item(b.id).path!;
  await app.saveLayout({ ...layout, deleteBooks: true });
  assert.ok(await app.upgrade(b.id));
  await app.saveLayout({ ...layout, deleteBooks: true, saveDetails: true });
  await saveAll(app);
  const old = readFileSync(dir + "/metadata.opf", "utf8");
  finish(qbit.torrents[1]!, cfg.mediaDir, cfg.qbitMediaDir, ["new.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(b.id).format, "m4b", app.store.downloads()[1]?.note ?? "");
  assert.deepEqual(readdirSync(dir).sort(), ["metadata.opf", "new.m4b"]);
  // Going back to the old version: its file is still known as ours, so it can be updated.
  await app.deleteBook(b.id, (await app.deleteBook(b.id))!.token, true);
  const entry = app.store.bin().find((e) => existsSync(e.file + "/old.mp3"))!;
  await app.restore(entry.id);
  assert.equal(readFileSync(dir + "/metadata.opf", "utf8"), old);
  app.store.updateBook(b.id, { ...harbor, language: "English", publisher: "Salt" });
  assert.equal((await saveAll(app)).saved, 1);
});

test("with the file there, an imported book can start an upgrade, and deleting, restoring and expiry work", async () => {
  const { app, cfg, qbit } = await setup(() => [{ title: title.replace("MP3", "M4B"), seeders: 5, file: "new.m4b" }]);
  const bin = cfg.mediaDir + "/bin";
  mkdirSync(bin);
  const layout = { ...app.connections.media(cfg), deleteBooks: true, saveDetails: true };
  layout.audiobook = { ...layout.audiobook, upgrade: true, bin };
  await app.saveLayout(layout);
  const b = app.add("audiobook", { ...harbor, language: "English" });
  finish(addByHand(qbit, "a", title), cfg.mediaDir, cfg.qbitMediaDir, ["old/old.mp3", "old/back.pdf"]);
  await app.checkDownloads();
  const dir = app.store.item(b.id).path!;
  assert.ok(existsSync(dir + "/metadata.opf"));
  // The PDF means it can only be deleted because every file is known.
  const preview = (await app.deleteBook(b.id))!;
  assert.deepEqual([preview.known, preview.count], [true, 3]);
  app.store.updateBook(b.id, { ...harbor, language: "English", publisher: "Salt" });
  await saveAll(app);
  await app.deleteBook(b.id, preview.token, false); // written since the preview, but nothing else changed
  await app.restore(app.store.bin()[0]!.id);
  assert.deepEqual(readdirSync(dir).sort(), ["back.pdf", "metadata.opf", "old.mp3"]);
  assert.ok(await app.upgrade(b.id));
  await app.ignore(app.store.downloads().find((d) => d.status === "downloading")!.hash);
  await app.deleteBook(b.id, (await app.deleteBook(b.id))!.token, false);
  await app.emptyBin(Date.now() + 60 * 86400_000);
  assert.deepEqual([readdirSync(bin), existsSync(dir)], [[], false]);
});

test("renaming takes the file along, and it's still Fablarr's", async () => {
  const { app, id, cfg } = await library();
  await saveAll(app);
  await app.matchBook(id, book("South"));
  const [preview] = await app.rename([{ id }]) as any[];
  app.store.updateBook(id, book("South", { year: 2001 }));
  assert.equal((await saveAll(app)).saved, 1); // between the preview and the click
  const [result] = await app.rename([{ id, token: preview.token }]) as any[];
  assert.equal(result?.error, undefined);
  const dir = cfg.mediaDir + "/Ebooks/Mira West/South";
  assert.deepEqual([app.store.item(id).path, readdirSync(dir).sort()], [dir, ["metadata.opf", "north.epub"]]);
  app.store.updateBook(id, book("South", { publisher: "Salt" }));
  assert.equal((await saveAll(app)).saved, 1);
  app.scan();
  assert.equal(app.store.items().length, 1);
});

test("a matched folder renamed by hand is recognised after the file or a cover is added", async () => {
  for (const change of ["file", "cover", "size from an earlier version", "earlier size, then file"]) {
    const { app, id, dir } = await library();
    if (change.includes("earlier")) {
      writeFileSync(dir + "/cover.jpg", "picture");
      app.store.updateItem(id, { size: bookFacts(dir, "ebook").all });
    }
    await app.saveLayout({ ...app.connections.media(app.cfg), saveDetails: change.includes("file") });
    await app.matchBook(id, book("South"));
    assert.equal(existsSync(dir + "/metadata.opf"), change.includes("file"));
    if (change === "cover") writeFileSync(dir + "/cover.jpg", "picture");
    renameSync(dir, dir + " renamed");
    app.scan();
    assert.deepEqual(app.store.items().map((i) => [i.id, i.title, i.status, i.path]), [[id, "South", "have", dir + " renamed"]], change);
  }
});

test("a restart at any point of a write leaves no temporary file, and the file is still Fablarr's", async () => {
  for (const first of [true, false]) for (const stage of ["planned", "half", "written", "swapped"]) {
    const { app, cfg, id, file, dir } = await library();
    if (!first) await saveAll(app);
    app.store.close();
    const { status, stderr } = spawnSync(process.execPath, [import.meta.dirname + "/stop-opf.ts", JSON.stringify([cfg, id, stage])], { encoding: "utf8" });
    assert.equal(status, 42, stage + " wasn't reached. " + stderr);
    assert.equal(leftovers(dir).length, stage === "half" || stage === "written" ? 1 : 0, stage);
    const again = new App(cfg);
    assert.deepEqual([leftovers(dir), again.store.opfPlan()], [[], undefined], stage);
    assert.equal(existsSync(file) && titleIn(file), stage === "swapped" ? "South" : first ? false : "North", stage);
    assert.ok((await again.deleteBook(id))!.token, stage);
    const done = await saveAll(again);
    assert.deepEqual([done.failed, done.alone, titleIn(file)], [0, 0, "South"], stage);
    again.store.close();
  }
});

test("a plan is kept while its disk is away", async () => {
  const { app, cfg, dir, id } = await library();
  const temp = dir + "/.fablarr-" + "0".repeat(8) + "-0000-4000-8000-" + "0".repeat(12);
  writeFileSync(temp, "half");
  app.store.saveOpfPlan({ itemId: id, library: cfg.mediaDir + "/Ebooks", dir, temp, text: "x", before: null });
  app.store.close();
  renameSync(cfg.mediaDir + "/Ebooks", cfg.mediaDir + "/away");
  mkdirSync(cfg.mediaDir + "/Ebooks");
  const away = new App(cfg);
  assert.ok(away.store.opfPlan());
  away.store.close();
  renameSync(cfg.mediaDir + "/Ebooks", cfg.mediaDir + "/empty");
  renameSync(cfg.mediaDir + "/away", cfg.mediaDir + "/Ebooks");
  const back = new App(cfg);
  assert.deepEqual([back.store.opfPlan(), leftovers(dir)], [undefined, []]);
});

test("a click doesn't wait for the whole library", async () => {
  const cfg = testConfig();
  const app = new App(cfg);
  for (let i = 0; i < 40; i++) {
    const dir = `${cfg.mediaDir}/Ebooks/Mira West/Book ${i}`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(dir + "/b.epub", "x");
  }
  app.scan();
  await app.saveLayout({ ...app.connections.media(cfg), saveDetails: true });
  app.saveAllDetails();
  app.saveAllDetails(); // a second click changes nothing
  assert.equal(app.details!.total, 40);
  await app.matchBook(app.store.items()[39]!.id, book("South"));
  assert.ok(app.details!.running && app.details!.done < 10);
  while (app.details!.running) await new Promise((r) => setTimeout(r, 2));
  assert.deepEqual([app.details!.done, app.details!.saved + 1], [40, 40]);
});

test("two books' files with the same size and times don't get mixed up", async () => {
  const { app } = await library();
  const { store } = app;
  store.rememberOpf(1, "5/5/100", null);
  store.rememberOpf(2, "5/5/100", null);
  const known = (stamp: string) => [1, 2].map((id) => store.knownFile(id, "metadata.opf", stamp));
  assert.deepEqual(known("5/5/100"), [true, true]);
  store.rememberOpf(1, "6/6/100", "5/5/100");
  assert.deepEqual([known("5/5/100"), known("6/6/100")], [[false, true], [true, false]]);
  assert.ok(store.wroteOpf("5/5/100") && store.wroteOpf("6/6/100") && !store.wroteOpf("5/5/10") && !store.wroteOpf("5/5/1000"));
});

test("an unfinished write in a library that has moved doesn't stop later ones", async () => {
  for (const old of ["gone", "empty"]) {
    const { app, cfg, dir, id } = await library();
    const from = cfg.mediaDir + "/Ebooks", to = cfg.mediaDir + "/Books";
    app.store.saveOpfPlan({ itemId: id, library: from, dir, temp: dir + "/.fablarr-gone", text: "x", before: null });
    renameSync(from, to);
    if (old === "empty") mkdirSync(from);
    const layout = app.connections.media(cfg);
    await app.saveLayout({ ...layout, ebook: { ...layout.ebook, library: to } });
    const done = await saveAll(app);
    assert.deepEqual([done.failed, done.saved, app.store.opfPlan()], [0, 1, undefined], old);
  }
});

test("removing a book while its file is being written leaves no warning", async (t) => {
  const { app, dir, id } = await library();
  const open = fs.open;
  const undo = replace(t, "open", (async (file: string, ...rest: any[]) => {
    if (rest[0] === "wx") app.store.removeItem(id);
    return open(file, ...rest);
  }) as typeof open);
  await app.matchBook(id, book("South"));
  undo();
  assert.deepEqual([app.problems.details, readdirSync(dir)], [null, ["north.epub"]]);
});
