import assert from "node:assert/strict";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { indexer, Indexers, parseResults, RateLimit, type Direct } from "../src/indexers.ts";
import { fakeIndexer } from "./fakes.ts";
import { book, serve, serveApp, setup, signedIn } from "./setup.ts";

const draft = (url: string) => indexer({ url, key: "private-key", name: "Example", protocol: "torrent" } as Direct);
function enable(app: App, url: string, options: Partial<Direct> = {}) {
  app.store.saveDirect({ ...draft(url), ...options, enabled: true });
  return app.store.direct().at(-1)!;
}

test("a new or changed address stays off, keys never come back and Test only asks for caps", async () => {
  const { app, cfg } = await setup();
  const base = await serveApp(app) + "/api/indexers";
  const fake = fakeIndexer();
  const url = await serve(fake.handler);
  const list = async () => (await signedIn(base)).json() as Promise<Direct[]>;
  const save = async (d: object, suffix = "", method = "POST") => (await signedIn(base + suffix, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(d),
  })).status;
  assert.deepEqual(await list(), []);
  assert.equal(await save({ name: "Example", url, protocol: "torrent", key: "private-key", enabled: true }), 200);
  const first = (await list())[0]!;
  assert.deepEqual([first.enabled, first.priority, first.minimum, first.audiobook, first.ebook], [false, 25, 1, "3030", "7000,7020"]);
  assert.doesNotMatch(JSON.stringify(first), /private-key/);
  assert.equal(await save(first, "/test"), 200);
  assert.equal((await list())[0]!.enabled, false);
  assert.equal(await save({ ...first, enabled: true }), 200);
  const on = (await list())[0]!;
  assert.equal((await list())[0]!.enabled, true);
  assert.deepEqual(fake.calls.map(c => c.searchParams.get("t")), ["caps"]);
  const locked = new App({ ...cfg, locked: true });
  assert.throws(() => locked.checkDirect(on), /locked/);
  assert.equal(await save({ ...on, path: "/other" }), 400);
  assert.equal(await save({ ...on, path: "/other", key: "new" }), 200);
  assert.equal(await save(on), 400);
  const changed = (await list())[0]!;
  assert.equal(changed.enabled, false);
  assert.equal(await save(changed, "", "DELETE"), 200);
  assert.deepEqual(await list(), []);
  assert.equal(fake.calls.length, 1);
});

test("direct and Prowlarr copies of a release are both kept, with dates and the same edition searches", async () => {
  const title = "Northern Lights Mira West M4B";
  const { app, qbit } = await setup(() => [{ title, seeders: 500, file: "other" }]);
  const fake = fakeIndexer(title);
  const direct = enable(app, await serve(fake.handler), { priority: 1 });
  const item = app.add("audiobook", book("The Golden Compass (Full-Cast Edition)", { year: 2025 }));
  const results = await app.search(item.id);
  assert.deepEqual(fake.calls.map(c => c.searchParams.get("q")), ["The Golden Compass Mira West", "Northern Lights Mira West"]);
  assert.equal(fake.calls[0]!.searchParams.get("cat"), "3030");
  assert.ok(fake.times[1]! - fake.times[0]! >= 1950);
  assert.deepEqual(results.map(r => r.siteId), [1, direct.id]); // the second is ruled out by its date
  const r = results[1]!;
  assert.deepEqual([r.siteId, r.seeders, r.published, r.verdict], [direct.id, 6, Date.UTC(2024, 10, 5), "no"]);
  await app.grab(r.id);
  assert.equal(qbit.torrents.length, 1);
  assert.equal(fake.calls.at(-1)!.searchParams.get("b"), "2");
});

test("one indexer can fail or be paused while another answers", async () => {
  const { app } = await setup();
  let hits = 0;
  const d = enable(app, await serve((_, r) => { hits++; r.writeHead(429, { "Retry-After": "600" }).end(); }));
  const item = app.add("ebook", book("Low Tide"));
  for (let i = 0; i < 2; i++) assert.equal((await app.search(item.id)).length, 1);
  assert.equal(hits, 1);
  assert.match(app.indexers.problems[d.id]!, /paused/);
  assert.ok(new RateLimit(new Response("", { headers: { "Retry-After": "600" } })).until >= Date.now() + 599000);
  const manager = new Indexers();
  let failures = 0;
  for (let i = 0; i < 3; i++) await assert.rejects(manager.run(1, async () => { failures++; throw new Error("Offline"); }));
  assert.equal(failures, 2);
});

test("unsafe XML, large replies, cross-origin links and redirects are refused", async () => {
  let hits = 0;
  const other = await serve((_, r) => { hits++; r.end(); });
  const url = await serve((_, r) => r.writeHead(302, { location: other }).end());
  const d = draft(url);
  const parse = (body: string) => parseResults(d, Buffer.from(body));
  for (const bad of ["<!DOCTYPE rss><rss/>", "<rss>&external;</rss>", "<rss>&#42;</rss>", "<rss><item></rss>", "<x>".repeat(60)])
    assert.throws(() => parse(bad));
  assert.throws(() => parse('<error code="100" description="Invalid API key"/>'), /100.*Invalid API key/);
  assert.throws(() => parse(`<rss><item><link>${other}</link></item></rss>`), /links/);
  const manager = new Indexers();
  await assert.rejects(manager.request(d, url, () => {}, true), /leaves/);
  assert.equal(hits, 0);
  const big = draft(await serve((_, r) => r.end("x".repeat(4_000_001))));
  await assert.rejects(manager.query(big, false, () => {}), /too big/);
});

test("switching off during the rate limit stops the next request", async () => {
  const { app, settings } = await setup();
  settings({ siteIds: [] });
  const fake = fakeIndexer();
  const d = enable(app, await serve(fake.handler), { minimum: 7 });
  const item = app.add("audiobook", book("Low Tide"));
  assert.equal(await app.searchAndGrab(item.id), false);
  const grab = app.grab(app.store.releases(item.id)[0]!.id);
  setTimeout(() => app.store.saveDirect({ ...d, enabled: false }), 100);
  await assert.rejects(grab, /switched off/);
  assert.equal(fake.calls.length, 1);
});

test("search starts both indexers before either has answered", { timeout: 5000 }, async () => {
  const { app, settings } = await setup();
  settings({ siteIds: [] });
  const seen: string[] = [];
  const both = Promise.withResolvers<void>();
  for (const name of ["One", "Two"]) {
    const fake = fakeIndexer(name + " EPUB");
    enable(app, await serve(async (req, res) => {
      seen.push(name);
      if (seen.length === 2) both.resolve();
      await both.promise;
      fake.handler(req, res);
    }));
  }
  const results = await app.search(app.add("ebook", book("Low Tide")).id);
  assert.equal(results.length, 2);
  assert.deepEqual(seen.sort(), ["One", "Two"]);
});

test("same-origin and magnet redirects work and recheck permission", async () => {
  const magnet = "magnet:?xt=urn:btih:" + "d".repeat(40);
  const url = await serve((req, res) => res.writeHead(302, { location: req.url === "/" ? "/again" : magnet }).end());
  let checks = 0;
  const result = await new Indexers().request(draft(url), url, () => { checks++; }, true);
  assert.deepEqual(result, { magnet });
  assert.equal(checks, 2);
});

test("clearing one source leaves the other source's choices intact", async () => {
  const { app, settings } = await setup();
  const d = enable(app, await serve(fakeIndexer("Another title M4B").handler));
  const item = app.add("audiobook", book("Low Tide"));
  const results = await app.search(item.id);
  assert.equal(results.length, 2);
  settings({ siteIds: [], identities: {} });
  assert.deepEqual(app.store.releases(item.id).map(r => r.siteId), [d.id]);
  await app.saveConnection("prowlarr", { PROWLARR_URL: "http://other.invalid", PROWLARR_API_KEY: "new" });
  assert.deepEqual(app.store.releases(item.id).map(r => r.siteId), [d.id]);
  app.store.setReleases(item.id, results);
  app.store.saveDirect(d, true);
  assert.deepEqual(app.store.releases(item.id).map(r => r.siteId), [1]);
});

test("a second try looks at Prowlarr's list again", async () => {
  let asked = 0, on = true;
  const { app } = await setup(() => {
    asked++;
    on = false; // switched off in Prowlarr during the first try
    return [];
  });
  const sites = await app.prowlarr.sites();
  app.prowlarr.sites = async () => sites.map((s) => ({ ...s, enabled: on }));
  await assert.rejects(app.search(app.add("audiobook", book("Low Tide")).id));
  assert.equal(asked, 1);
});

test("a rate-limited site slows the queue while healthy sites keep working", async () => {
  const { app, settings } = await setup(() => []);
  let hits = 0;
  enable(app, await serve((_, r) => { hits++; r.writeHead(429, { "Retry-After": "600" }).end(); }));
  settings({ autoSearch: true });
  const items = ["First Light", "Low Tide", "High Tide"].map(title => app.add("ebook", book(title)));
  const checked = () => items.filter(i => app.store.item(i.id).lastSearch).length;
  await app.autoSearch();
  assert.equal(checked(), 1);
  await app.autoSearch();
  assert.equal(checked(), 2);
  assert.equal(hits, 1);
});
