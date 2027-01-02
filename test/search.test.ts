// Searching Prowlarr, picking a release and handing it to qBittorrent, and the lock that stops all of it.
import { siteIdentity } from "../src/prowlarr.ts";
import assert from "node:assert/strict";
import { statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Prowlarr } from "../src/prowlarr.ts";
import { QBit } from "../src/qbit.ts";
import { fakeProwlarr, finish, tempDir, type FakeRelease } from "./fakes.ts";
import { book, harbor, serve, setup, serveApp } from "./setup.ts";

const RESULTS: FakeRelease[] = [
  { title: "The Glass Harbor by Mira J. Holloway [ENG / M4B]", seeders: 40, file: "few.m4b" },
  { title: "Tidewater 02 - The Glass Harbor by Mira J. Holloway (Tom Reyes) [M4B]", seeders: 80, file: "many.m4b" },
  { title: "The Glass Harbor by Mira J. Holloway [MP3]", seeders: 900, file: "mp3.mp3" },
];

test("Prowlarr ebook searches include general Books and exclude other Books subcategories", async (t) => {
  const release = (indexerId: number, title: string, ...ids: number[]) => ({
    indexerId, title, file: title, seeders: 5, categories: ids.map(id => ({ id })),
  });
  const fake = await fakeProwlarr((_, categories) => [
    ...(categories.includes("7000") ? [
      release(1, "General", 7000),
      release(1, "Local", 7000, 100035),
      release(1, "Comic", 7030, 100094),
      release(1, "Magazine", 7000, 7010),
      release(1, "Mixed", 7000, 7020, 7030),
    ] : []),
    ...(categories.includes("7020") ? [release(2, "Ebook", 7020), release(2, "Bundle", 7020, 3030)] : []),
    { title: "Unknown", file: "unknown", seeders: 5 },
  ]);
  t.after(() => { fake.close(); });
  const client = new Prowlarr({ url: fake.url, apiKey: "test-key" }, false);
  const found = await client.search({ kind: "ebook", title: "Harbor", authors: ["Mira"] }, () => [1, 2]);
  assert.deepEqual(found.map(r => r.title), ["General", "Local", "Ebook", "Bundle", "Unknown"]);
});

test("searches, downloads the best match and imports it", async () => {
  const { app, cfg, qbit } = await setup(() => RESULTS);
  const item = app.add("audiobook", harbor);
  assert.equal(await app.searchAndGrab(item.id), true);
  const t = qbit.torrents[0]!;
  assert.equal(t.name, "many.m4b");
  assert.deepEqual([t.category, t.save_path, t.form!.ratioLimit, t.form!.seedingTimeLimit], ["Audiobooks", "/host/media/Downloads/Audiobooks", "-1", "-1"]);
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "downloading");
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["Harbor/many.m4b"]);
  await app.checkDownloads();
  const done = app.store.item(item.id);
  assert.equal(done.status, "have", done.note ?? "");
  assert.equal(statSync(path.join(done.path!, "many.m4b")).nlink, 2);
  assert.deepEqual([app.store.releases(item.id), done.lastSearch], [[], null]); // the other versions aren't kept
  // Only these calls exist: nothing can pause, move or delete a torrent.
  assert.deepEqual([...new Set(qbit.paths)].sort(), ["/api/v2/auth/login", "/api/v2/torrents/add", "/api/v2/torrents/categories", "/api/v2/torrents/files", "/api/v2/torrents/info"]);
});

test("searches nothing until a site is switched on", async () => {
  const { cfg, prowlarr } = await setup();
  const app = new App({ ...cfg, dataDir: tempDir() }); // with the settings it starts with
  const item = app.add("audiobook", harbor);
  await assert.rejects(app.searchAndGrab(item.id), /No indexers/);
  app.store.saveSettings({ ...app.store.settings(), autoSearch: true });
  await app.autoSearch();
  assert.equal(prowlarr.searches.length, 0);
});

test("asks Prowlarr only for the chosen sites and drops results from others", async () => {
  const { app, prowlarr, settings } = await setup(() => [...RESULTS, { title: "The Glass Harbor by Mira Holloway M4B", seeders: 9999, file: "x", indexerId: 2 }]);
  const list = await app.search(app.add("audiobook", harbor).id);
  assert.deepEqual(prowlarr.searches.map((s) => [s.getAll("indexerIds"), s.getAll("categories")]), [[["1"], ["3030"]]]);
  assert.ok(list.every((r) => r.siteId === 1));
  settings({ siteIds: [] });
  await assert.rejects(app.grab(list[0]!.id), /out of date/);
});

test("automatic search is off by default and runs once a day for each book", async () => {
  const { app, cfg, prowlarr, settings } = await setup(() => []);
  assert.equal(new App({ ...cfg, dataDir: tempDir() }).store.settings().autoSearch, false);
  app.add("audiobook", harbor);
  await app.autoSearch();
  assert.equal(prowlarr.searches.length, 0);
  settings({ autoSearch: true });
  await app.autoSearch();
  await app.autoSearch();
  assert.equal(prowlarr.searches.length, 2); // title and author, then title alone
  await app.autoSearch(Date.now() + 25 * 60 * 60 * 1000);
  assert.equal(prowlarr.searches.length, 4);
});

test("one automatic pass searches due books in order and skips books already checked", async () => {
  const { app, settings, prowlarr } = await setup(() => []);
  settings({ autoSearch: true });
  const older = app.add("ebook", book("Low Tide"));
  const fresh = app.add("ebook", book("High Tide"));
  app.store.updateItem(older.id, { lastSearch: 1 });
  await app.autoSearch();
  assert.ok(app.store.item(fresh.id).lastSearch);
  assert.ok(app.store.item(older.id).lastSearch! > 1);
  assert.deepEqual(prowlarr.searches.map(q => q.get("query")), [
    "High Tide Mira West", "High Tide", "Low Tide Mira West", "Low Tide",
  ]);
  await app.autoSearch();
  assert.equal(prowlarr.searches.length, 4);
});

test("removing a queued book does not stop the rest of the pass", async () => {
  const { app, settings, prowlarr } = await setup(() => []);
  settings({ autoSearch: true });
  const first = app.add("ebook", book("First Light"));
  const removed = app.add("ebook", book("Low Tide"));
  const last = app.add("ebook", book("High Tide"));
  app.store.updateItem(removed.id, { lastSearch: 1 });
  app.store.updateItem(last.id, { lastSearch: 2 });
  const pass = app.autoSearch();
  app.store.removeItem(removed.id);
  await pass;
  assert.ok(app.store.item(first.id).lastSearch);
  assert.ok(app.store.item(last.id).lastSearch! > 2);
  assert.equal(prowlarr.searches.length, 4);
  assert.ok(!app.store.history().some(h => h.text.includes("paused")));
});

test("a new request jumps ahead of retries and turning search off stops the pass", async () => {
  const { app, settings } = await setup(() => []);
  settings({ autoSearch: true });
  const first = app.add("ebook", book("First Light"));
  const retry = app.add("ebook", book("Low Tide"));
  app.store.updateItem(retry.id, { lastSearch: 1 });
  const calls: number[] = [];
  const search = app.searchAndGrab.bind(app);
  app.searchAndGrab = async (id, at) => {
    calls.push(id);
    const result = await search(id, at);
    if (calls.length === 2) settings({ autoSearch: false });
    return result;
  };
  const pass = app.autoSearch();
  const fresh = app.add("ebook", book("High Tide"));
  await pass;
  assert.deepEqual(calls, [first.id, fresh.id]);
  assert.equal(app.store.item(retry.id).lastSearch, 1);
});

test("a manual search runs between automatic books and is not repeated", async () => {
  const { app, settings, prowlarr } = await setup(() => []);
  settings({ autoSearch: true });
  app.add("ebook", book("First Light"));
  app.add("ebook", book("Low Tide"));
  const manual = app.add("ebook", book("High Tide"));
  await Promise.all([app.autoSearch(), app.search(manual.id)]);
  assert.deepEqual(prowlarr.searches.map(q => q.get("query")), [
    "First Light Mira West", "First Light", "High Tide Mira West", "High Tide", "Low Tide Mira West", "Low Tide",
  ]);
});

test("an automatic failure stops the batch and keeps the hourly pause", async () => {
  const { app, settings } = await setup();
  settings({ autoSearch: true });
  app.add("ebook", book("Low Tide"));
  app.add("ebook", book("High Tide"));
  let calls = 0;
  app.searchAndGrab = async () => { calls++; throw new Error("offline"); };
  await app.autoSearch();
  await app.autoSearch();
  assert.equal(calls, 1);
  await app.autoSearch(Date.now() + 61 * 60_000);
  assert.equal(calls, 2);
});

const BOTH = { 1: siteIdentity({ name: "Example Books" }), 2: siteIdentity({ name: "Another Library" }) };
function preferFirst(app: App) {
  const sites = app.prowlarr.sites.bind(app.prowlarr);
  app.prowlarr.sites = async () => (await sites()).map((s) => ({ ...s, priority: s.id === 1 ? 25 : 30 }));
}
/** Two indexers with the same book. The first is preferred, and `broken` ones don't hand over their files. */
async function twoIndexers(broken: number[]) {
  const ctx = await setup(() => [
    { title: "Low Tide Mira West M4B", seeders: 5, file: "main.m4b" },
    { title: "Mira West - Low Tide M4B", seeders: 4, file: "main-too.m4b" },
    { title: "Low Tide by Mira West M4B", seeders: 900, file: "backup.m4b", indexerId: 2 },
  ]);
  ctx.settings({ siteIds: [1, 2], identities: BOTH, autoSearch: true });
  preferFirst(ctx.app);
  const fetched: string[] = [];
  const fetchTorrent = ctx.app.prowlarr.fetchTorrent.bind(ctx.app.prowlarr);
  ctx.app.prowlarr.fetchTorrent = async (url, check) => {
    const name = new URL(url).searchParams.get("file")!;
    fetched.push(name);
    if (broken.includes(name.startsWith("main") ? 1 : 2)) throw new Error("Prowlarr couldn't get the file (error 500)");
    return fetchTorrent(url, check);
  };
  return { ...ctx, fetched, item: ctx.app.add("audiobook", book("Low Tide")) };
}
const paused = (app: App) => app.store.history().some((h) => h.text.includes("paused for an hour"));

test("the preferred indexer is used even when a backup has more seeders", async () => {
  const { app, item, fetched, qbit } = await twoIndexers([]);
  await app.autoSearch();
  assert.deepEqual([fetched, qbit.torrents.map((t) => t.name)], [["main.m4b"], ["main.m4b"]]);
  assert.equal(app.store.item(item.id).status, "downloading");
});

test("when an indexer can't hand over the file, the next indexer's match is used without a pause", async () => {
  const { app, item, fetched, qbit } = await twoIndexers([1]);
  await app.autoSearch();
  assert.deepEqual([fetched, qbit.torrents.map((t) => t.name)], [["main.m4b", "backup.m4b"], ["backup.m4b"]]);
  assert.deepEqual([app.store.item(item.id).status, paused(app)], ["downloading", false]);
});

test("automatic search pauses once every indexer has failed, and the book stays wanted", async () => {
  const { app, item, fetched, qbit } = await twoIndexers([1, 2]);
  await app.autoSearch();
  assert.deepEqual([fetched, qbit.torrents.length], [["main.m4b", "backup.m4b"], 0]);
  assert.deepEqual([app.store.item(item.id).status, paused(app)], ["wanted", true]);
});

test("a download client failure doesn't try another release", async () => {
  const { app, item, fetched } = await twoIndexers([]);
  app.downloader.add = async () => { throw new Error("qBittorrent is offline"); };
  await app.autoSearch();
  assert.deepEqual([fetched, app.store.item(item.id).status, paused(app)], [["main.m4b"], "wanted", true]);
});

test("identical copies on two indexers don't hide each other", async () => {
  const same = { title: "Low Tide Mira West M4B", size: 4e8 };
  for (const dead of [true, false]) {
    const { app, prowlarr, qbit, settings } = await setup(() => [
      { ...same, seeders: dead ? 0 : 5, file: "main.m4b", ...(dead ? {} : { downloadUrl: app.cfg.prowlarr.url + "/gone" }) },
      { ...same, seeders: 60, file: "backup.m4b", indexerId: 2 },
    ]);
    settings({ siteIds: [1, 2], identities: BOTH, autoSearch: true });
    preferFirst(app);
    const item = app.add("audiobook", book("Low Tide"));
    await app.autoSearch();
    assert.equal(app.store.releases(item.id).length, 2);
    assert.equal(prowlarr.requests.includes("/gone"), !dead);
    assert.deepEqual([qbit.torrents.map((t) => t.name), paused(app)], [["backup.m4b"], false]);
  }
});

test("a login page instead of a torrent counts as a failed file", async () => {
  const { app, qbit } = await twoIndexers([]);
  const fetchTorrent = app.prowlarr.fetchTorrent;
  app.prowlarr.fetchTorrent = async (url, check) => url.includes("main") ? { file: Buffer.from("<html>Log in</html>") } : fetchTorrent(url, check);
  await app.autoSearch();
  assert.match(app.indexers.problems[1]!, /Not a torrent file/);
  assert.deepEqual([qbit.torrents.map((t) => t.name), paused(app)], [["backup.m4b"], false]);
});

test("replacing a failed download also moves on to another indexer", async () => {
  const broken: number[] = [];
  const { app, item, fetched, qbit, settings } = await twoIndexers(broken);
  settings({ siteIds: [1, 2], identities: BOTH, autoSearch: true, retryTorrent: true });
  await app.autoSearch();
  broken.push(1);
  qbit.torrents[0]!.state = "error";
  await app.checkDownloads();
  assert.deepEqual(fetched, ["main.m4b", "main-too.m4b", "backup.m4b"]);
  assert.deepEqual([qbit.torrents.length, app.store.item(item.id).status], [2, "downloading"]);
});

test("a stopped retry says why, including files it couldn't fetch first", async () => {
  const broken: number[] = [];
  const { app, item, qbit, settings } = await twoIndexers(broken);
  settings({ siteIds: [1, 2], identities: BOTH, autoSearch: true, retryTorrent: true });
  await app.autoSearch();
  broken.push(1);
  app.downloader.add = async () => { throw new Error("qBittorrent is offline"); };
  qbit.torrents[0]!.state = "error";
  await app.checkDownloads();
  assert.ok(app.store.history(item.id).some((h) => h.text === "Retry stopped: qBittorrent is offline · Prowlarr couldn't get the file (error 500)"));
});

test("switching search off during a failed download stops there", async () => {
  const { app, fetched, qbit, settings } = await twoIndexers([1]);
  const fetchTorrent = app.prowlarr.fetchTorrent;
  app.prowlarr.fetchTorrent = async (url, check) => { settings({ autoSearch: false }); return fetchTorrent(url, check); };
  await app.autoSearch();
  assert.deepEqual([fetched, qbit.torrents.length], [["main.m4b"], 0]);
});

test("a release someone picks themselves never falls back to another", async () => {
  const { app, item, fetched } = await twoIndexers([1]);
  const [first] = await app.search(item.id);
  await assert.rejects(app.grab(first!.id), /couldn't get the file \(error 500\)/);
  assert.deepEqual([fetched, app.store.item(item.id).status], [["main.m4b"], "wanted"]);
});
test("an unclear result waits for a person", async () => {
  const { app, qbit } = await setup(() => [RESULTS[2]!]);
  const item = app.add("audiobook", harbor);
  assert.equal(await app.searchAndGrab(item.id), false);
  assert.equal(qbit.torrents.length, 0);
  assert.match(app.store.item(item.id).note!, /your choice/);
});

test("while locked, nothing can search, fetch or add a torrent", async () => {
  const { app, cfg, prowlarr, qbit, settings } = await setup(() => RESULTS);
  settings({ autoSearch: true });
  const item = app.add("audiobook", harbor);
  const [release] = await app.search(item.id); // a result saved before it was locked
  const before = [prowlarr.requests.length, qbit.torrents.length];

  const locked = new App({ ...cfg, locked: true });
  assert.equal(locked.store.settings().autoSearch, true);
  await assert.rejects(locked.search(item.id), /locked/);
  await assert.rejects(locked.searchAndGrab(item.id), /locked/);
  await assert.rejects(locked.grab(release!.id), /locked/);
  await locked.autoSearch(Date.now() + 48 * 60 * 60 * 1000);
  // Each part refuses by itself too.
  await assert.rejects(locked.prowlarr.search(item, () => [1]), /locked/);
  await assert.rejects(locked.prowlarr.fetchTorrent(`${prowlarr.url}/1/download?file=x`), /locked/);
  await assert.rejects(locked.downloader.add({ magnet: "magnet:?xt=urn:btih:" + "a".repeat(40) }, "Audiobooks", "/x"), /locked/);
  await locked.checkDownloads();
  assert.deepEqual([prowlarr.requests.length, qbit.torrents.length], before);
  assert.ok(!qbit.paths.includes("/api/v2/torrents/add"));
  assert.equal((await locked.prowlarr.sites()).length, 2); // the list of sites still works
});

test("only the server's own setting opens the lock", () => {
  const lockedWith = (value?: string) => {
    delete process.env.TRACKER_ACCESS;
    if (value !== undefined) process.env.TRACKER_ACCESS = value;
    return loadConfig().locked;
  };
  for (const value of [undefined, "", "true", "off", " on"]) assert.equal(lockedWith(value), true, value);
  assert.equal(lockedWith("on"), false);
  // Unlike other settings, it can't come from a file.
  const f = path.join(tempDir(), "x");
  writeFileSync(f, " on\n");
  process.env.TRACKER_ACCESS_FILE = f;
  for (const value of [undefined, "off", " on"]) assert.equal(lockedWith(value), true, value);
  delete process.env.TRACKER_ACCESS_FILE;
  delete process.env.TRACKER_ACCESS;
});

test("won't start from a link outside Prowlarr", async () => {
  const { prowlarr } = await setup();
  const p = new Prowlarr({ url: prowlarr.url, apiKey: "test-key" }, false);
  await assert.rejects(p.fetchTorrent("http://site.invalid/x"), /doesn't go through/);
});

test("searches and clients never follow redirects, so keys stay put", async () => {
  let reached = 0;
  const elsewhere = await serve((_q, r) => { reached++; r.end("[]"); });
  const url = await serve((_q, r) => { r.writeHead(302, { location: elsewhere }); r.end(); });
  const p = new Prowlarr({ url, apiKey: "k" }, false);
  await assert.rejects(p.sites());
  await assert.rejects(p.search({ kind: "ebook", title: "x", authors: ["y"] }, () => [1]));
  await assert.rejects(new QBit({ url, apiKey: "k", username: "", password: "" }, false).list("Ebooks"));
  assert.equal(reached, 0);
});

test("results that link straight to a site aren't kept", async () => {
  const { app } = await setup(() => [{ title: "Low Tide Mira West M4B", seeders: 5, file: "x", downloadUrl: "http://site.invalid/MARKER" }]);
  const item = app.add("audiobook", book("Low Tide"));
  await assert.rejects(app.search(item.id), /don't go through Prowlarr/);
  assert.equal(app.store.releases(item.id).length, 0);
});

test("search results are kept for 30 days", async () => {
  const { app } = await setup(() => RESULTS);
  const item = app.add("audiobook", harbor);
  const kept = (await app.search(item.id)).length;
  const days = (n: number) => Date.now() + n * 24 * 60 * 60 * 1000;
  app.store.updateItem(item.id, { note: "3 possible matches need your choice" });
  app.store.forgetOldReleases(days(29));
  assert.equal(app.store.releases(item.id).length, kept);
  app.store.forgetOldReleases(days(31));
  const { lastSearch, note, status } = app.store.item(item.id);
  assert.deepEqual([app.store.releases(item.id), lastSearch, note, status], [[], null, null, "wanted"]);
});

test("switching a site off stops the second try of a search", async () => {
  let asked = 0;
  const { app, settings } = await setup(() => { asked++; settings({ siteIds: [] }); return []; });
  await assert.rejects(app.search(app.add("audiobook", book("Low Tide")).id), /No indexers/);
  assert.equal(asked, 1);
});

test("switching automatic search off stops its second try, but not one you asked for", async () => {
  let asked = 0;
  const { app, settings } = await setup(() => { asked++; settings({ autoSearch: false }); return []; });
  const item = app.add("audiobook", book("Low Tide"));
  settings({ autoSearch: true });
  await app.autoSearch();
  assert.equal(asked, 1);
  await app.search(item.id);
  assert.equal(asked, 3);
});

test("switching automatic search off also stops one that's waiting", async () => {
  const { app, qbit, settings } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  settings({ autoSearch: true });
  const check = app.checkDownloads();
  const search = app.autoSearch();
  settings({ autoSearch: false });
  await Promise.all([check, search]);
  assert.deepEqual([qbit.torrents.length, app.store.item(item.id).lastSearch], [0, null]);

  settings({ autoSearch: true });
  const fetchTorrent = app.prowlarr.fetchTorrent.bind(app.prowlarr);
  app.prowlarr.fetchTorrent = async (u) => { settings({ autoSearch: false }); return fetchTorrent(u); };
  await app.autoSearch();
  assert.deepEqual([qbit.torrents.length, app.store.item(item.id).status], [0, "wanted"]);
});

test("one search at a time for a book, and a removed book isn't Prowlarr's fault", async () => {
  let asked = 0;
  const { app, settings } = await setup((q) => { asked++; return [{ title: `${q} M4B`, seeders: 5, file: "x.m4b" }]; });
  const item = app.add("audiobook", book("Low Tide"));
  settings({ autoSearch: true });
  await Promise.all([app.searchAndGrab(item.id), app.autoSearch()]);
  assert.equal(asked, 1);
  assert.ok(!app.store.history().some((h) => h.text.includes("paused")));
  const other = app.add("audiobook", book("High Tide"));
  const search = app.prowlarr.search.bind(app.prowlarr);
  app.prowlarr.search = async (...a) => { const r = await search(...a); app.store.removeItem(other.id); return r; };
  await assert.rejects(app.searchAndGrab(other.id));
  assert.equal(app.problems.prowlarr, null);
});

test("a search for a removed book can't land on a new one", async () => {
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

test("two books can't use one download, even once it's finished", async () => {
  const { app, cfg, qbit } = await setup((q) => [{ title: `${q} M4B`, seeders: 5, file: "same.m4b" }]);
  const [one, two] = ["Low Tide", "High Tide"].map((t) => app.add("audiobook", book(t)));
  await app.searchAndGrab(one!.id);
  assert.equal(await app.searchAndGrab(two!.id), false);
  await assert.rejects(app.grab(app.store.releases(two!.id)[0]!.id), /already used for Low Tide/);
  assert.deepEqual([one, two].map((i) => app.store.item(i!.id).status), ["downloading", "wanted"]);
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["S/same.m4b"]);
  await app.checkDownloads();
  assert.equal(await app.searchAndGrab(two!.id), false);
  assert.deepEqual([one, two].map((i) => app.store.item(i!.id).status), ["have", "wanted"]);
});

test("a torrent imported before this app can't become another book", async () => {
  const { app, cfg, qbit } = await setup((q) => [{ title: `${q} M4B`, seeders: 5, file: "same.m4b" }]);
  const low = app.add("audiobook", book("Low Tide"));
  await app.searchAndGrab(low.id);
  finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["S/same.m4b"]);
  await app.checkDownloads();
  // A new record, as if the app had only just been installed.
  const later = new App({ ...cfg, dataDir: tempDir() });
  later.store.saveSettings(app.store.settings());
  await later.checkDownloads();
  const high = later.add("audiobook", book("High Tide"));
  assert.equal(await later.searchAndGrab(high.id), false);
  await assert.rejects(later.grab(later.store.releases(high.id)[0]!.id), /already used for another book/);
  assert.equal(later.store.item(high.id).status, "wanted");
});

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

test("a copy found during a grab stops it", async () => {
  const { app, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const list = app.downloader.list.bind(app.downloader);
  app.downloader.list = async (c) => { app.store.updateItem(item.id, { status: "have", path: "/x" }); return list(c); };
  await assert.rejects(app.searchAndGrab(item.id), /changed while/);
  assert.deepEqual([qbit.torrents.length, app.store.item(item.id).status, app.store.downloads().length], [0, "have", 0]);
});

test("a magnet link can't carry a second address", async () => {
  const magnet = `magnet:?xt=urn:btih:${"a".repeat(40)}`;
  const { app, qbit } = await setup(() => [{ title: "Low Tide Mira West M4B", seeders: 5, file: "x", downloadUrl: `${magnet}\nhttp://192.168.1.1/second` }]);
  const item = app.add("audiobook", book("Low Tide"));
  await assert.rejects(app.searchAndGrab(item.id), /don't go through Prowlarr/);
  await assert.rejects(app.prowlarr.fetchTorrent(`${magnet}\r\nhttp://x/`), /doesn't go through/);
  assert.equal(qbit.torrents.length, 0);
  assert.deepEqual(await app.prowlarr.fetchTorrent(`${magnet}&dn=Low Tide`), { magnet: `${magnet}&dn=Low Tide` });
});

test("a missing seeder count is unknown, not zero, and waits for a person", async () => {
  const { app, qbit } = await setup((q) => [{ title: `${q} (Unabridged) M4B`, seeders: 0, file: "a" }, { title: `${q} M4B`, seeders: undefined as any, file: "b" }]);
  const item = app.add("audiobook", book("Low Tide"));
  assert.equal(await app.searchAndGrab(item.id), false);
  assert.deepEqual([app.store.releases(item.id).map((r) => r.seeders), qbit.torrents.length], [[null, 0], 0]);
  assert.match(app.store.item(item.id).note!, /your choice/);
});

test("reused indexer numbers cannot search or fetch a saved result", async () => {
  for (const grab of [true, false]) {
    const { app, prowlarr, settings } = await setup(() => RESULTS);
    settings({ autoSearch: true });
    const item = app.add("audiobook", harbor);
    const [release] = await app.search(item.id);
    const calls = prowlarr.searches.length;
    app.prowlarr.sites = async () => [{ id: 1, name: "Replacement", enabled: true, identity: "different" }];
    if (grab) await assert.rejects(app.grab(release!.id), /indexer changed/);
    else await app.autoSearch(Date.now() + 2 * 86400000);
    assert.equal(prowlarr.searches.length, calls);
    assert.ok(!prowlarr.requests.includes("/1/download"));
    assert.deepEqual(app.store.settings().siteIds, []);
    assert.equal(app.store.settings().autoSearch, false);
    assert.deepEqual(app.store.releases(item.id), []);
  }
});

test("a slow save can't undo a newer one", async () => {
  const { app, settings } = await setup();
  settings({ autoSearch: false, siteIds: [] });
  const url = await serveApp(app);
  const sites = await app.prowlarr.sites();
  let answer = () => {};
  app.prowlarr.sites = () => new Promise((r) => { answer = () => r(sites); });
  const slow = fetch(`${url}/api/settings`, { method: "POST", headers: { "content-type": "application/json", authorization: "Basic " + btoa(":" + app.cfg.password) }, body: JSON.stringify({
    sitesVersion: app.connections.sitesVersion, siteIds: [1], identities: { 1: sites[0]!.identity }, autoSearch: true, ignoreWords: [] }) });
  await new Promise((r) => setTimeout(r, 50));
  settings({ autoSearch: false, siteIds: [] }); // a newer save, though it was off already
  answer();
  assert.equal((await slow).status, 400);
  assert.deepEqual([app.store.settings().autoSearch, app.store.settings().siteIds], [false, []]);
});

test("an indexer added again is a different one", () => {
  const site = { name: "Example", implementation: "Torznab", added: "2026-01-01T00:00:00Z" };
  assert.notEqual(siteIdentity(site), siteIdentity({ ...site, added: "2026-02-01T00:00:00Z" }));
});

test("an edition isn't searched for by name, and both names of a book are", async () => {
  const asked: string[] = [];
  const { app } = await setup((q) => { asked.push(q); return q.includes("Philosopher") ? [{ title: "Harry Potter and the Philosopher's Stone by J K Rowling M4B", seeders: 9, file: "x.m4b", publishDate: "2025-11-04T00:00:00Z" } as any] : []; });
  const item = app.add("audiobook", book("Harry Potter and the Sorcerer’s Stone (Full-Cast Edition)", { authors: ["J.K. Rowling"], year: 2025 }));
  const [found] = await app.search(item.id);
  assert.deepEqual(asked, ["Harry Potter and the Sorcerer's Stone J K Rowling", "Harry Potter and the Philosopher's Stone J K Rowling"]);
  assert.deepEqual([found!.verdict, found!.reasons], ["unsure", ["Doesn't say it's the Full-Cast Edition"]]);
});

test("a Prowlarr redirect within its own address checks permission again", async () => {
  const calls: string[] = [];
  const url = await serve((req, res) => {
    calls.push(req.url!);
    if (req.url === "/first") res.writeHead(302, { location: "/second" }).end();
    else res.end("file");
  });
  const p = new Prowlarr({ url, apiKey: "test-key" }, false);
  await assert.rejects(p.fetchTorrent(url + "/first", () => {
    if (calls.length) throw new Error("Permission changed");
  }), /Permission changed/);
  assert.deepEqual(calls, ["/first"]);
  assert.deepEqual(await p.fetchTorrent(url + "/first"), { file: Buffer.from("file") });
});

test("Prowlarr's redirect to an indexer is followed without its key", async () => {
  const seen: [string, unknown][] = [];
  let prowlarr = "", reached = 0;
  const other = await serve((_q, r) => { reached++; r.end(); });
  const site = await serve((req, res) => {
    seen.push([req.url!, req.headers["x-api-key"]]);
    if (req.url === "/get?passkey=PRIVATE") res.writeHead(302, { location: "/file" }).end();
    else if (req.url === "/file") res.end("file");
    else if (req.url === "/back") res.writeHead(302, { location: prowlarr + "/secret" }).end();
    else if (req.url === "/local") res.writeHead(302, { location: "file:///etc/passwd" }).end();
    else if (req.url === "/magnet") res.writeHead(302, { location: "magnet:?xt=urn:btih:abc" }).end();
    else if (req.url === "/home") res.writeHead(302, { location: other + "/PRIVATE" }).end();
    else if (req.url === "/big") res.end(Buffer.alloc(20_000_001));
    else if (req.url === "/bad") res.writeHead(302, { location: "http://[PRIVATE" }).end();
    else if (req.url === "/cut?PRIVATE") res.destroy();
    else if (/^\/hop[1-9]/.test(req.url!)) res.writeHead(302, { location: req.url === "/hop1" ? "/file" : "/hop" + (Number(req.url!.slice(4)) - 1) }).end();
    else if (req.url === "/loop") res.writeHead(302, { location: "/loop" }).end();
    else if (req.url === "/busy") res.writeHead(429, { "retry-after": "60" }).end();
    else res.writeHead(404).end();
  });
  const calls: string[] = [];
  prowlarr = await serve((req, res) => {
    if (req.url === "/api/v1/indexer") return void res.end(JSON.stringify([{ id: 1, protocol: "usenet", fields: [{ name: "baseUrl", value: site + "/" }] }]));
    calls.push(req.url!);
    if (req.url!.startsWith("/to?")) return void res.writeHead(301, { location: decodeURIComponent(req.url!.slice(4)) }).end();
    res.writeHead(301, { location: site + req.url }).end();
  });
  const p = new Prowlarr({ url: prowlarr, apiKey: "test-key" }, false);
  const get = (path: string, check?: () => void | Promise<void>) => p.fetchTorrent(prowlarr + path, check);
  const to = (url: string) => get("/to?" + encodeURIComponent(url));
  await assert.rejects(get("/file"), /private address/); // not known to be an indexer yet
  await p.sites();
  assert.deepEqual(await get("/get?passkey=PRIVATE"), { file: Buffer.from("file") });
  assert.deepEqual(seen, [["/get?passkey=PRIVATE", undefined], ["/file", undefined]]);
  assert.deepEqual(await get("/magnet"), { magnet: "magnet:?xt=urn:btih:abc" });
  await assert.rejects(get("/back"), /somewhere Fablarr can't use/);
  assert.ok(!calls.includes("/secret"));
  await assert.rejects(get("/local"), /somewhere Fablarr can't use/);
  await assert.rejects(get("/loop"), /Too many redirects/);
  await assert.rejects(get("/busy"), /Too many requests/);
  await assert.rejects(get("/gone?passkey=PRIVATE"), (e: Error) => /from the indexer \(error 404\)/.test(e.message) && !e.message.includes("PRIVATE"));
  const clean = (says: RegExp) => (e: Error) => says.test(e.message) && !/PRIVATE|127\.0/.test(e.message);
  await assert.rejects(get("/home"), clean(/private address/));
  for (const url of [other, other.replace("127.0.0.1", "localhost"), "http://[::1]:1/", "http://[::ffff:127.0.0.1]:1/", "http://192.168.1.1/", "http://2130706433/", "http://169.254.169.254/"])
    await assert.rejects(to(url), clean(/private address/), url);
  assert.equal(reached, 0);
  await assert.rejects(get("/big"), /too big/);
  await assert.rejects(get("/bad"), clean(/somewhere Fablarr can't use/));
  await assert.rejects(get("/cut?PRIVATE"), clean(/Couldn't get the file from the indexer/));
  // Prowlarr's own redirect counts as one of the four.
  assert.deepEqual(await get("/hop3"), { file: Buffer.from("file") });
  await assert.rejects(get("/hop4"), /Too many redirects/);
  for (const allowed of [1, 2]) {
    seen.length = 0;
    let checks = 0;
    await assert.rejects(get("/get?passkey=PRIVATE", async () => { await null; if (checks++ >= allowed) throw new Error("Permission changed"); }), /Permission changed/);
    assert.equal(seen.length, allowed - 1);
  }
});

test("legacy IDs bind once, and first searches share one Prowlarr list", async () => {
  const { app, prowlarr, settings } = await setup();
  settings({ siteIds: [1, 2, 99], identities: undefined, autoSearch: true });
  const item = app.add("ebook", book("Low Tide"));
  await app.search(item.id);
  assert.equal(prowlarr.requests.filter(p => p === "/api/v1/indexer").length, 2); // one shared, and one for the indexer that needed a second try
  assert.deepEqual(app.store.settings().siteIds, [1, 2]);
  assert.ok(app.store.settings().autoSearch && app.store.settings().identities?.[2]);
  app.prowlarr.sites = async () => [];
  await assert.rejects(app.search(item.id), /changed/);
  assert.deepEqual(app.store.settings().siteIds, []);
});

test("a Prowlarr replacement during fetch cannot reach the client", async () => {
  const { app, qbit } = await setup();
  const [r] = await app.search(app.add("audiobook", harbor).id);
  const fetch = app.prowlarr.fetchTorrent.bind(app.prowlarr);
  app.prowlarr.fetchTorrent = async (...args) => {
    const file = await fetch(...args);
    app.prowlarr.sites = async () => [];
    return file;
  };
  await assert.rejects(app.grab(r!.id), /changed/);
  assert.equal(qbit.torrents.length, 0);
});

test("the newest settings attempt wins even when the first lookup finishes first", async () => {
  const { app } = await setup();
  const base = await serveApp(app);
  const list = await app.prowlarr.sites();
  const pending: (() => void)[] = [];
  app.prowlarr.sites = () => new Promise(resolve => pending.push(() => resolve(list)));
  const save = (autoSearch: boolean) => fetch(base + "/api/settings", { method: "POST",
    headers: { authorization: "Basic " + btoa(":test-owner"), "Content-Type": "application/json" },
    body: JSON.stringify({ ...app.store.settings(), sitesVersion: app.connections.sitesVersion, autoSearch }) });
  const first = save(true);
  while (!pending.length) await new Promise(r => setImmediate(r));
  const last = save(false);
  while (pending.length < 2) await new Promise(r => setImmediate(r));
  pending[0]!();
  assert.equal((await first).status, 400);
  pending[1]!();
  assert.equal((await last).status, 200);
  assert.equal(app.store.settings().autoSearch, false);
});

test("one failed alternate title keeps the other answer and a warning", async () => {
  const { app } = await setup(q => [{ title: q + " EPUB", file: q, seeders: 3,
    ...(q.includes("Northern") ? { downloadUrl: "https://other.invalid/" } : {}) }]);
  assert.equal((await app.search(app.add("ebook", book("Northern Lights")).id)).length, 1);
  assert.match(app.indexers.problems[1]!, /through Prowlarr/);
});

test("a disabled indexer stops a redirect before the next fetch", async () => {
  const { app, settings } = await setup();
  let enabled = true, followed = false;
  const url = await serve((req, res) => {
    if (req.url === "/api/v1/indexer") return void res.end(JSON.stringify([{ id: 1, name: "Example Books", protocol: "torrent", enable: enabled }]));
    if (req.url === "/first") {
      enabled = false;
      return void res.writeHead(302, { location: "/second" }).end();
    }
    followed = true;
    res.end();
  });
  await app.saveConnection("prowlarr", { PROWLARR_URL: url, PROWLARR_API_KEY: "test-key" });
  settings();
  const item = app.add("ebook", book("Low Tide"));
  const [release] = app.store.setReleases(item.id, [{ title: "Low Tide", verdict: "match", reasons: [], format: "epub",
    site: "Example Books", siteId: 1, size: 10, seeders: 3, url: url + "/first" }]);
  await assert.rejects(app.grab(release!.id), /changed/);
  assert.equal(followed, false);
});

test("automatic downloads recheck ownership at the client and leave manual choices alone", async () => {
  const { app, settings, qbit } = await setup(() => RESULTS);
  const wanted = app.add("audiobook", { ...harbor, seriesId: "test:series" });
  const add = app.downloader.add.bind(app.downloader);
  let checked = false;
  app.downloader.add = async (...args) => {
    checked = true;
    app.store.addItem("audiobook", { ...harbor, seriesId: "test:series", title: "Tidewater: The Glass Harbor" }, "have", null);
    return add(...args);
  };
  settings({ autoSearch: true });
  await app.autoSearch();
  assert.ok(checked);
  assert.equal(qbit.torrents.length, 0);
  assert.equal(app.store.item(wanted.id).status, "wanted");
  assert.match(app.store.item(wanted.id).note!, /already have this as Tidewater/);
  app.downloader.add = add;
  assert.equal(await app.searchAndGrab(wanted.id), true);
});

test("finding an owned copy during a fetch leaves the indexer available for the next book", async () => {
  const { app, settings, prowlarr, qbit } = await setup(q => q.includes("Harbor") ? RESULTS : []);
  const wanted = app.add("audiobook", { ...harbor, seriesId: "test:series" });
  app.add("audiobook", book("Next Voyage"));
  const fetchTorrent = app.prowlarr.fetchTorrent.bind(app.prowlarr);
  app.prowlarr.fetchTorrent = async (url, check) => {
    app.store.addItem("audiobook", { ...harbor, seriesId: "test:series", title: "Tidewater: The Glass Harbor" }, "have", null);
    return fetchTorrent(url, check);
  };
  settings({ autoSearch: true });
  await app.autoSearch();
  assert.match(app.store.item(wanted.id).note!, /already have this as Tidewater/);
  assert.deepEqual(app.indexers.problems, {});
  assert.ok(prowlarr.searches.some(q => q.get("query")?.includes("Next Voyage")));
  assert.equal(qbit.torrents.length, 0);
});
