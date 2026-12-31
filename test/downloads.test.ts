// Following downloads and importing them.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { finish, type FakeTorrent } from "./fakes.ts";
import { addByHand, book, harbor, setup } from "./setup.ts";

test("picks up torrents added by hand", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", harbor);
  finish(addByHand(qbit, "a", "Mira J. Holloway - Tidewater 02 - The Glass Harbor"), cfg.mediaDir, cfg.qbitMediaDir, ["H/h.m4b"]);
  finish(addByHand(qbit, "b", "Something Else Entirely"), cfg.mediaDir, cfg.qbitMediaDir, ["S/s.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "have");
  assert.equal(app.store.download("b".repeat(40))!.status, "unmatched");
  finish(addByHand(qbit, "c", "Low Water by Mira Holloway"), cfg.mediaDir, cfg.qbitMediaDir, ["L/l.m4b"]);
  await app.checkDownloads();
  const later = app.add("audiobook", { ...harbor, title: "Low Water", seriesNo: "4" });
  await app.checkDownloads();
  assert.equal(app.store.item(later.id).status, "have"); // matched once the book was added
  const other = app.add("audiobook", { ...harbor, title: "Low Tide", seriesNo: "3" });
  await app.assign("b".repeat(40), other.id);
  assert.equal(app.store.item(other.id).status, "have");
});

test("a download that goes missing needs attention, and carries on if it comes back", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  await app.searchAndGrab(item.id);
  const t = qbit.torrents.pop()!;
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "attention");
  assert.match(app.store.item(item.id).note!, /no longer/);
  assert.ok(!existsSync(path.join(cfg.mediaDir, "Audiobooks/Mira West")));
  qbit.torrents.push(t);
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["L/l.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "have");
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

test("ignoring a download wins over whatever is under way", async () => {
  let n = 0;
  const { app, cfg, qbit } = await setup(() => [{ title: "Low Tide - Mira West M4B", seeders: 5, file: `${n++}.m4b` }]);
  const ignored = (t: FakeTorrent, what: string) =>
    assert.deepEqual([app.store.download(t.hash)!.status, app.store.item(item.id).status], ["ignored", "wanted"], what);
  /** Ignores it while the app is reading its files. */
  const ignoreMeanwhile = async (t: FakeTorrent, fail = false) => {
    finish(t, cfg.mediaDir, cfg.qbitMediaDir, [`${t.hash}/l.m4b`]);
    const files = app.downloader.files;
    app.downloader.files = async (h) => {
      app.ignore(t.hash);
      if (fail) throw new Error("gone");
      return files.call(app.downloader, h);
    };
    await app.checkDownloads();
    app.downloader.files = files;
  };
  const grab = async () => {
    const [release] = await app.search(item.id);
    await app.grab(release!.id);
    return qbit.torrents.at(-1)!;
  };

  const found = addByHand(qbit, "e", "Low Tide - Mira West");
  await app.checkDownloads();
  const item = app.add("audiobook", book("Low Tide"));
  await ignoreMeanwhile(found);
  ignored(found, "being matched to a book");
  const imported = await grab();
  await ignoreMeanwhile(imported);
  ignored(imported, "being imported");
  const failed = await grab();
  await ignoreMeanwhile(failed, true);
  ignored(failed, "failing");
  const missing = await grab();
  qbit.torrents.pop();
  await app.checkDownloads();
  app.ignore(missing.hash);
  ignored(missing, "missing");
  assert.deepEqual(readdirSync(path.join(cfg.mediaDir, "Audiobooks")), []);
});

test("an old download can't undo a book that arrived another way", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const t = addByHand(qbit, "a", "Low Tide - Mira West");
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["C/One/1.m4b", "C/Two/2.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "attention");
  await app.searchAndGrab(item.id);
  finish(qbit.torrents[1]!, cfg.mediaDir, cfg.qbitMediaDir, ["L/l.m4b"]);
  await app.checkDownloads();
  app.ignore(t.hash);
  assert.equal(app.store.item(item.id).status, "have");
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

test("a refused choice leaves everything as it was", async () => {
  const { app, qbit } = await setup();
  const [one, two] = ["Low Tide", "High Tide"].map((t) => app.add("audiobook", book(t)));
  await app.searchAndGrab(one!.id);
  await assert.rejects(app.assign(qbit.torrents[0]!.hash, two!.id, ["x.m4b"]), /Wait until/);
  assert.deepEqual([one, two].map((i) => app.store.item(i!.id).status), ["downloading", "wanted"]);
  assert.equal(app.store.download(qbit.torrents[0]!.hash)!.itemId, one!.id);
});

test("an import by hand says why it failed", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const t = addByHand(qbit, "c", "Mystery");
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["C/c.m4b"]);
  await app.checkDownloads();
  mkdirSync(path.join(cfg.mediaDir, "Audiobooks/Mira West/Low Tide"), { recursive: true });
  await assert.rejects(app.assign(t.hash, item.id), /already exists/);
  assert.equal(app.store.item(item.id).status, "attention");
});

test("choosing a book by hand never drops one of its files", async () => {
  const mixed = ["Set/Alpha.m4b", "Set/Beta.mp3"];
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const t = addByHand(qbit, "f", "Set");
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, mixed);
  await app.checkDownloads();
  for (const files of [undefined, mixed]) await assert.rejects(app.assign(t.hash, item.id, files), /could be 2 books/);
  assert.deepEqual([app.store.download(t.hash)!.status, app.store.item(item.id).status], ["unmatched", "wanted"]);
  await app.assign(t.hash, item.id, ["Set/Beta.mp3"]);
  assert.deepEqual(readdirSync(app.store.item(item.id).path!), ["Beta.mp3"]);
});

test("one box set can fill several wanted books", async () => {
  const { app, cfg, qbit } = await setup();
  const one = app.add("audiobook", harbor);
  const two = app.add("audiobook", { ...harbor, title: "Low Tide", seriesNo: "3" });
  const t = addByHand(qbit, "d", "Tidewater box set");
  await app.checkDownloads();
  await assert.rejects(app.assign(t.hash, one.id, ["Set/2.m4b"]), /Wait until/);
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["Set/2.m4b", "Set/3.m4b", "Set/cover.jpg"]);
  await app.checkDownloads();
  const { groups } = await app.contents(t.hash);
  assert.deepEqual(groups.map((g) => [g.name, g.files]), [["2.m4b", ["Set/2.m4b"]], ["3.m4b", ["Set/3.m4b"]]]);
  await app.assign(t.hash, one.id, ["Set/2.m4b"]);
  await app.assign(t.hash, two.id, ["Set/3.m4b"]);
  assert.deepEqual([one, two].map((i) => [app.store.item(i.id).status, app.store.item(i.id).format, readdirSync(app.store.item(i.id).path!)]), [["have", "m4b", ["2.m4b"]], ["have", "m4b", ["3.m4b"]]]);
  assert.deepEqual(app.store.history(one.id).map((h) => h.text), ["The Glass Harbor is in the library", "Added The Glass Harbor (audiobook) to the wanted list"]);
});

test("a box set found by searching asks which files", async () => {
  const { app, cfg, qbit } = await setup(() => [{ title: "Tides Trilogy Books 1-3 - Dawn - Mira West [MP3]", seeders: 5, file: "x" }]);
  const item = app.add("audiobook", book("Dawn", { series: "Tides", seriesNo: "1" }));
  await app.search(item.id);
  await app.grab(app.store.releases(item.id)[0]!.id);
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["T/01 - Dawn.mp3", "T/02 - Noon.mp3"]);
  await app.checkDownloads();
  assert.match(app.store.item(item.id).note!, /box set/);
  await app.assign(qbit.torrents[0]!.hash, item.id, ["T/01 - Dawn.mp3"]);
  assert.deepEqual(readdirSync(app.store.item(item.id).path!), ["01 - Dawn.mp3"]);
});

test("unchanged unmatched downloads skip repeated file reads until a book changes", async () => {
  const { app, cfg, qbit } = await setup();
  finish(addByHand(qbit, "c", "Low Tide by Mira West"), cfg.mediaDir, cfg.qbitMediaDir, ["Low Tide.m4b"]);
  const other = app.add("ebook", book("Another book"));
  await app.checkDownloads();
  app.store.log("Unrelated activity");
  app.store.updateBook(other.id, { ...book("Another book"), description: "Updated description" });
  const revision = app.store.revision();
  await app.checkDownloads();
  assert.equal(app.store.revision(), revision);
  assert.equal(qbit.paths.filter(p => p.endsWith("/files")).length, 1);
  const item = app.add("audiobook", book("Low Tide"));
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "have");
});

test("recognizes a copied file under another hash after reopening the database", async () => {
  const { app, cfg, qbit } = await setup();
  await app.saveLayout({ ...app.connections.media(cfg), torrent: "copy" });
  app.add("audiobook", harbor);
  const t = addByHand(qbit, "a", "Mira J. Holloway - Tidewater 02 - The Glass Harbor");
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["H/h.m4b"]);
  await app.checkDownloads();
  app.store.close();
  const { App } = await import("../src/app.ts");
  const next = new App(cfg);
  t.hash = "b".repeat(40);
  await next.checkDownloads();
  assert.equal(next.store.download(t.hash)?.status, "imported");
  next.store.close();
});

test("a copy yields to the page, stays out of scans and can be ignored mid-copy", async t => {
  const { app, cfg, qbit } = await setup();
  const { serveApp, signedIn } = await import("./setup.ts");
  const fs = (await import("node:fs/promises")).default;
  const url = await serveApp(app);
  await app.saveLayout({ ...app.connections.media(cfg), torrent: "copy" });
  const item = app.add("audiobook", harbor);
  const torrent = addByHand(qbit, "a", "Mira J. Holloway - Tidewater 02 - The Glass Harbor");
  finish(torrent, cfg.mediaDir, cfg.qbitMediaDir, ["a.m4b"]);
  const copy = fs.copyFile;
  const started = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  t.mock.method(fs, "copyFile", async (...args: Parameters<typeof copy>) => {
    await copy(...args);
    started.resolve();
    await resume.promise;
  });
  const checking = app.checkDownloads();
  await started.promise;
  app.scan();
  assert.equal(app.store.items().length, 1);
  assert.equal(app.store.item(item.id).status, "downloading");
  assert.equal((await signedIn(url + "/api/state")).status, 200);
  app.ignore(torrent.hash);
  resume.resolve();
  await checking;
  app.scan();
  assert.equal(app.store.item(item.id).status, "wanted");
  assert.ok(existsSync(cfg.mediaDir + "/Downloads/Audiobooks/a.m4b"));
});

test("a series can share its name with a book, or have loose files, as before", async () => {
  const { app, cfg, qbit } = await setup();
  const get = async (letter: string, o: object) => {
    const item = app.add("audiobook", book("x", { authors: ["Frank Vale"], ...o }));
    const t = addByHand(qbit, letter, `${item.title} by Frank Vale M4B`);
    finish(t, cfg.mediaDir, cfg.qbitMediaDir, [`${item.title}.m4b`]);
    await app.checkDownloads();
    return app.store.item(item.id);
  };
  const first = await get("a", { title: "Sand" });
  const second = await get("b", { title: "Sand Again", series: "Sand", seriesNo: "2" });
  writeFileSync(path.join(cfg.mediaDir, "Audiobooks/Frank Vale/loose.m4b"), "x");
  const third = await get("c", { title: "Rain" });
  assert.deepEqual([first, second, third].map((i) => [i.status, i.note]), Array(3).fill(["have", null]));
  app.scan();
  assert.equal(app.store.items().filter((i) => i.status === "have" && [first.id, second.id, third.id].includes(i.id)).length, 3);
});

test("with a custom pattern, a book whose folder was deleted by hand can be downloaded again", async () => {
  const { app, cfg, qbit } = await setup();
  const layout = app.connections.media(cfg);
  await app.saveLayout({ ...layout, audiobook: { ...layout.audiobook, naming: "custom", pattern: "{Author}/{Title}" } });
  const item = app.add("audiobook", harbor);
  const get = async (letter: string) => {
    finish(addByHand(qbit, letter, "The Glass Harbor by Mira J. Holloway M4B"), cfg.mediaDir, cfg.qbitMediaDir, [`${letter}.m4b`]);
    await app.checkDownloads();
    return app.store.item(item.id);
  };
  const first = await get("a");
  assert.equal(first.status, "have");
  rmSync(first.path!, { recursive: true });
  app.scan();
  app.store.updateItem(item.id, { status: "wanted" });
  const again = await get("b");
  assert.deepEqual([again.status, again.note], ["have", null]);
});
