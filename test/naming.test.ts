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
  assert.throws(() => renameBook(cfg, app.store, id), /links/);
  mkdirSync(preview.target);
  assert.throws(() => renameBook(cfg, app.store, id), /already exists/);
  assert.equal(readFileSync(dir + "/a.epub", "utf8"), "first");
  assert.equal(readFileSync(dir + "/b.epub", "utf8"), "second");
});
