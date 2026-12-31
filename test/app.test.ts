import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import path from "node:path";
import { after, test } from "node:test";
import { App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Prowlarr } from "../src/prowlarr.ts";
import { createWebServer } from "../src/server.ts";
import type { Book } from "../src/types.ts";
import { fakeProwlarr, fakeQbit, finish, listen, noDetails, testConfig, type FakeRelease } from "./fakes.ts";

const open: { close(): unknown }[] = [];
after(() => open.forEach((s) => s.close()));

const harbor: Book = {
  title: "The Glass Harbor", subtitle: null, authors: ["Mira J. Holloway"], narrators: ["Tom Reyes"], series: "Tidewater", seriesNo: "2",
  seriesId: null, year: 2019, cover: null, sourceId: "test:1", ...noDetails,
};
const RESULTS: FakeRelease[] = [
  { title: "The Glass Harbor by Mira J. Holloway [ENG / M4B]", seeders: 40, file: "few.m4b" },
  { title: "Tidewater 02 - The Glass Harbor by Mira J. Holloway (Tom Reyes) [M4B]", seeders: 80, file: "many.m4b" },
  { title: "The Glass Harbor by Mira J. Holloway [MP3]", seeders: 900, file: "mp3.mp3" },
];

async function setup(results: FakeRelease[] = RESULTS) {
  const prowlarr = await fakeProwlarr(() => results);
  const qbit = await fakeQbit();
  open.push(prowlarr, qbit);
  const cfg = testConfig({ prowlarr: { url: prowlarr.url, apiKey: "test-key" }, qbit: { url: qbit.url, apiKey: "", username: "u", password: "pw" } });
  const app = new App(cfg);
  const enable = (o = {}) => app.store.saveSettings({ autoSearch: false, siteIds: [1], ignoreWords: [], ...o });
  return { app, cfg, prowlarr, qbit, enable };
}

test("searches, downloads the best match and imports it", async () => {
  const { app, cfg, qbit, enable } = await setup();
  enable();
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
  // Only these calls exist: nothing can pause, move or delete a torrent.
  assert.deepEqual([...new Set(qbit.paths)].sort(), ["/api/v2/auth/login", "/api/v2/torrents/add", "/api/v2/torrents/files", "/api/v2/torrents/info"]);
});

test("searches nothing until a site is switched on", async () => {
  const { app, prowlarr } = await setup();
  const item = app.add("audiobook", harbor);
  await assert.rejects(app.searchAndGrab(item.id), /No sites/);
  app.store.saveSettings({ autoSearch: true, siteIds: [], ignoreWords: [] });
  await app.autoSearch();
  assert.equal(prowlarr.searches.length, 0);
});

test("asks Prowlarr only for the chosen sites and drops results from others", async () => {
  const { app, prowlarr, enable } = await setup([...RESULTS, { title: "The Glass Harbor by Mira Holloway M4B", seeders: 9999, file: "x", indexerId: 2 }]);
  enable();
  const list = await app.search(app.add("audiobook", harbor).id);
  assert.deepEqual(prowlarr.searches.map((s) => [s.getAll("indexerIds"), s.getAll("categories")]), [[["1"], ["3030"]]]);
  assert.ok(list.every((r) => r.siteId === 1));
  app.store.saveSettings({ autoSearch: false, siteIds: [], ignoreWords: [] });
  await assert.rejects(app.grab(list[0]!.id), /switched off/);
});

test("automatic search is off by default and runs once a day per book", async () => {
  const { app, prowlarr, enable } = await setup([]);
  enable();
  app.add("audiobook", harbor);
  await app.autoSearch();
  assert.equal(prowlarr.searches.length, 0);
  enable({ autoSearch: true });
  await app.autoSearch();
  await app.autoSearch();
  assert.equal(prowlarr.searches.length, 2); // title and author, then title alone
  await app.autoSearch(Date.now() + 25 * 60 * 60 * 1000);
  assert.equal(prowlarr.searches.length, 4);
});

test("an unclear result waits for a person", async () => {
  const { app, qbit, enable } = await setup([RESULTS[2]!]);
  enable();
  const item = app.add("audiobook", harbor);
  assert.equal(await app.searchAndGrab(item.id), false);
  assert.equal(qbit.torrents.length, 0);
  assert.match(app.store.item(item.id).note!, /your choice/);
});

test("won't follow a link that leaves Prowlarr", async () => {
  const { prowlarr } = await setup();
  const p = new Prowlarr({ url: prowlarr.url, apiKey: "test-key" }, false);
  await assert.rejects(p.fetchTorrent("http://site.invalid/x"), /doesn't go through/);
  await assert.rejects(p.fetchTorrent(`${prowlarr.url}/1/redirect`), /Redirect/);
});

test("while locked, nothing can search, fetch or add a torrent", async () => {
  const { app, cfg, prowlarr, qbit, enable } = await setup();
  enable({ autoSearch: true });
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
  await assert.rejects(locked.qbit.add({ magnet: "magnet:?xt=urn:btih:" + "a".repeat(40) }, "Audiobooks", "/x"), /locked/);
  await locked.checkDownloads();
  assert.deepEqual([prowlarr.requests.length, qbit.torrents.length], before);
  assert.ok(!qbit.paths.includes("/api/v2/torrents/add"));
  assert.equal((await locked.prowlarr.sites()).length, 2); // the list of sites still works
});

test("is locked unless the server says otherwise", () => {
  for (const [value, expected] of [[undefined, true], ["", true], ["true", true], ["off", true], ["on", false]] as const) {
    if (value === undefined) delete process.env.TRACKER_ACCESS;
    else process.env.TRACKER_ACCESS = value;
    assert.equal(loadConfig().locked, expected, String(value));
  }
});

test("picks up torrents added by hand", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", harbor);
  const add = (name: string, n: string) => {
    const t = { hash: n.repeat(40), name, category: "Audiobooks", save_path: "/host/media/Downloads/Audiobooks", progress: 0, state: "downloading", files: [] };
    qbit.torrents.push(t);
    return t;
  };
  finish(add("Mira J. Holloway - Tidewater 02 - The Glass Harbor", "a"), cfg.mediaDir, cfg.qbitMediaDir, ["H/h.m4b"]);
  finish(add("Something Else Entirely", "b"), cfg.mediaDir, cfg.qbitMediaDir, ["S/s.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "have");
  assert.equal(app.store.download("b".repeat(40))!.status, "unmatched");
  finish(add("Low Water by Mira Holloway", "c"), cfg.mediaDir, cfg.qbitMediaDir, ["L/l.m4b"]);
  await app.checkDownloads();
  const later = app.add("audiobook", { ...harbor, title: "Low Water", seriesNo: "4" });
  await app.checkDownloads();
  assert.equal(app.store.item(later.id).status, "have"); // matched once the book was added
  const other = app.add("audiobook", { ...harbor, title: "Low Tide", seriesNo: "3" });
  await app.assign("b".repeat(40), other.id);
  assert.equal(app.store.item(other.id).status, "have");
});

test("a removed torrent or an existing folder needs attention", async () => {
  const { app, cfg, qbit, enable } = await setup();
  enable();
  const item = app.add("audiobook", harbor);
  await app.searchAndGrab(item.id);
  const t = qbit.torrents.pop()!;
  await app.checkDownloads();
  assert.match(app.store.item(item.id).note!, /no longer/);
  assert.ok(!existsSync(path.join(cfg.mediaDir, "Audiobooks/Mira J. Holloway")));
  qbit.torrents.push(t);
  app.ignore(t.hash);
  assert.equal(app.store.item(item.id).status, "wanted");
});

test("the web API is guarded and never shows links or secrets", async () => {
  const { app, enable } = await setup();
  enable();
  const server = createWebServer(app);
  const url = await listen(server);
  open.push(server);
  const post = (p: string, data: unknown, headers = {}) => fetch(url + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
  const item = (await (await post("/api/items", { kind: "audiobook", book: harbor })).json()) as any;
  const releases = await (await post(`/api/items/${item.id}/search`, {})).text();
  assert.match(releases, /Glass Harbor/);
  assert.doesNotMatch(releases, /download\?|"url"/);
  assert.equal(await (await fetch(`${url}/api/sites`)).text(), '[{"id":1,"name":"Example Books","enabled":true},{"id":2,"name":"Another Library","enabled":true}]');
  assert.doesNotMatch(await (await fetch(`${url}/api/state`)).text(), /SECRET|test-key|"pw"/);
  assert.equal((await post("/api/scan", {}, { origin: "http://evil.example" })).status, 403);
  assert.equal((await fetch(`${url}/api/scan`, { method: "POST", body: "{}" })).status, 415);
  assert.equal((await post("/api/items", { kind: "audiobook", book: { ...harbor, authors: [] } })).status, 400);
  const covers = ["data:image/svg+xml," + "x".repeat(900), "http://plain.invalid/x.jpg", "https://img.invalid/x.jpg"];
  const kept = [];
  for (const [i, cover] of covers.entries()) kept.push(((await (await post("/api/items", { kind: "ebook", book: { ...harbor, title: `Cover ${i}`, cover } })).json()) as any).cover);
  assert.deepEqual(kept, [null, null, "https://img.invalid/x.jpg"]);
  app.cfg.allowedHosts = ["books.home"];
  const status = (host: string) => new Promise((r) => get(`${url}/api/state`, { headers: { host } }, (res) => r(res.resume().statusCode)));
  for (const h of ["192.168.1.50:8787", "[fe80::1]:8787", "mini.local:8787", "localhost", "books.home"]) assert.equal(await status(h), 200, h);
  for (const h of ["evil.example", "192.168.1.50.evil.example", "local"]) assert.equal(await status(h), 403, h);
  app.cfg.password = "letmein";
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { authorization: `Basic ${btoa("x:letmein")}` } })).status, 200);
});

const guided = (title: string, verdict: "match" | "unsure" | "no", seeders: number) => ({ title, verdict, seeders, format: "m4b", reasons: [], site: "x", siteId: 1, size: 1, url: "http://hidden.invalid/" });

test("choosing an edition or fixing details judges saved results again", async () => {
  const { app } = await setup();
  const item = app.add("audiobook", harbor);
  const a = "The Glass Harbor by Mira J. Holloway";
  app.store.setReleases(item.id, [guided(`${a} (Tom Reyes) M4B`, "match", 5), guided(`${a} M4B`, "match", 90), guided("Something else", "no", 900)]);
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

test("one box set can fill several wanted books", async () => {
  const { app, cfg, qbit } = await setup();
  const one = app.add("audiobook", harbor);
  const two = app.add("audiobook", { ...harbor, title: "Low Tide", seriesNo: "3" });
  const t = { hash: "d".repeat(40), name: "Tidewater box set", category: "Audiobooks", save_path: "/host/media/Downloads/Audiobooks", progress: 0, state: "downloading", files: [] };
  qbit.torrents.push(t);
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

test("the page API gives details, choices and only its own files", async () => {
  const { app } = await setup();
  const item = app.add("audiobook", { ...harbor, description: "A long story" });
  app.store.setReleases(item.id, [guided("The Glass Harbor by Mira Holloway MP3", "unsure", 5)]);
  const server = createWebServer(app);
  const url = await listen(server);
  open.push(server);
  const get = async (p: string) => (await fetch(url + p)).json() as any;
  const [listed] = (await get("/api/state")).items;
  assert.deepEqual([listed.choices, "description" in listed], [1, false]);
  const full = await get(`/api/items/${item.id}`);
  assert.deepEqual([full.description, full.history.length], ["A long story", 1]);
  assert.doesNotMatch(JSON.stringify(await get(`/api/items/${item.id}/releases`)), /hidden|"url"/);
  assert.equal((await fetch(`${url}/app.js`)).headers.get("content-type"), "text/javascript; charset=utf-8");
  for (const p of ["/package.json", "/..%2fsrc/main.ts", "/index.html", "/nothing.js"]) assert.equal((await fetch(url + p)).status, 404, p);
});

test("scanning lists what's already in the library", async () => {
  const { app, cfg, enable } = await setup();
  enable();
  const dir = path.join(cfg.mediaDir, "Audiobooks/Mira J. Holloway/Tidewater/02 - The Glass Harbor");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "book.m4b"), "x");
  app.scan();
  app.scan();
  assert.deepEqual(app.store.items().map((i) => [i.title, i.series, i.seriesNo, i.status]), [["The Glass Harbor", "Tidewater", "2", "have"]]);
  assert.equal(app.add("audiobook", harbor).status, "have");
});
