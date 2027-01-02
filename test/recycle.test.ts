import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { binFolder } from "../src/recycle.ts";
import { testConfig } from "./fakes.ts";
import { book, serveApp, signedIn } from "./setup.ts";

export async function library() {
  const cfg = testConfig();
  const app = new App(cfg);
  const dir = cfg.mediaDir + "/Ebooks/Mira West/North";
  const source = cfg.mediaDir + "/Downloads/Ebooks/seed.pdf";
  const bin = cfg.mediaDir + "/Recycled";
  mkdirSync(dir, { recursive: true });
  mkdirSync(bin);
  writeFileSync(source, "original");
  linkSync(source, dir + "/book.pdf");
  app.scan();
  const item = app.store.items()[0]!;
  const layout = app.connections.media(cfg);
  layout.ebook.bin = bin;
  layout.deleteBooks = true;
  return { app, cfg, dir, item, source, bin, layout };
}

test("off by default in the page and API, and missing or overlapping bins cannot delete", async () => {
  const { app, item, dir, layout, bin } = await library();
  const url = await serveApp(app) + "/api/items/" + item.id;
  assert.equal(((await (await signedIn(url)).json()) as any).deleteBooks, false);
  assert.equal((await signedIn(url + "/delete-files", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 400);
  for (const bad of [bin + "/missing", dir, layout.audiobook.downloads, "/elsewhere"]) {
    await assert.rejects(app.saveLayout({ ...layout, ebook: { ...layout.ebook, bin: bad } }));
  }
  await app.saveLayout(layout);
  const before = (await app.deleteBook(item.id))!;
  assert.equal(before.count, 1);
  assert.equal(before.size, 8);
  renameSync(bin, bin + "-away");
  await assert.rejects(app.deleteBook(item.id, before.token, false));
  assert.ok(existsSync(dir));
});

test("delete to Wanted pauses searches, leaves seeding intact and restores to the original path", async () => {
  const { app, item, dir, source, layout } = await library();
  await app.saveLayout(layout);
  const { token } = (await app.deleteBook(item.id))!;
  await app.deleteBook(item.id, token, true);
  app.scan();
  assert.equal(app.store.item(item.id).status, "wanted");
  app.store.forgetOldReleases();
  app.store.checkProwlarr("changed");
  assert.equal(app.store.item(item.id).lastSearch, -1);
  assert.equal(statSync(source).nlink, 2);
  const entry = app.store.bin()[0]!;
  await app.saveLayout({ ...layout, ebook: { ...layout.ebook, naming: "author-title" } });
  mkdirSync(dir);
  await assert.rejects(app.restore(entry.id), /already exists/);
  renameSync(dir, dir + "-empty");
  await app.restore(entry.id);
  assert.equal(app.store.item(item.id).path, dir);
  assert.equal(readFileSync(dir + "/book.pdf", "utf8"), "original");
  assert.equal(app.store.bin().length, 0);
});

test("a changed folder, a second book, an author and a symbolic link all stop recycling", async () => {
  for (const bad of ["second.epub", "other folder", "link", "author", "library", "changed"]) {
    const { app, layout, dir, source, item } = await library();
    await app.saveLayout(layout);
    const { token } = (await app.deleteBook(item.id))!;
    if (bad === "link") symlinkSync(source, dir + "/cover.jpg");
    if (bad === "other folder") mkdirSync(dir + "/Second");
    if (bad === "second.epub") writeFileSync(dir + "/" + bad, "second");
    if (bad === "author" || bad === "library") app.store.updateItem(item.id, { path: layout.ebook.library + (bad === "author" ? "/Mira West" : "") });
    if (bad === "changed") writeFileSync(dir + "/cover.jpg", "new");
    await assert.rejects(app.deleteBook(item.id, token, false));
    assert.ok(existsSync(dir));
    assert.equal(app.store.bin().length, 0);
  }
});

test("expiry touches only an unchanged recorded folder, never a redirected bin or an unrelated entry", async () => {
  const { app, layout, bin, source, item } = await library();
  layout.ebook.days = 0;
  await app.saveLayout(layout);
  await app.deleteBook(item.id, (await app.deleteBook(item.id))!.token, false);
  const entry = app.store.bin()[0]!;
  assert.equal(app.store.itemIfThere(item.id), null);
  writeFileSync(bin + "/unrelated", "keep");
  await app.emptyBin(Infinity);
  assert.ok(existsSync(entry.file));
  layout.ebook.days = 30;
  await app.saveLayout(layout);
  await app.emptyBin(entry.at + 1000);
  assert.ok(existsSync(entry.file));
  renameSync(entry.file, entry.file + "-old");
  symlinkSync(entry.file + "-old", entry.file);
  await assert.rejects(app.emptyBin(Infinity));
  renameSync(entry.file, entry.file + "-link");
  renameSync(entry.file + "-old", entry.file);
  await app.emptyBin(Infinity);
  assert.deepEqual(readdirSync(bin).sort(), [entry.id + "-link", "unrelated"]);
  assert.equal(readFileSync(source, "utf8"), "original");
});

test("a database failure and a restart after the folder move both put the book back", async t => {
  const { app, cfg, layout, dir, bin, item } = await library();
  await app.saveLayout(layout);
  const { token, stamp } = (await app.deleteBook(item.id))!;
  t.mock.method(app.store, "recycle", () => { throw new Error("full disk"); });
  await assert.rejects(app.deleteBook(item.id, token, false), /full disk/);
  assert.ok(existsSync(dir));
  assert.equal(binFolder(cfg, item.kind), bin);
  app.store.saveMoves([{ from: dir, to: bin + "/interrupted", kind: item.kind, stamp }]);
  renameSync(dir, bin + "/interrupted");
  app.store.close();
  const again = new App(cfg);
  assert.ok(existsSync(dir));
  assert.deepEqual(again.store.moves(), []);
  again.store.close();
});

test("a bin on another filesystem is refused before moving anything", async t => {
  const { app, layout, bin, dir } = await library();
  const fs = (await import("node:fs")).default;
  const { syncBuiltinESMExports } = await import("node:module");
  const stat = fs.lstatSync;
  const mock = t.mock.method(fs, "lstatSync", (file: string, options: object) => {
    const s = stat(file, options);
    if (file === bin) s.dev++;
    return s;
  });
  syncBuiltinESMExports();
  try { await assert.rejects(app.saveLayout(layout), /library disk/); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.ok(existsSync(dir));
});

test("leaving the list and restoring keeps the book identity and does not touch the hard-linked download", async () => {
  const { app, layout, item, dir, source } = await library();
  await app.saveLayout(layout);
  await app.deleteBook(item.id, (await app.deleteBook(item.id))!.token, false);
  assert.equal(app.store.itemIfThere(item.id), null);
  await app.restore(app.store.bin()[0]!.id);
  app.scan();
  assert.equal(app.store.item(item.id).path, dir);
  assert.equal(statSync(source).ino, statSync(dir + "/book.pdf").ino);
});

test("looking at the bin in Finder doesn't stop a restore or its expiry", async () => {
  const { app, item, dir, layout } = await library();
  await app.saveLayout(layout);
  await app.deleteBook(item.id, (await app.deleteBook(item.id))!.token, false);
  const [entry] = app.store.bin();
  writeFileSync(entry!.file + "/.DS_Store", "view");
  await app.restore(entry!.id);
  assert.ok(existsSync(dir + "/book.pdf"));
  const again = app.store.items()[0]!;
  await app.deleteBook(again.id, (await app.deleteBook(again.id))!.token, false);
  const file = app.store.bin()[0]!.file;
  writeFileSync(file + "/.DS_Store", "another view");
  await app.emptyBin(Date.now() + 31 * 86400000);
  assert.ok(!existsSync(file));
});

test("expiry resumes a partial deletion, skips a changed entry and forgets missing folders", async t => {
  const { app, layout, item, dir, bin } = await library();
  await app.saveLayout(layout);
  writeFileSync(dir + "/cover.jpg", "a");
  await app.deleteBook(item.id, (await app.deleteBook(item.id))!.token, false);
  const first = app.store.bin()[0]!;
  const save = app.store.recycle.bind(app.store);
  const mock = t.mock.method(app.store, "recycle", (entry: typeof first) => {
    save(entry);
    if (entry.expiring && !entry.problem) throw new Error("interrupted");
  });
  await assert.rejects(app.emptyBin(Infinity), /interrupted/);
  mock.mock.restore();
  renameSync(first.file + "/cover.jpg", bin + "/saved");
  const id = first.id.slice(0, 11) + crypto.randomUUID();
  const bad = { ...first, id, file: bin + "/" + id };
  mkdirSync(bad.file);
  writeFileSync(bad.file + "/book.pdf", "other");
  save(bad);
  await assert.rejects(app.emptyBin(Infinity), /North/);
  assert.ok(!existsSync(first.file));
  assert.ok(app.store.bin()[0]!.problem);
  renameSync(bad.file, bad.file + "-away");
  await app.emptyBin(Infinity);
  assert.deepEqual(app.store.bin(), []);
});

test("a second saved path to the same directory prevents deletion", async () => {
  const { app, layout, item, dir } = await library();
  await app.saveLayout(layout);
  symlinkSync(dir, dir + "-alias");
  app.store.addItem("ebook", { ...item, title: "Other", sourceId: "other" }, "have", dir + "-alias");
  await assert.rejects(app.deleteBook(item.id), /Another book/);
});

test("a warning about the bin goes once the bin is back", async () => {
  const { app, item, layout, bin } = await library();
  await app.saveLayout(layout);
  await app.deleteBook(item.id, (await app.deleteBook(item.id))!.token, false);
  renameSync(bin, bin + "-away");
  await assert.rejects(app.emptyBin());
  assert.ok(app.store.bin()[0]!.problem);
  renameSync(bin + "-away", bin);
  await app.emptyBin();
  assert.deepEqual([app.store.bin()[0]!.problem, app.problems.bin], [undefined, null]);
});

test("another copy with a series prefix does not prevent restoring the original", async () => {
  const { app, item, layout, dir } = await library();
  await app.saveLayout(layout);
  const original = { ...item, series: "Compass", seriesNo: "1", seriesId: "test:1" };
  app.store.updateBook(item.id, original);
  const { token } = (await app.deleteBook(item.id))!;
  await app.deleteBook(item.id, token, false);
  app.store.addItem("ebook", { ...original, title: "Compass: North" }, "have", null);
  await app.restore(app.store.bin()[0]!.id);
  assert.equal(readFileSync(dir + "/book.pdf", "utf8"), "original");
  assert.equal(app.store.items().length, 2);
});

test("matching keeps the original folder check and invalidates an old delete preview", async () => {
  const { app, item, dir, layout, source } = await library();
  await app.saveLayout(layout);
  const before = (await app.deleteBook(item.id))!;
  await app.matchBook(item.id, book("South", { sourceId: "test:2" }));
  await assert.rejects(app.deleteBook(item.id, before.token, false));
  assert.equal(statSync(dir + "/book.pdf").ino, statSync(source).ino);
  const preview = (await app.deleteBook(item.id))!;
  await app.deleteBook(item.id, preview.token, false);
  await app.restore(app.store.bin()[0]!.id);
  app.scan();
  assert.deepEqual(app.store.items().map(b => [b.id, b.title, b.path]), [[item.id, "South", dir]]);
  assert.equal(readFileSync(dir + "/book.pdf", "utf8"), "original");
});

test("matching to the folder's name cannot make an unverified folder safe to delete", async () => {
  const { app, item, layout } = await library();
  await app.saveLayout(layout);
  app.store.updateBook(item.id, book("South"));
  await assert.rejects(app.deleteBook(item.id), /can't be sure this folder holds only this book/);
  await app.matchBook(item.id, book("North"));
  await assert.rejects(app.deleteBook(item.id), /can't be sure this folder holds only this book/);
});
