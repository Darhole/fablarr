import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { folderProblem } from "../src/media.ts";
import { tempDir, testConfig } from "./fakes.ts";
import { serve, serveApp, setup, signedIn } from "./setup.ts";

test("connection tests never search, save or return credentials", async () => {
  const { app, prowlarr, qbit } = await setup();
  const url = await serveApp(app);
  const post = (data: object, path = "/test") => signedIn(url + "/api/connections" + path,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  for (const service of ["prowlarr", "qbit"]) assert.equal((await post({ service })).status, 200);
  assert.deepEqual(prowlarr.requests, ["/api/v1/system/status"]);
  assert.deepEqual(qbit.paths, ["/api/v2/auth/login", "/api/v2/app/version"]);
  assert.deepEqual(app.store.connections(), {});
  assert.equal((await post({ service: "prowlarr", PROWLARR_API_KEY: "bad" })).status, 400);
  assert.equal((await post({ service: "qbit", QBIT_PASSWORD: "bad" })).status, 400);
  const page = await (await signedIn(url + "/api/connections")).text();
  assert.doesNotMatch(page, /test-key|"pw"|"u"/);
  assert.equal(JSON.parse(page).fields.QBIT_PASSWORD.saved, true);
  let calls = 0;
  const other = await serve((_req, res) => { calls++; res.end(); });
  for (const data of [{ service: "prowlarr", PROWLARR_URL: other },
    { service: "qbit", QBIT_URL: other, QBIT_USERNAME: "other" },
    { service: "qbit", QBIT_URL: other, QBIT_PASSWORD: "other" }]) {
    for (const path of ["/test", ""]) assert.equal((await post(data, path)).status, 400);
  }
  for (const value of ["file:///etc", "http://user:pw@example.org", other + "?key=1", other + "#x"])
    assert.equal((await post({ service: "prowlarr", PROWLARR_URL: value, PROWLARR_API_KEY: "new" })).status, 400);
  assert.equal(calls, 0);
});

test("changes work immediately, persist, and stay bound to their server", async () => {
  const { app, cfg } = await setup();
  const original = structuredClone(cfg);
  const url = await serve((req, res) => {
    if (req.headers["x-api-key"] === "replacement") return void res.end("[]");
    if (req.headers.authorization === "Bearer replacement") return void res.end("v5.2.0");
    res.writeHead(401).end();
  });
  await app.saveConnection("prowlarr", { PROWLARR_URL: url, PROWLARR_API_KEY: "replacement" });
  assert.deepEqual(app.store.settings().siteIds, []);
  assert.deepEqual(await app.prowlarr.sites(), []);
  await app.saveConnection("qbit", { QBIT_URL: url, QBIT_API_KEY: "replacement", QBIT_MEDIA_DIR: "/books" });
  await app.downloader.test();
  await app.saveConnection("qbit", { QBIT_API_KEY: "" });
  assert.equal(app.cfg.qbit.password, "");
  assert.equal(app.cfg.qbitMediaDir, "/books");
  const again = new App(structuredClone(original));
  await again.downloader.test();
  assert.deepEqual(await again.prowlarr.sites(), []);
  const fixed = new App({ ...original, fixed: ["PROWLARR_URL", "QBIT_URL"] });
  assert.equal(fixed.cfg.prowlarr.apiKey, "test-key");
  assert.equal(fixed.cfg.qbit.apiKey, "");
});

test("Compose values and secret files take precedence without copying secrets into settings", async t => {
  const dir = tempDir();
  const env: Record<string, string> = { DATA_DIR: dir, PROWLARR_URL: "http://pretend", QBIT_URL: "http://pretend",
    QBIT_MEDIA_DIR: "/books", ALLOWED_HOSTS: "fablarr" };
  for (const name of ["APP_PASSWORD", "PROWLARR_API_KEY", "QBIT_USERNAME", "QBIT_PASSWORD", "HARDCOVER_API_KEY"]) {
    writeFileSync(dir + "/" + name, "pretend-secret\n");
    env[name + "_FILE"] = dir + "/" + name;
  }
  const before = process.env;
  process.env = env;
  t.after(() => { process.env = before; });
  const app = new App(loadConfig());
  assert.equal(app.password.code, "");
  assert.ok(await app.password.matches("pretend-secret"));
  assert.deepEqual(app.cfg.allowedHosts, ["fablarr"]);
  await app.saveConnection("prowlarr", { PROWLARR_URL: "http://other", PROWLARR_API_KEY: "other" });
  assert.deepEqual(app.cfg.prowlarr, { url: "http://pretend", apiKey: "pretend-secret" });
  assert.ok(app.connections.page().QBIT_USERNAME?.fixed);
  assert.doesNotMatch(JSON.stringify([app.connections.page(), app.store.connections()]), /pretend-secret/);
});

test("Hardcover test asks for no books and folder checks create nothing", async () => {
  let query = "";
  const url = await serve(async (req, res) => {
    for await (const chunk of req) query += chunk;
    res.end('{"data":{"__typename":"query_root"}}');
  });
  const app = new App(testConfig({ hardcover: { url, apiKey: "" } }));
  await app.connections.test(app.cfg, "hardcover", { HARDCOVER_API_KEY: "Bearer fake" });
  assert.equal(JSON.parse(query).query, "query { __typename }");
  const dir = tempDir();
  assert.match(folderProblem({ ...app.cfg, mediaDir: dir })!, /Downloads\/Audiobooks/);
  mkdirSync(dir + "/Downloads");
  assert.equal(folderProblem(app.cfg), null);
  const qbit = await serve((req, res) => res.end(req.url?.endsWith("/categories") ? '{"Ebooks":{}}' : "[]"));
  await app.saveConnection("qbit", { QBIT_URL: qbit, QBIT_API_KEY: "fake" });
  await app.checkDownloads();
  assert.match(app.categories!, /Audiobooks/);
});

test("a Compose address change clears old sites and a stale page cannot restore them", async () => {
  const { app, cfg, settings } = await setup();
  settings({ autoSearch: true });
  const stale = app.connections.sitesVersion;
  const address = "http://example.invalid/?apikey=MARKER";
  const changed = new App({ ...cfg, fixed: ["PROWLARR_URL", "QBIT_URL"],
    prowlarr: { url: address, apiKey: "fake" }, qbit: { ...cfg.qbit, url: "http://user:MARKER@example.invalid" } });
  assert.deepEqual(changed.store.settings().siteIds, []);
  assert.equal(changed.store.settings().autoSearch, false);
  await changed.saveConnection("prowlarr", { PROWLARR_API_KEY: "other" });
  assert.doesNotMatch(JSON.stringify([changed.connections.page(), changed.store.connections()]), /MARKER/);
  const url = await serveApp(changed);
  const res = await signedIn(url + "/api/settings", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ sitesVersion: stale, siteIds: [1], autoSearch: true }) });
  assert.equal(res.status, 400);
  assert.deepEqual(changed.store.settings().siteIds, []);
});

test("a book catalogue cannot redirect the server elsewhere", async () => {
  let calls = 0;
  const other = await serve((_req, res) => { calls++; res.end("{}"); });
  const audibleUrl = await serve((_req, res) => res.writeHead(302, { location: other }).end());
  const app = new App(testConfig({ audibleUrl }));
  await assert.rejects(app.lookup.series("B000000001"));
  assert.equal(calls, 0);
});

test("the media API saves both mappings together, rejects overlaps and never changes the lock", async () => {
  const app = new App(testConfig({ locked: true }));
  const url = await serveApp(app);
  const read = async () => (await (await signedIn(url + "/api/connections")).json() as any).layout;
  const save = (data: object) => signedIn(url + "/api/media", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const initial = await read();
  const layout = structuredClone(initial);
  layout.ebook.remote = "/other/text";
  layout.audiobook.remote = "/other/audio";
  layout.audiobook.category = "Spoken";
  assert.equal((await save({ ...layout, locked: false })).status, 200);
  assert.equal(app.cfg.locked, true);
  assert.deepEqual(await read(), layout);
  assert.equal((await save({ ...layout, ebook: { ...layout.ebook, downloads: layout.audiobook.library } })).status, 400);
  assert.deepEqual(await read(), layout);
});

test("moving the media root leaves Settings available and pauses downloads until repair", async () => {
  const { app, cfg, qbit, settings } = await setup();
  await app.saveLayout(app.connections.media(cfg));
  settings({ autoSearch: true });
  const next = new App({ ...cfg, layout: undefined, mediaDir: testConfig().mediaDir });
  next.scan();
  assert.match(next.folders!, /paused/);
  await next.checkDownloads();
  assert.deepEqual(qbit.paths, []);
  const url = await serveApp(next);
  const fields = await (await signedIn(url + "/api/connections")).json() as any;
  await next.saveLayout(fields.layout);
  assert.equal(next.folders, null);
  await next.checkDownloads();
  assert.ok(qbit.paths.length);
});

test("Hardcover can be disconnected unless Compose controls the key", async () => {
  const app = new App(testConfig());
  await app.saveConnection("hardcover", { HARDCOVER_API_KEY: "dummy" });
  await app.saveConnection("hardcover", { remove: "yes" });
  assert.equal(app.cfg.hardcover.apiKey, "");
  assert.doesNotMatch(JSON.stringify(app.store.connections()), /dummy/);
  const fixed = new App(testConfig({ fixed: ["HARDCOVER_API_KEY"], hardcover: { url: "https://example.invalid", apiKey: "fixed" } }));
  await fixed.saveConnection("hardcover", { remove: "yes" });
  assert.equal(fixed.cfg.hardcover.apiKey, "fixed");
});

test("only the client media folder can use a Windows path in Compose", t => {
  const before = process.env;
  t.after(() => { process.env = before; });
  process.env = { QBIT_MEDIA_DIR: "D:/Media" };
  assert.equal(loadConfig().qbitMediaDir, "D:\\Media");
  process.env.QBIT_MEDIA_DIR = "\\\\server\\share\\Media";
  assert.equal(loadConfig().qbitMediaDir, process.env.QBIT_MEDIA_DIR);
  process.env.QBIT_MEDIA_DIR = "D:\\Other\\..\\Media";
  assert.throws(loadConfig, /client path/);
  for (const dir of ["/media", "/mnt/media"]) {
    process.env = { MEDIA_DIR: "/" + dir };
    assert.equal(loadConfig().qbitMediaDir, dir);
    assert.equal(loadConfig().mediaDir, dir);
  }
  process.env = { MEDIA_DIR: "D:/Media" };
  assert.throws(loadConfig, /MEDIA_DIR/);
});
