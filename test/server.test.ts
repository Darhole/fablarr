import { signedIn, owner } from "./setup.ts";
// The web API.
import assert from "node:assert/strict";
import { get, request } from "node:http";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { plainText } from "../src/lookup.ts";
import { finish, testConfig } from "./fakes.ts";
import { addByHand, book, harbor, serve, serveApp, setup } from "./setup.ts";

test("the web API is guarded and never shows links or secrets", async () => {
  const { app } = await setup();
  const url = await serveApp(app);
  const post = (p: string, data: unknown, headers = {}) => signedIn(url + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
  const item = (await (await post("/api/items", { kind: "audiobook", book: harbor })).json()) as any;
  const releases = await (await post(`/api/items/${item.id}/search`, {})).text();
  assert.match(releases, /Glass Harbor/);
  assert.doesNotMatch(releases, /download\?|"url"/);
  const sites = await (await signedIn(`${url}/api/sites`)).json() as any[];
  assert.deepEqual(sites.map(s => s.name), ["Example Books", "Another Library"]);
  assert.doesNotMatch(JSON.stringify(sites), /SECRET|fields/);
  assert.doesNotMatch(await (await signedIn(`${url}/api/state`)).text(), /SECRET|test-key|"pw"/);
  assert.equal((await post("/api/scan", {}, { origin: "http://evil.example" })).status, 403);
  assert.equal((await signedIn(`${url}/api/people`, { headers: { origin: "http://evil.example" } })).status, 403);
  assert.equal((await signedIn(`${url}/api/scan`, { method: "POST", body: "{}" })).status, 415);
  assert.equal((await post("/api/items", { kind: "audiobook", book: { ...harbor, authors: [] } })).status, 400);
  const covers = ["data:image/svg+xml," + "x".repeat(900), "http://plain.invalid/x.jpg", "https://img.invalid/x.jpg"];
  const kept = [];
  for (const [i, cover] of covers.entries()) kept.push(((await (await post("/api/items", { kind: "ebook", book: { ...harbor, title: `Cover ${i}`, cover } })).json()) as any).cover);
  assert.deepEqual(kept, [null, null, "https://img.invalid/x.jpg"]);
  app.cfg.allowedHosts = ["books.home"];
  const status = (host: string) => new Promise((r) => get(`${url}/api/state`, { headers: { host, authorization: owner } }, (res) => r(res.resume().statusCode)));
  for (const h of ["192.168.1.50:8787", "[fe80::1]:8787", "mini.local:8787", "localhost", "books.home"]) assert.equal(await status(h), 200, h);
  for (const h of ["evil.example", "192.168.1.50.evil.example", "local"]) assert.equal(await status(h), 403, h);
  app.cfg.password = "letmein";
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { authorization: `Basic ${btoa("x:letmein")}` } })).status, 200);
});

test("the page API gives details, choices and only its own files", async () => {
  const { app } = await setup();
  const item = app.add("audiobook", { ...harbor, description: "A long story" });
  app.store.setReleases(item.id, [{ title: "The Glass Harbor by Mira Holloway MP3", verdict: "unsure", seeders: 5, format: "mp3", reasons: [], site: "x", siteId: 1, size: 1, url: "http://hidden.invalid/" }]);
  const url = await serveApp(app);
  const get = async (p: string) => (await signedIn(url + p)).json() as any;
  const [listed] = (await get("/api/state")).items;
  assert.deepEqual([listed.choices, "description" in listed], [1, false]);
  const { version } = await get("/api/state");
  assert.equal(await get(`/api/state?have=${version}`), null); // nothing new, so nothing is sent
  app.setNarrator(item.id, "Tom Reyes");
  assert.equal((await get(`/api/state?have=${version}`)).items[0].wantNarrator, "Tom Reyes");
  const { version: later } = await get("/api/state");
  app.problems.qbittorrent = "Offline";
  assert.equal((await get(`/api/state?have=${later}`)).problems.qbittorrent, "Offline");
  const full = await get(`/api/items/${item.id}`);
  assert.deepEqual([full.description, full.history.length], ["A long story", 1]);
  assert.doesNotMatch(JSON.stringify(await get(`/api/items/${item.id}/releases`)), /hidden|"url"/);
  assert.equal((await signedIn(`${url}/app.js`)).headers.get("content-type"), "text/javascript; charset=utf-8");
  for (const p of ["/package.json", "/..%2fsrc/main.ts", "/index.html", "/nothing.js"]) assert.equal((await signedIn(url + p)).status, 404, p);
});

test("a broken answer from Prowlarr isn't shown", async () => {
  const prowlarr = await serve((_q, r) => r.end("MARKER {"));
  const url = await serveApp(new App(testConfig({ prowlarr: { url: prowlarr, apiKey: "k" } })));
  assert.doesNotMatch(await (await signedIn(`${url}/api/sites`)).text(), /MARKER/);
});

test("editing details keeps the other authors", async () => {
  const { app } = await setup();
  const item = app.add("ebook", book("Low Tide", { authors: ["Mira West", "Jo Reed"] }));
  const url = await serveApp(app);
  const save = (author: string) => signedIn(`${url}/api/items/${item.id}/details`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Low Tide", author, series: "", seriesNo: "" }) });
  assert.equal((await save("Mira Weste")).status, 200);
  assert.deepEqual(app.store.item(item.id).authors, ["Mira Weste", "Jo Reed"]);
});

test("file names are used exactly as they are", async () => {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const t = addByHand(qbit, "a", "Mystery");
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, [" Set/One.m4b", " Set/Two.m4b"]);
  await app.checkDownloads();
  const url = await serveApp(app);
  const res = await signedIn(`${url}/api/downloads/${t.hash}/assign`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ itemId: item.id, files: [" Set/One.m4b"] }),
  });
  assert.equal(await res.text(), "null");
  assert.equal(app.store.item(item.id).status, "have");
});

test("guessing the password is slow, and doesn't get easier by asking all at once", async () => {
  const app = new App(testConfig({ password: "right" }));
  const url = await serveApp(app);
  const tryIt = async (password?: string) => (await fetch(url, password ? { headers: { authorization: `Basic ${btoa(`x:${password}`)}` } } : {})).status;
  const start = performance.now();
  const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => tryIt(`wrong${i}`)));
  assert.ok(performance.now() - start >= 950);
  assert.deepEqual([answers.filter((a) => a === 401).length, answers.filter((a) => a === 429).length], [5, 7]);
  assert.deepEqual([await tryIt("right"), await tryIt()], [200, 401]);
});

test("huge answers and awkward descriptions can't freeze the app", async () => {
  const url = await serve((_req, res) => {
    const piece = Buffer.alloc(1_000_000, "x");
    const more = () => { while (!res.destroyed && res.write(piece)); };
    res.on("drain", more).on("error", () => {});
    more();
  });
  const app = new App(testConfig({ prowlarr: { url, apiKey: "k" } }));
  await assert.rejects(app.prowlarr.sites());
  await assert.rejects(app.prowlarr.fetchTorrent(`${url}/1/download`), /too big/);
  const start = performance.now();
  plainText("<".repeat(1_000_000));
  plainText("<p".repeat(500_000));
  assert.ok(performance.now() - start < 500);
});

test("site numbers have to be real, and split letters stay whole", async () => {
  const { app } = await setup();
  const url = await serveApp(app);
  const { port } = new URL(url);
  const save = (chunks: Buffer[]) => new Promise((done) => {
    const req = request({ port, method: "POST", path: "/api/settings", headers: { authorization: owner, "content-type": "application/json" } }, (res) => done(res.resume().statusCode));
    chunks.forEach((c, i) => setTimeout(() => (i === chunks.length - 1 ? req.end(c) : req.write(c)), i * 30));
  });
  const body = Buffer.from(JSON.stringify({ sitesVersion: app.connections.sitesVersion, identities: app.store.settings().identities, siteIds: [-2, 0, 1, "4", 1.5], ignoreWords: ["café"] }));
  const middle = body.indexOf(0xc3) + 1; // between the two bytes of the é
  assert.equal(await save([body.subarray(0, middle), body.subarray(middle)]), 200);
  assert.deepEqual([app.store.settings().siteIds, app.store.settings().ignoreWords], [[1], ["café"]]);
});

test("opening Settings shows migrated ticks without reapproving a replacement", async () => {
  const { app, settings } = await setup();
  settings({ identities: undefined });
  const url = await serveApp(app) + "/api/sites";
  const list = async () => (await signedIn(url)).json() as Promise<any[]>;
  const first = (await list())[0];
  assert.equal(first.selected, true);
  app.prowlarr.sites = async () => [{ ...first, identity: "different" }];
  assert.equal((await list())[0].selected, false);
});

test("an unchanged poll skips 5,000 books and 100,000 saved results", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const app = new App(testConfig());
  const db = new DatabaseSync(app.cfg.dataDir + "/fablarr.db");
  db.exec(`
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
    INSERT INTO items(id, kind, key, book, status, addedAt)
      SELECT i, 'ebook', i, json_object('title', 'Book ' || i, 'authors', json_array('Author')), 'wanted', i FROM n;
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM n WHERE i < 100000)
    INSERT INTO releases(itemId, data) SELECT (i % 5000) + 1, '{"verdict":"match"}' FROM n;
  `);
  db.close();
  const base = await serveApp(app);
  const snapshot: any = await (await signedIn(base + "/api/state")).json();
  assert.equal(snapshot.items.length, 5000);
  assert.equal(snapshot.items[0].choices, 20);
  t.mock.method(app.store, "items", () => assert.fail("read all books"));
  t.mock.method(app.store, "choices", () => assert.fail("counted releases"));
  assert.equal(await (await signedIn(base + "/api/state?have=" + snapshot.version)).text(), "null");
  app.store.close();
});

test("each tab of Settings saves only its own part, and works while Prowlarr is away", async () => {
  const { app, settings } = await setup();
  settings({ autoSearch: true, ignoreWords: ["retail"], retention: 9 });
  const { identities } = app.store.settings();
  const url = await serveApp(app);
  const save = async (data: object) => (await signedIn(url + "/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) })).status;
  app.prowlarr.sites = async () => { throw new Error("Away"); };
  assert.equal(await save({ autoSearch: false }), 200);
  assert.equal(await save({ ignoreWords: ["new"] }), 200);
  const saved = app.store.settings();
  assert.deepEqual([saved.autoSearch, saved.ignoreWords, saved.retention, saved.siteIds, saved.identities], [false, ["new"], 9, [1], identities]);
  assert.equal(await save({ siteIds: [1], identities, sitesVersion: app.connections.sitesVersion }), 400); // these need checking
  assert.equal(await save({ siteIds: [] }), 400); // from an old page
  assert.equal(await save({ autoSearch: true, sitesVersion: "old" }), 400);
  assert.equal(app.store.settings().autoSearch, false);
  assert.equal(await save({ autoSearch: true, sitesVersion: app.connections.sitesVersion }), 200);
  assert.equal(await save({ siteIds: [], sitesVersion: app.connections.sitesVersion }), 200);
  assert.deepEqual([app.store.settings().siteIds, app.store.settings().ignoreWords], [[], ["new"]]);
});

test("ping answers without a password, even before setup, and gives nothing else away", async () => {
  const { app } = await setup();
  for (const a of [app, new App({ ...testConfig(), password: "" })]) {
    const url = await serveApp(a);
    const res = await fetch(url + "/ping");
    assert.deepEqual([res.status, await res.json()], [200, { status: "OK" }]);
    assert.equal((await fetch(url + "/ping", { method: "HEAD" })).status, 200);
    assert.notEqual((await fetch(url + "/ping", { method: "POST" })).status, 200);
    assert.notEqual((await fetch(url + "/api/state", { method: "HEAD" })).status, 200);
    for (const p of ["/ping/", "/api/ping", "/api/state"]) assert.ok((await fetch(url + p)).status >= 400, p);
  }
  const url = await serveApp(app);
  const status = await new Promise((r) => get(url + "/ping", { headers: { host: "evil.example" } }, (res) => r(res.resume().statusCode)));
  assert.equal(status, 403);
});
