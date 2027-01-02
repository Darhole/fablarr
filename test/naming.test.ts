import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { examples, patterns, render } from "../src/naming.ts";
import { renameBook } from "../src/rename.ts";
import { finish } from "./fakes.ts";
import { addByHand, book, harbor, setup } from "./setup.ts";

test("empty groups disappear, token values cannot add folders and ambiguous patterns fail", () => {
  const b = { ...book("A/B", { authors: ["../Outside"], publisher: "Press", language: "English" }), kind: "ebook" as const };
  assert.deepEqual(render("{Author}/{Series}/{SeriesNo} - {Title} ({Year}) [{Narrator}] - {Publisher} - {Language}", b),
    ["- Outside", "A - B - Press - English"]);
  assert.deepEqual(examples({ naming: "custom", rename: true }, "audiobook"),
    ["Mira West/Tides/02 - High Tide (2024)/High Tide - 01.mp3", "Mira West/North Wind/North Wind.mp3"]);
  for (const pattern of ["{Author}", "{Title}", "{Author}/../{Title}", "/{Author}/{Title}", "{Author}/{Part}/{Title}", "{Author}/{Title}/{Year}"])
    assert.throws(() => patterns({ pattern }));
  assert.throws(() => patterns({ filePattern: "../{Title}" }));
});

test("renaming keeps numeric track order, disc folders, covers, extensions and seeding", async () => {
  const { app, cfg, qbit } = await setup();
  const layout = app.connections.media(cfg);
  layout.audiobook = { ...layout.audiobook, naming: "custom", pattern: "{Format}/{Author}/{Series}/{SeriesNo} - {Title}", rename: true };
  await app.saveLayout(layout);
  const { id } = app.add("audiobook", harbor);
  const t = addByHand(qbit, "a", "Mira J. Holloway - Tidewater 02 - The Glass Harbor");
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["Disc 2/01.MP3", "Disc 1/10.mp3", "Disc 1/2.mp3", "cover.jpg"]);
  await app.checkDownloads();
  const old = app.store.item(id).path!;
  assert.ok(old.endsWith("/MP3/Mira J. Holloway/Tidewater/02 - The Glass Harbor"));
  assert.ok(existsSync(old + "/cover.jpg"));
  assert.equal(readFileSync(old + "/Disc 1/The Glass Harbor - 01.mp3", "utf8"), "made up: Disc 1/2.mp3");
  const source = cfg.mediaDir + "/Downloads/Audiobooks/Disc 2/01.MP3";
  assert.equal(statSync(source).ino, statSync(old + "/Disc 2/The Glass Harbor - 03.MP3").ino);
  await app.saveLayout({ ...layout, audiobook: { ...layout.audiobook, naming: "title", filePattern: "{Part} {Title}" } });
  assert.equal(app.store.items().length, 1);
  const preview = renameBook(cfg, app.store, id)!;
  assert.equal(preview.old, old);
  assert.ok(existsSync(old));
  renameBook(cfg, app.store, id, preview.token);
  assert.ok(!existsSync(old));
  assert.equal(statSync(source).ino, statSync(preview.target + "/Disc 2/03 The Glass Harbor.MP3").ino);
  app.scan();
  assert.deepEqual(app.store.items().map(i => i.path), [preview.target]);
});

test("rename refuses a stale preview, linked folder or occupied target without changing a file", async () => {
  const { app, cfg } = await setup();
  const dir = cfg.mediaDir + "/Ebooks/Mira West/North";
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + "/a.epub", "first");
  app.scan();
  const id = app.store.items()[0]!.id;
  const layout = app.connections.media(cfg);
  layout.ebook = { ...layout.ebook, naming: "author-title", rename: true };
  await app.saveLayout(layout);
  const preview = renameBook(cfg, app.store, id)!;
  writeFileSync(dir + "/b.epub", "second");
  assert.throws(() => renameBook(cfg, app.store, id, preview.token), /Preview/);
  symlinkSync(cfg.mediaDir, dir + "/outside");
  assert.throws(() => renameBook(cfg, app.store, id), /folder, hidden file or link|Use real folders/);
  mkdirSync(preview.target);
  assert.throws(() => renameBook(cfg, app.store, id), /already exists/);
  assert.equal(readFileSync(dir + "/a.epub", "utf8"), "first");
  assert.equal(readFileSync(dir + "/b.epub", "utf8"), "second");
});

test("a failed database write rolls back every name, and reopening undoes an interrupted rename", async () => {
  const { app, cfg } = await setup();
  const { renameSync } = await import("node:fs");
  const { identity } = await import("../src/transfer.ts");
  const { App } = await import("../src/app.ts");
  const old = cfg.mediaDir + "/Audiobooks/Mira West/North";
  mkdirSync(old, { recursive: true });
  for (const n of ["1", "2"]) writeFileSync(old + "/" + n + ".mp3", n);
  app.scan();
  const id = app.store.items()[0]!.id;
  const layout = app.connections.media(cfg);
  layout.audiobook = { ...layout.audiobook, rename: true, naming: "author-title" };
  await app.saveLayout(layout);
  const { target, token } = renameBook(cfg, app.store, id)!;
  app.store.renameFiles = () => { throw new Error("disk full"); };
  assert.throws(() => renameBook(cfg, app.store, id, token), /disk full/);
  assert.equal(readFileSync(old + "/2.mp3", "utf8"), "2");
  assert.ok(!existsSync(target));
  const { birthtimeMs } = statSync(old);
  const changes = [{ from: "1.mp3", to: "North.mp3", temp: ".tmp", identity: identity(old + "/1.mp3") }];
  app.store.saveRename({ id, old, target, changes, staged: true, created: birthtimeMs });
  renameSync(old + "/1.mp3", old + "/North.mp3");
  renameSync(old, target);
  app.store.close();
  const next = new App(cfg);
  next.scan();
  assert.equal(next.store.pendingRename(), undefined);
  assert.equal(readFileSync(old + "/1.mp3", "utf8"), "1");
  assert.equal(next.store.items().length, 1);
  next.store.close();
});

test("mixed disc names sort numerically and optional groups lose empty separators", async () => {
  const { fileNames } = await import("../src/naming.ts");
  const files = [{ to: "CD2/b.mp3" }, { to: "Disc 1/a.mp3" }];
  fileNames(files, { ...harbor, kind: "audiobook" }, "{Title} ({Subtitle} - {Series}) [{Part} - {Publisher}]");
  assert.equal(files[0]!.to, "CD2/The Glass Harbor (Tidewater) [02].mp3");
});

test("custom targets use the disk spelling and cannot nest another book on import or rename", async () => {
  const { app, cfg } = await setup();
  const { importBook, targetDir, scanLibrary } = await import("../src/importer.ts");
  const layout = app.connections.media(cfg);
  const author = layout.ebook.library + "/MIRA WEST";
  const old = author + "/North";
  mkdirSync(old, { recursive: true });
  writeFileSync(old + "/book.epub", "a");
  const item = app.store.addItem("ebook", book("Next", { series: "North" }), "have", old);
  layout.ebook = { ...layout.ebook, naming: "custom", pattern: "{Author}/{Series}/More/{Title}" };
  await app.saveLayout(layout);
  assert.equal(targetDir(cfg, item), old + "/More/Next");
  assert.throws(() => renameBook(cfg, app.store, item.id), /inside|Another/);
  writeFileSync(layout.ebook.downloads + "/x.epub", "x");
  await assert.rejects(importBook(item, cfg.qbitMediaDir + "/Downloads/Ebooks", [{ name: "x.epub", wanted: true, size: 1 }], cfg), /Another/);
  symlinkSync(old, author + "/Alias");
  assert.deepEqual(scanLibrary(cfg, "ebook", new Set([author + "/Alias"])), []);
});

test("default hard links allow aliases inside their root while moves refuse them", async () => {
  const { cfg, app } = await setup();
  const { importBook } = await import("../src/importer.ts");
  const layout = app.connections.media(cfg);
  const { library, downloads } = layout.ebook;
  const remote = cfg.qbitMediaDir + "/Downloads/Ebooks";
  mkdirSync(library + "/Actual");
  symlinkSync(library + "/Actual", library + "/Mira West");
  mkdirSync(downloads + "/Actual");
  symlinkSync(downloads + "/Actual", downloads + "/Alias");
  writeFileSync(downloads + "/Actual/a.epub", "a");
  const files = [{ name: "Alias/a.epub", wanted: true, size: 1 }];
  const b = { ...book("North"), kind: "ebook" as const };
  await importBook(b, remote, files, cfg);
  assert.equal(statSync(downloads + "/Actual/a.epub").nlink, 2);
  cfg.layout = { ...layout, usenet: "move" };
  await assert.rejects(importBook({ ...b, title: "South" }, remote, files, cfg, false, "usenet"));
});

test("matching timestamps and sizes cannot merge import records or rename both tracks", async () => {
  const { app } = await setup();
  const item = app.store.addItem("audiobook", harbor, "have", "/library/book");
  const files = ["a", "b"].map(name => ({ name, from: "/downloads/" + name, source: "1/2/3", destination: "4/5/6" }));
  app.store.rememberFiles(item.id, files, "book");
  app.store.renameFiles(item.id, [{ from: "a", to: "b", identity: "4/5/6" }, { from: "b", to: "a", identity: "4/5/6" }]);
  assert.deepEqual(files.map(f => app.store.importedFile(f.from, f.source)?.name), ["b", "a"]);
});
