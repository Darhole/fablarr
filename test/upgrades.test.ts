import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { identity } from "../src/transfer.ts";
import { finish } from "./fakes.ts";
import { harbor, setup, book } from "./setup.ts";
import { improvement } from "../src/upgrades.ts";
import { ownBook } from "../src/recycle.ts";

const title = "The Glass Harbor Mira J. Holloway Tom Reyes English 2019 M4B";
async function library(original = title.replace("M4B", "MP3")) {
  const ctx = await setup(() => [{ title, seeders: 5, file: "new.m4b" }]);
  const { app, cfg } = ctx;
  const dir = cfg.mediaDir + "/Audiobooks/Mira J. Holloway/The Glass Harbor";
  const bin = cfg.mediaDir + "/bin";
  mkdirSync(dir, { recursive: true });
  mkdirSync(bin);
  writeFileSync(dir + "/original.mp3", "old");
  const b = app.store.addItem("audiobook", { ...harbor, language: "English" }, "have", dir);
  app.scan();
  const item = app.store.item(b.id);
  if (original) {
    const from = dir + "/original.mp3";
    const files = [{ from, name: "original.mp3", source: identity(from), destination: identity(from) }];
    app.store.rememberFiles(item.id, files, original);
  }
  const layout = app.connections.media(cfg);
  layout.audiobook = { ...layout.audiobook, upgrade: true, bin };
  return { ...ctx, dir, bin, item, layout };
}

test("upgrades require a better format, clear edition, language and narrator", async () => {
  const { item } = await library();
  assert.equal(improvement(item, title, {})?.format, "m4b");
  for (const bad of ["MP3", "FLAC", "M4B MP3", "M4B German", "M4B Abridged", "M4B Part 1", "M4B Full Cast"])
    assert.ok(!improvement(item, title.replace("M4B", bad), {}), bad);
  for (const missing of ["Tom Reyes", "English", "2019"]) assert.ok(!improvement(item, title.replace(missing, ""), {}));
  assert.ok(!improvement(item, title.replace("2019", "2020"), {}));
});

test("the library and requests stay available while a verified upgrade replaces only the book folder", async () => {
  const { app, cfg, item, dir, layout, qbit, prowlarr } = await library();
  await assert.rejects(app.upgrade(item.id), /eligible/);
  await app.saveLayout(layout);
  await app.autoSearch();
  assert.equal(prowlarr.searches.length, 0);
  app.store.seePerson("person", "Jo", false);
  app.store.addAsk({ person: "person", kind: item.kind, itemId: item.id, book: harbor, key: "k", status: "approved", added: true, counts: true });
  app.store.newlyReady();
  assert.ok(await app.upgrade(item.id));
  assert.equal(app.store.item(item.id).status, "have");
  assert.equal(app.store.asks()[0]?.itemStatus, "have");
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["new.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).format, "m4b", app.store.downloads()[0]?.note ?? "");
  assert.ok(existsSync(dir + "/new.m4b"));
  assert.equal(readFileSync(app.store.bin()[0]!.file + "/original.mp3", "utf8"), "old");
  assert.deepEqual(app.store.newlyReady(), []);
  assert.equal(app.store.asks()[0]?.itemStatus, "have");
  await assert.rejects(app.upgrade(item.id), /eligible/);
});

test("an incorrect format or a bin going away leaves the old book in place", async () => {
  for (const failure of ["bin", "format", "disabled"]) {
    const { app, cfg, item, dir, layout, qbit, bin } = await library();
    await app.saveLayout(layout);
    assert.ok(await app.upgrade(item.id));
    finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, [failure === "format" ? "new.mp3" : "new.m4b"]);
    if (failure === "bin") renameSync(bin, bin + "-gone");
    if (failure === "disabled") await app.saveLayout({ ...layout, audiobook: { ...layout.audiobook, upgrade: false } });
    await app.checkDownloads();
    assert.equal(app.store.item(item.id).status, "have");
    assert.equal(readFileSync(dir + "/original.mp3", "utf8"), "old");
    assert.equal(app.store.bin().length, 0);
    assert.equal(app.store.downloads()[0]?.status, "attention");
  }
});

test("wanted comes first and a library book is checked at most once a week", async () => {
  const { app, item, layout, settings, prowlarr } = await library();
  await app.saveLayout(layout);
  settings({ autoSearch: true });
  const wanted = app.add("ebook", book("Other"));
  await app.autoSearch();
  assert.ok(app.store.item(wanted.id).lastSearch);
  assert.equal(app.store.item(item.id).lastSearch, null);
  app.store.removeItem(wanted.id);
  app.store.updateItem(item.id, { lastSearch: Date.now() });
  const count = prowlarr.searches.length;
  await app.autoSearch(Date.now() + 6 * 86400000);
  assert.equal(prowlarr.searches.length, count);
  await app.autoSearch(Date.now() + 8 * 86400000);
  assert.ok(prowlarr.searches.length > count);
});

test("a restart before, between or after the two renames restores the original", async () => {
  for (const step of [-1, 0, 1, 2]) {
    const { app, cfg, item, dir, layout, bin } = await library();
    await app.saveLayout(layout);
    const stage = dir + "-stage";
    mkdirSync(stage);
    writeFileSync(stage + "/new.m4b", "new");
    const old = ownBook(cfg, app.store, item);
    const replacement = ownBook(cfg, app.store, { ...item, path: stage });
    app.store.saveMoves([{ kind: item.kind, from: dir, to: bin + "/old", stamp: old.stamp },
      { kind: item.kind, from: stage, to: dir, stamp: replacement.stamp }]);
    if (step === -1) renameSync(stage, stage + "-gone");
    if (step > 0) renameSync(dir, bin + "/old");
    if (step > 1) renameSync(stage, dir);
    app.store.close();
    const again = new App(cfg);
    assert.deepEqual(again.store.moves(), []);
    assert.equal(readFileSync(dir + "/original.mp3", "utf8"), "old");
    if (step >= 0) assert.equal(readFileSync(stage + "/new.m4b", "utf8"), "new");
    again.store.close();
  }
});

test("a naming change during download keeps the old path, and a full database rolls back both moves", async t => {
  for (const full of [false, true]) {
    const { app, cfg, item, dir, layout, qbit } = await library();
    await app.saveLayout(layout);
    assert.ok(await app.upgrade(item.id));
    await app.saveLayout({ ...layout, audiobook: { ...layout.audiobook, naming: "custom", pattern: "{Format}/{Author}/{Title}" } });
    if (full) t.mock.method(app.store, "rememberFiles", () => { throw new Error("database full"); });
    finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["new.m4b"]);
    await app.checkDownloads();
    app.scan();
    assert.equal(app.store.items().length, 1);
    assert.equal(app.store.item(item.id).path, dir);
    assert.equal(app.store.bin().length, full ? 0 : 1);
    assert.equal(existsSync(dir + "/original.mp3"), full);
    assert.equal(existsSync(dir + "/new.m4b"), !full);
    assert.deepEqual(app.store.moves(), []);
  }
});

test("the selected stopping format can leave a lower priority version in place", async () => {
  const { app, layout, item, prowlarr } = await library();
  layout.audiobook.cutoff = "mp3";
  await app.saveLayout(layout);
  await assert.rejects(app.upgrade(item.id), /eligible/);
  assert.equal(prowlarr.searches.length, 0);
});

test("all new features off leaves the library, client and search untouched", async () => {
  const { app, item, dir, qbit, prowlarr } = await library();
  const { addByHand } = await import("./setup.ts");
  const job = addByHand(qbit, "e", "Other");
  job.state = "error";
  await app.autoSearch();
  await app.checkDownloads();
  await app.emptyBin(Infinity);
  await assert.rejects(app.deleteBook(item.id), /off/);
  await assert.rejects(app.upgrade(item.id), /eligible/);
  await assert.rejects(app.blockAndRetry(job.hash));
  assert.equal(app.store.blocks().length, 0);
  assert.equal(app.store.bin().length, 0);
  assert.equal(prowlarr.searches.length, 0);
  assert.equal(qbit.torrents.length, 1);
  assert.equal(readFileSync(dir + "/original.mp3", "utf8"), "old");
});

test("scans, a different narrator and unverified imports cannot authorize a replacement", async () => {
  for (const old of ["", "MP3", title.replace("M4B", "MP3").replace("Tom Reyes", "Ava North")]) {
    const { app, layout, item, prowlarr } = await library(old);
    await app.saveLayout(layout);
    await assert.rejects(app.upgrade(item.id), /eligible/);
    assert.equal(prowlarr.searches.length, 0);
  }
});

test("an upgrade swaps cleanup receipts only when the import commits", async () => {
  const { app, cfg, layout, item, qbit } = await library();
  await app.saveLayout(layout);
  const hash = "d".repeat(40);
  app.store.saveDownload({ hash, name: "old", kind: item.kind, status: "imported", itemId: item.id, note: null, progress: 1 });
  app.store.saveSent(hash, { client: "qBittorrent", url: cfg.qbit.url, tag: "", rules: app.store.rules(),
    receipt: { itemId: item.id, path: "old", files: [] } });
  await app.upgrade(item.id);
  assert.ok(app.store.sent(hash)?.receipt);
  const job = qbit.torrents[0]!;
  finish(job, cfg.mediaDir, cfg.qbitMediaDir, ["new.m4b"]);
  await app.checkDownloads();
  assert.ok(!app.store.sent(hash)?.receipt);
  assert.equal(app.store.sent(job.hash)?.receipt?.files.length, 1);
  assert.equal(app.store.edition(item.id), title);
});

test("failed upgrades wait for the normal schedule", async () => {
  const { app, layout, item, qbit, settings, prowlarr } = await library();
  await app.saveLayout(layout);
  settings({ retryTorrent: true, autoSearch: true });
  await app.upgrade(item.id);
  const before = prowlarr.searches.length;
  qbit.torrents[0]!.state = "error";
  await app.checkDownloads();
  assert.equal(app.store.blocks().length, 1);
  assert.equal(prowlarr.searches.length, before);
});

test("a manual match keeps the download linked but stops an old upgrade replacing the book", async () => {
  const { app, cfg, item, dir, layout, qbit } = await library();
  await app.saveLayout(layout);
  assert.ok(await app.upgrade(item.id));
  await app.matchBook(item.id, { ...harbor, language: "English", sourceId: "another recording" });
  await assert.rejects(app.upgrade(item.id), /eligible/);
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["new.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.downloads()[0]?.itemId, item.id);
  assert.equal(app.store.downloads()[0]?.status, "attention");
  assert.equal(readFileSync(dir + "/original.mp3", "utf8"), "old");
  assert.equal(app.store.bin().length, 0);
});

test("restoring the copy from before an upgrade keeps the later catalogue correction", async () => {
  const { app, cfg, item, dir, layout, qbit } = await library();
  await app.saveLayout({ ...layout, deleteBooks: true });
  assert.ok(await app.upgrade(item.id));
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["new.m4b"]);
  await app.checkDownloads();
  const original = app.store.bin()[0]!;
  await app.matchBook(item.id, book("South"));
  const preview = (await app.deleteBook(item.id))!;
  await app.deleteBook(item.id, preview.token, true);
  await app.restore(original.id);
  assert.equal(readFileSync(dir + "/original.mp3", "utf8"), "old");
  assert.deepEqual(app.store.items().map(b => [b.id, b.title, b.status]), [[item.id, "South", "have"]]);
});
