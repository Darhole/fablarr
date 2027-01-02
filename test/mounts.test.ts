import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { folderProblem, layout, mountOf, safeFolder, type Layout, type Method } from "../src/media.ts";
import { finishOpf } from "../src/opf.ts";
import { forever, rules } from "../src/seeding.ts";
import { Store } from "../src/store.ts";
import { createdAt, identity } from "../src/transfer.ts";
import { finish, tempDir, testConfig } from "./fakes.ts";
import { addByHand, book, setup } from "./setup.ts";

/** Libraries on one disk and downloads on another, with no media folder at all. */
async function apart(torrent: Exclude<Method, "move"> = "copy") {
  const ctx = await setup();
  const { app, cfg } = ctx;
  const books = realpathSync(tempDir()), downloads = realpathSync(tempDir());
  for (const k of ["Audiobooks", "Ebooks"]) for (const d of [`${books}/${k}`, `${books}/Bin/${k}`, `${downloads}/${k}`]) mkdirSync(d, { recursive: true });
  rmSync(cfg.mediaDir, { recursive: true });
  const old = app.connections.media(cfg);
  const kind = (k: "audiobook" | "ebook", name: string) => ({ ...old[k], library: `${books}/${name}`, downloads: `${downloads}/${name}`, bin: `${books}/Bin/${name}`, days: 1, remote: "" });
  const data: Layout = { ...old, torrent, deleteBooks: true, audiobook: kind("audiobook", "Audiobooks"), ebook: kind("ebook", "Ebooks") };
  await app.saveLayout(data);
  function download(title: string) {
    const t = addByHand(ctx.qbit, "a", `${title} Mira West M4B`);
    t.save_path = downloads + "/Audiobooks";
    finish(t, downloads, downloads, [`${title}/${title}.m4b`]);
    return `${downloads}/Audiobooks/${title}/${title}.m4b`;
  }
  return { ...ctx, books, downloads, data, download };
}

for (const how of ["copy", "link", "fallback"] as const)
  test(`imports with ${how}, renames, recycles and restores outside the media folder`, async () => {
    const { app, cfg, books, download } = await apart(how);
    assert.equal(app.folders, null);
    const item = app.add("audiobook", book("Low Tide"));
    const from = download("Low Tide");
    await app.checkDownloads();
    const dir = books + "/Audiobooks/Mira West/Low Tide";
    assert.deepEqual([app.store.item(item.id).status, app.store.item(item.id).path], ["have", dir]);
    assert.equal(statSync(from).nlink, how === "copy" ? 1 : 2);

    await app.saveLayout({ ...app.connections.media(cfg), audiobook: { ...app.connections.media(cfg).audiobook, naming: "author-title" } });
    const preview = (await app.rename([{ id: item.id }]))[0];
    assert.ok(preview && "token" in preview);
    await app.rename([preview]);
    const renamed = books + "/Audiobooks/Mira West/Mira West - Low Tide";
    assert.equal(app.store.item(item.id).path, renamed);

    const { token } = (await app.deleteBook(item.id))!;
    await app.deleteBook(item.id, token, false);
    assert.ok(!existsSync(renamed));
    await app.restore(app.store.bin()[0]!.id);
    assert.equal(readFileSync(renamed + "/Low Tide.m4b", "utf8"), readFileSync(from, "utf8"));
    await app.saveLayout({ ...app.connections.media(cfg), saveDetails: true });
    await app.matchBook(item.id, book("High Tide"));
    assert.ok(existsSync(renamed + "/metadata.opf"));
  });

test("clears up an unfinished import outside the media folder", async () => {
  const { app, cfg, books, downloads, download } = await apart();
  const item = app.add("audiobook", book("Low Tide"));
  const from = download("Low Tide");
  const target = books + "/Audiobooks/Mira West/Low Tide";
  mkdirSync(target, { recursive: true });
  writeFileSync(target + "/.fablarr-incomplete", "");
  writeFileSync(target + "/Low Tide.m4b", "made");
  app.store.saveUnfinished(target, { target, library: books + "/Audiobooks", downloads: downloads + "/Audiobooks", itemId: item.id, created: createdAt(target), copies: true,
    originals: [[from, identity(from)]], files: [{ name: "Low Tide.m4b", size: statSync(from).size, source: identity(from) }] });
  app.store.close();
  const again = new App(cfg);
  assert.ok(!existsSync(target));
  await again.checkDownloads();
  assert.equal(again.store.item(item.id).status, "have");
});

test("only works inside the chosen folders, and never through a link on the way", async () => {
  const { cfg, books, downloads } = await apart();
  for (const dir of ["/", "/etc", books, books + "/Audiobooks-old", books + "/Audiobooks/../../elsewhere", cfg.dataDir]) assert.throws(() => safeFolder(cfg, dir), /outside the folders|Choose a folder/, dir);
  assert.ok(safeFolder(cfg, books + "/Audiobooks"));
  renameSync(downloads + "/Audiobooks", downloads + "/real");
  symlinkSync(downloads + "/real", downloads + "/Audiobooks");
  assert.throws(() => safeFolder(cfg, downloads + "/Audiobooks"), /symbolic links/);
  symlinkSync(cfg.dataDir, books + "/Audiobooks/Mira West");
  assert.throws(() => safeFolder(cfg, books + "/Audiobooks/Mira West/Low Tide"), /symbolic links/);
  // A parent that's a link is refused too, as it isn't the folder it says it is.
  const way = realpathSync(tempDir());
  symlinkSync(books, way + "/books");
  const moved = { ...cfg, layout: { ...cfg.layout!, audiobook: { ...cfg.layout!.audiobook, library: way + "/books/Audiobooks" } } };
  assert.match(folderProblem(moved)!, /symbolic links/);
});

test("refuses the system's folders, Fablarr's own and ones that overlap", async () => {
  const { cfg, books, data } = await apart();
  const library = (dir: string) => () => layout(cfg, { ...data, audiobook: { ...data.audiobook, library: dir } });
  for (const dir of ["/", "/app/books", "/etc", "/usr/share", "/proc/1", "/run/secrets", "/run", "/run/media", "/lib", cfg.dataDir, cfg.dataDir + "/books", cfg.mediaDir])
    assert.throws(library(dir), /Choose (a|another) folder/, dir);
  for (const dir of [data.audiobook.downloads, data.audiobook.downloads + "/x", data.ebook.library, books]) assert.throws(library(dir), /Use separate/, dir);
  for (const dir of ["/books", "/downloads/audio", "/library/x", "/data", "/run/media/jo/disk/Audiobooks"]) assert.ok(library(dir)());
});

test("the client is taken to use the same path, unless a mapping or the media folder says otherwise", () => {
  const cfg = testConfig({ mediaDir: "/mnt/media", qbitMediaDir: "D:\\Media" });
  const kind = (name: string, downloads: string, remote = "") => ({ library: "/books/" + name, downloads, remote, category: name, naming: "series" });
  const of = (a: string, b: string, remote?: string) => layout(cfg, { audiobook: kind("A", a, remote), ebook: kind("E", b) });
  const remotes = (l: Layout) => [l.audiobook.remote, l.ebook.remote];
  assert.deepEqual(remotes(of("/downloads/a", "/downloads/e", "/data/a")), ["/data/a", ""]);
  assert.ok(of("/downloads/a", "/mnt/media/Downloads/E"));
});

test("says when folders are on different Docker mounts", () => {
  const table = ["/", "/mnt/media", "/mnt/media/downloads", "/config"];
  assert.equal(mountOf("/mnt/media/Audiobooks", table), "/mnt/media");
  assert.equal(mountOf("/mnt/media/downloads/a", table), "/mnt/media/downloads");
  assert.equal(mountOf("/mnt/media2/a", table), "/");
  assert.equal(mountOf("/mnt/media", table), "/mnt/media");
});

test("a library whose disk is away keeps its books", async () => {
  const { app, books, download } = await apart();
  const item = app.add("audiobook", book("Low Tide"));
  download("Low Tide");
  await app.checkDownloads();
  renameSync(books + "/Audiobooks", books + "/away");
  app.scan();
  assert.equal(app.store.item(item.id).status, "have");
  mkdirSync(books + "/Audiobooks"); // the empty folder a missing mount leaves
  app.scan();
  assert.equal(app.store.item(item.id).status, "have");
  rmSync(books + "/Audiobooks", { recursive: true });
  renameSync(books + "/away", books + "/Audiobooks");
  rmSync(books + "/Audiobooks/Mira West/Low Tide", { recursive: true });
  app.scan();
  assert.equal(app.store.item(item.id).note, "Its library folder is gone");
});

test("cleanup deletes the original outside the media folder, once the torrent has met its goal", async () => {
  const { app, qbit, books, downloads } = await apart();
  await app.saveRules(rules({ ...forever, mode: "limits", days: 2, ratio: 1.5, torrents: true, torrentFiles: true }));
  const item = app.add("audiobook", book("Low Tide"));
  await app.searchAndGrab(item.id);
  const t = qbit.torrents[0]!;
  assert.equal(t.save_path, downloads + "/Audiobooks"); // the client is taken to use the same path
  finish(t, downloads, downloads, ["a.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "have");
  Object.assign(t, { state: "stoppedUP", ratio: 2 });
  await app.checkDownloads();
  assert.equal(qbit.torrents.length, 0, app.problems.cleanup ?? "");
  assert.ok(!existsSync(downloads + "/Audiobooks/a.m4b"));
  assert.ok(existsSync(books + "/Audiobooks/Mira West/Low Tide/a.m4b"));
});

test("moving MEDIA_DIR pauses until the paths are checked, unless no folder is in it", async () => {
  const { app, cfg } = await setup();
  await app.saveLayout(app.connections.media(cfg));
  const folder = testConfig().mediaDir;
  const opened = (mediaDir: string) => { const next = new App({ ...cfg, layout: undefined, mediaDir }); next.scan(); return next; };
  app.store.close();
  assert.equal(opened(cfg.mediaDir).folders, null);
  assert.match(opened(folder).folders!, /paused/);
  // 1.3.0 didn't save which media folder the settings were for.
  const older = opened(cfg.mediaDir);
  const { root, ...saved } = JSON.parse(older.store.connections().layout!);
  assert.equal(root, cfg.mediaDir);
  older.store.saveConnections({ ...older.store.connections(), layout: JSON.stringify(saved) }, "");
  older.store.close();
  assert.equal(opened(cfg.mediaDir).folders, null);
  assert.match(opened(folder).folders!, /paused/);

  const away = await apart();
  away.app.store.close();
  const next = new App({ ...away.cfg, layout: undefined, mediaDir: "/elsewhere" });
  next.scan();
  assert.equal(next.folders, null);
});

test("settings from 1.3.0 under /run/media still open and save", () => {
  const root = "/run/media/jo/disk";
  const cfg = testConfig({ mediaDir: root, qbitMediaDir: root });
  const store = new Store(cfg.dataDir);
  const kind = (n: string) => ({ library: `${root}/${n}`, downloads: `${root}/Downloads/${n}`, remote: "", category: n, naming: "series" });
  store.saveConnections({ layout: JSON.stringify({ torrent: "link", usenet: "link", audiobook: kind("Audiobooks"), ebook: kind("Ebooks") }) }, "");
  store.close();
  const app = new App(cfg);
  assert.equal(app.connections.layoutProblem, null);
  app.connections.saveLayout(cfg, app.connections.media(cfg));
});

test("an interrupted details save in an unreadable old library doesn't block later ones", async () => {
  const { app, cfg, books } = await apart();
  const old = books + "/old";
  symlinkSync(old, old); // reading anything below it fails
  app.store.saveOpfPlan({ itemId: 1, library: old, dir: old + "/Book", temp: old + "/Book/.fablarr-" + randomUUID(), text: "x", before: null });
  finishOpf(cfg, app.store);
  assert.equal(app.store.opfPlan(), undefined);
});

test("a link named as MEDIA_DIR inside a library can't lead out of it", async () => {
  const { cfg, books } = await apart();
  const outside = realpathSync(tempDir());
  mkdirSync(outside + "/Mira West");
  symlinkSync(outside, books + "/Audiobooks/media");
  assert.throws(() => safeFolder({ ...cfg, mediaDir: books + "/Audiobooks/media" }, books + "/Audiobooks/media/Mira West"), /symbolic links/);
});

for (const change of ["a link", "another library", "paused"])
  test("an interrupted details save removes nothing after " + change, async () => {
    const { app, cfg, books } = await apart();
    const dir = books + "/Audiobooks/Mira West/Low Tide", outside = realpathSync(tempDir());
    const name = ".fablarr-" + randomUUID();
    mkdirSync(books + "/Audiobooks/Mira West");
    if (change === "a link") symlinkSync(outside, dir); else mkdirSync(dir);
    writeFileSync(dir + "/" + name, "mine");
    const library = change === "another library" ? books + "/Audiobooks/Mira West" : books + "/Audiobooks";
    app.store.saveOpfPlan({ itemId: 1, library, dir, temp: dir + "/" + name, text: "x", before: null });
    app.store.close();
    const next = new App({ ...cfg, layout: undefined, mediaDir: change === "paused" ? books : cfg.mediaDir });
    assert.equal(readFileSync(dir + "/" + name, "utf8"), "mine");
    assert.equal(!!next.store.opfPlan(), change === "paused");
  });
