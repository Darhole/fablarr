// Books that people ask for through another app.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Book } from "../src/types.ts";
import { request } from "node:http";
import { App } from "../src/app.ts";
import { createWebServer } from "../src/server.ts";
import { listen, testConfig } from "./fakes.ts";
import { book, harbor, serveApp, setup, signedIn } from "./setup.ts";

const KEY = "request-key";
const zoe = "silo:7:a", sam = "silo:8:a", boss = "silo:1:a";

/** An app that answers every lookup with `books`, and a way to call it as a person. */
async function asking(books: Book[] = [harbor]) {
  const s = await setup();
  s.app.store.saveRequestKey(KEY);
  s.app.lookup.find = async (_query, wait = Infinity, waitForBackup = Infinity) => {
    assert.ok(wait + waitForBackup <= 7000); // as the plugin expects
    return books;
  };
  const url = await serveApp(s.app);
  const call = async (person: string, method: string, path: string, data?: unknown) => {
    const res = await fetch(`${url}/api/requests/v1${path}`, {
      method, body: data === undefined ? null : JSON.stringify(data),
      headers: { "content-type": "application/json", "x-api-key": KEY, "x-person-id": person, "x-person-name": "Zo%C3%AB", "x-person-admin": String(person === boss) },
    });
    return { code: res.status, ...((await res.json()) as any) };
  };
  const find = async (person: string) => (await call(person, "GET", "/find?q=x")).books;
  const ask = async (person: string, n = 0, kind = "audiobook") => call(person, "POST", "/requests", { bookId: (await find(person))[n].id, kind });
  const page = async (path: string, data: unknown) => (await signedIn(`${url}/api${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) })).status;
  return { ...s, url, call, find, ask, page };
}
const many = Array.from({ length: 12 }, (_, i) => book(`Tide ${"abcdefghijkl"[i]}`));

test("asking adds the book, and asking again changes nothing", async () => {
  const { app, ask, call, find } = await asking();
  const first = await ask(zoe);
  assert.deepEqual([first.code, first.request.status, first.request.canWithdraw, first.me.name, first.me.limit.left], [200, "looking", true, "Zoë", 9]);
  const again = await ask(zoe);
  assert.deepEqual([again.request.id, again.me.limit.left, app.store.items().length], [first.request.id, 9, 1]);
  assert.deepEqual((await find(zoe))[0].audiobook, { status: "looking", mine: true });
  assert.equal((await find(zoe))[0].ebook, null);
  app.store.updateItem(app.store.items()[0]!.id, { status: "have" });
  const { requests } = await call(zoe, "GET", "/requests");
  assert.deepEqual([requests[0].status, requests[0].canWithdraw], ["available", false]);
  assert.equal((await call(zoe, "DELETE", `/requests/${first.request.id}`)).code, 409);
});

test("a book someone else wants is joined for free, and stays until nobody wants it", async () => {
  const { app, ask, call, find } = await asking();
  const first = await ask(zoe);
  assert.deepEqual((await find(sam))[0].audiobook, { status: "looking", mine: false });
  const joined = await ask(sam);
  assert.equal(joined.me.limit.left, 10);
  assert.equal((await call(sam, "DELETE", `/requests/${first.request.id}`)).code, 404); // not theirs
  assert.equal((await call(zoe, "DELETE", `/requests/${first.request.id}`)).me.limit.left, 10);
  assert.equal(app.store.items().length, 1);
  assert.equal((await call(sam, "DELETE", `/requests/${joined.request.id}`)).code, 200);
  assert.deepEqual([app.store.items(), (await call(sam, "GET", "/requests")).requests], [[], []]);
});

test("a request never touches a book the owner added", async () => {
  const { app, ask, call, find } = await asking();
  app.store.saveAskSettings({ ...app.store.askSettings(), askFirst: true });
  const { request } = await ask(zoe); // waiting, and then the owner adds it
  app.add("audiobook", harbor);
  const { requests, me } = await call(zoe, "GET", "/requests");
  assert.deepEqual([requests[0].status, me.limit.left], ["looking", 10]);
  await call(zoe, "DELETE", `/requests/${request.id}`);
  assert.equal(app.store.items().length, 1);

  app.store.saveAskSettings({ ...app.store.askSettings(), askFirst: false });
  app.store.removeItem(app.store.items()[0]!.id);
  const second = await ask(sam);
  app.store.removeItem(app.store.items()[0]!.id); // the owner says no, then adds it after all
  app.add("audiobook", harbor);
  assert.equal((await call(sam, "GET", "/requests")).requests[0].status, "declined");
  assert.equal((await call(sam, "DELETE", `/requests/${second.request.id}`)).code, 409);
  assert.deepEqual((await find(sam))[0].audiobook, { status: "looking", mine: false });
  const followed = await ask(sam);
  assert.deepEqual([followed.request.status, followed.me.limit.left], ["looking", 10]);
  await call(sam, "DELETE", `/requests/${followed.request.id}`);
  assert.equal(app.store.items().length, 1);
});

test("someone waiting follows a book that's approved for someone else", async () => {
  const { app, ask, call, page } = await asking();
  app.store.saveAskSettings({ ...app.store.askSettings(), askFirst: true });
  const first = await ask(zoe);
  await ask(sam);
  await page(`/asks/${first.request.id}/approve`, {});
  assert.equal((await call(zoe, "GET", "/requests")).me.limit.left, 9);
  await call(zoe, "DELETE", `/requests/${first.request.id}`); // before Sam or the owner looks again
  const { me, requests } = await call(sam, "GET", "/requests");
  assert.deepEqual([app.store.items().length, requests[0].status, me.limit.left], [1, "looking", 10]);
  await call(sam, "DELETE", `/requests/${requests[0].id}`);
  assert.equal(app.store.items().length, 0);
});

test("a lowered limit says when there's really a place again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { ask, call, page } = await asking(many);
  await ask(zoe, 0);
  t.mock.timers.tick(3600e3);
  const second = await ask(zoe, 1);
  await page("/people", { id: zoe, allowed: true, max: 1 });
  const { limit } = (await call(zoe, "GET", "/requests")).me;
  assert.deepEqual([limit.left, limit.nextAt], [0, second.request.askedAt + 7 * 24 * 3600e3]);
});

test("a download that needs attention can't be withdrawn", async () => {
  const { app, ask, call } = await asking();
  const { request } = await ask(zoe);
  app.store.updateItem(app.store.items()[0]!.id, { status: "attention" });
  assert.equal((await call(zoe, "DELETE", `/requests/${request.id}`)).code, 409);
  assert.equal((await call(zoe, "GET", "/requests")).me.limit.left, 9);
});

test("withdrawing during an automatic search doesn't pause the others", async () => {
  const { app, ask, call, settings } = await asking(many);
  settings({ autoSearch: true });
  const { request } = await ask(zoe);
  await ask(zoe, 1);
  const search = app.autoSearch();
  await call(zoe, "DELETE", `/requests/${request.id}`);
  await search;
  await app.autoSearch();
  assert.equal(app.store.items()[0]!.status, "downloading");
  assert.doesNotMatch(JSON.stringify(app.store.history()), /paused/);
});

test("the limit holds for a week, has exceptions and leaves out the admin", async (t) => {
  const { ask, page } = await asking(many);
  for (let i = 0; i < 10; i++) assert.equal((await ask(zoe, i, i % 2 ? "ebook" : "audiobook")).code, 200);
  const over = await ask(zoe, 10);
  assert.deepEqual([over.code, over.error], [409, "You've used all your requests for now"]);
  for (let i = 0; i < 11; i++) assert.equal((await ask(boss, i)).code, 200);
  assert.equal((await ask(zoe, 1)).code, 200); // the admin's, so joined for free
  assert.equal(await page("/people", { id: zoe, allowed: true, max: 11 }), 200);
  assert.equal((await ask(zoe, 11)).code, 200);
  assert.equal(await page("/people", { id: zoe, allowed: true, max: null }), 200);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 7 * 24 * 3600e3 + 1000 });
  assert.equal((await ask(zoe, 11, "ebook")).me.limit.left, 9);
});

test("only people who are allowed can ask", async () => {
  const { app, ask, call, page } = await asking();
  await call(zoe, "GET", "/requests");
  app.store.saveAskSettings({ ...app.store.askSettings(), newPeople: false });
  assert.deepEqual([(await ask(zoe)).code, (await ask(sam)).code, (await ask(boss)).code], [200, 403, 200]);
  assert.equal(await page("/people", { id: sam, allowed: true, max: null }), 200);
  assert.equal((await ask(sam)).code, 200);
});

test("requests can wait for a yes", async () => {
  const { app, ask, call, find, page, url } = await asking(many);
  app.store.saveAskSettings({ ...app.store.askSettings(), askFirst: true });
  const a = await ask(zoe, 0), b = await ask(zoe, 1);
  assert.deepEqual([a.request.status, a.me.limit.left, app.store.items().length], ["waiting", 9, 0]);
  assert.equal((await find(sam))[0].audiobook, null); // others aren't told
  assert.equal((await ask(boss, 2)).request.status, "looking");
  const { asks } = (await (await signedIn(`${url}/api/state`)).json()) as any;
  assert.deepEqual(asks.map((x: any) => [x.title, x.name]), [["Tide b", "Zoë"], ["Tide a", "Zoë"]]);
  assert.equal(await page(`/asks/${a.request.id}/approve`, {}), 200);
  assert.equal(await page(`/asks/${b.request.id}/decline`, { reason: "Not this one" }), 200);
  assert.equal(await page(`/asks/${b.request.id}/approve`, {}), 400);
  const { me, requests } = await call(zoe, "GET", "/requests");
  assert.deepEqual(requests.map((r: any) => [r.status, r.reason]), [["declined", "Not this one"], ["looking", null]]);
  assert.equal(me.limit.left, 9);
  // Taking a book off the list says so.
  app.store.removeItem(app.store.findItem("audiobook", many[0]!)!.id);
  assert.equal((await call(zoe, "GET", "/requests")).requests[1].reason, "It was taken off the list");
});

test("the request key and the password each open only their own part", async () => {
  const { app, url, call, find } = await asking([{ ...harbor, cover: "http://plain.invalid/x.jpg" }]);
  app.cfg.password = "letmein";
  const status = async (path: string, headers: Record<string, string>) => (await fetch(url + path, { headers })).status;
  const password = { authorization: `Basic ${btoa("x:letmein")}` };
  assert.equal(await status("/api/requests/v1/check", { "x-api-key": KEY }), 200);
  assert.equal(await status("/api/requests/v1/check", password), 401);
  for (const p of ["/", "/api/state", "/api/people", "/api/requests/v1/../../state", "/api/requests/v1/%2e%2e/%2e%2e/state", "/api/requests/v1", "//api/requests/v1/check"])
    assert.equal(await status(p, { "x-api-key": KEY }), 401, p);
  for (const p of ["/state", "/people", "/items/1"]) assert.equal((await call(zoe, "GET", p)).code, 404, p);
  assert.equal((await call("", "GET", "/requests")).code, 400);
  assert.equal((await call(zoe, "POST", "/requests", { bookId: "made up", kind: "audiobook" })).code, 404);
  for (const bookId of [undefined, "", [(await find(zoe))[0].id]]) assert.equal((await call(zoe, "POST", "/requests", { bookId, kind: "audiobook" })).code, 400);
  const bare = await fetch(`${url}/api/requests/v1/requests/1`, { method: "DELETE", headers: { "x-api-key": KEY, "x-person-id": zoe } });
  assert.equal(bare.status, 404); // it needs no content type, as it has no body
  const [found] = await find(zoe);
  assert.deepEqual([found.cover, "sourceId" in found], [null, false]);
  const start = performance.now();
  assert.equal(await status("/api/requests/v1/check", { "x-api-key": "wrong" }), 401);
  assert.ok(performance.now() - start >= 950);
  app.store.saveRequestKey(null);
  assert.equal(await status("/api/requests/v1/check", { "x-api-key": "" }), 401);
  assert.equal(await status("/api/requests/v1/check", {}), 401);
});

test("everyone waiting follows a book once its title is corrected, or it's found under another name", async () => {
  const { app, cfg, ask, call, page } = await asking([book("Low Tide"), book("The Shining")]);
  app.store.saveAskSettings({ newPeople: true, askFirst: true, maxAsks: 10, askDays: 7 });
  const typo = app.add("audiobook", book("Low Tyde"));
  for (const person of [zoe, sam]) await ask(person);
  await app.setDetails(typo.id, { title: "Low Tide", authors: ["Mira West"], series: null, seriesNo: null });
  for (const person of [zoe, sam]) {
    const { requests, me } = await call(person, "GET", "/requests");
    assert.deepEqual([requests[0].status, me.limit.left], ["looking", 10]);
    await call(person, "DELETE", `/requests/${requests[0].id}`);
  }
  assert.equal(app.store.item(typo.id).title, "Low Tide"); // the owner's own book stays

  for (const person of [zoe, sam]) await ask(person, 1);
  const dir = path.join(cfg.mediaDir, "Audiobooks/Mira West/Shining");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "b.m4b"), "x");
  app.scan();
  assert.equal(await page(`/asks/${(await call(zoe, "GET", "/requests")).requests[0].id}/approve`, {}), 200);
  for (const person of [zoe, sam]) {
    const { requests, me } = await call(person, "GET", "/requests");
    assert.deepEqual([requests[0].status, me.limit.left], ["available", 10]);
  }
});

test("the owner makes, changes and turns off the key on the page", async () => {
  const { app, url } = await setup().then(async (s) => ({ ...s, url: await serveApp(s.app) }));
  const own = async (method: string, path: string) => {
    const res = await signedIn(`${url}/api${path}`, { method, headers: { "content-type": "application/json" }, ...(method === "GET" ? {} : { body: "{}" }) });
    return (await res.json()) as any;
  };
  const check = async (key: string) => (await fetch(`${url}/api/requests/v1/check`, { headers: { "x-api-key": key } })).status;
  assert.equal((await own("GET", "/people")).key, null);
  assert.equal(await check("anything"), 401);
  const { key: first } = await own("POST", "/request-key");
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.deepEqual([(await own("GET", "/people")).key, await check(first)], [first, 200]);
  const { key: second } = await own("POST", "/request-key");
  assert.notEqual(second, first);
  assert.deepEqual([await check(first), await check(second)], [401, 200]);
  assert.doesNotMatch(JSON.stringify(await own("GET", "/state")), new RegExp(second));
  await own("DELETE", "/request-key");
  assert.deepEqual([await check(second), app.store.requestKey()], [401, null]);
});

test("checking in again saves nothing, and a new name is kept", async () => {
  const { app, call } = await asking();
  await call(zoe, "GET", "/requests");
  const before = app.store.revision();
  await call(zoe, "GET", "/requests");
  assert.equal(app.store.revision(), before);
  app.store.seePerson(zoe, "Zoë B", false);
  assert.deepEqual(app.store.people().map((p) => p.name), ["Zoë B"]);
});

test("says which kinds each result suits", async () => {
  const { find, ask } = await asking([
    { ...book("Low Tide"), recorded: true }, { ...book("Salt Year"), recorded: false },
    { ...book("Low Tide (Full-Cast Edition)"), recorded: true }, { ...book("Half Moon"), recorded: false },
  ]);
  await ask(zoe, 3); // a book on the list as an audiobook must exist as one
  assert.deepEqual((await find(zoe)).map((b: any) => b.kinds), [["audiobook", "ebook"], ["ebook"], ["audiobook"], ["audiobook", "ebook"]]);
});

test("results say how many books their series has, without waiting long", async () => {
  const tide = { series: "Tidewater", seriesId: "B000000001", seriesNo: "2" }, slow = { series: "Slow", seriesId: "B000000002", seriesNo: "1" };
  const { app, find } = await asking([book("Low Tide", tide), book("Slow Book", slow), book("Alone")]);
  const asked: string[] = [];
  app.lookup.series = async (id) => {
    asked.push(id);
    if (id === slow.seriesId) return new Promise(() => {});
    return ["1", "2", "2.5", "7"].map((seriesNo, i) => book(`Tide ${i}`, { seriesNo }));
  };
  const quick = await app.withSeriesTotals([book("Low Tide", tide), book("Slow Book", slow)], 50);
  assert.deepEqual(quick.map((b) => b.seriesTotal), [7, null]);
  assert.deepEqual((await find(zoe)).map((b: any) => b.seriesTotal), [7, null, null]);
  assert.equal(asked.length, 2); // remembered, and a slow one isn't asked again straight away
  app.store.forgetOldReleases(Date.now() + 61 * 24 * 60 * 60 * 1000);
  assert.equal(app.store.series().size, 0);
});

test("one profile cannot occupy every catalogue lookup", async () => {
  const { app, call } = await asking();
  const wait = Promise.withResolvers<Book[]>();
  const started = Promise.withResolvers<void>();
  let count = 0;
  app.lookup.find = () => {
    if (++count === 2) started.resolve();
    return wait.promise;
  };
  const find = (id: string) => call(id, "GET", "/find?q=x");
  const first = [find(zoe), find(zoe)];
  await started.promise;
  assert.equal((await find(zoe)).code, 429);
  wait.resolve([harbor]);
  await Promise.all(first);
  assert.equal((await find(sam)).code, 200);
  for (let i = 0; i < 28; i++) assert.equal((await find(zoe)).code, 200);
  assert.equal((await find(zoe)).code, 429);
});

test("access revoked while a request is being sent takes effect before it changes anything", async t => {
  const app = new App(testConfig({ password: "" }));
  await app.password.save(app.password.code, "new-password", true);
  app.store.saveRequestKey(KEY);
  const owner = "Basic " + btoa("owner:new-password");
  const server = createWebServer(app);
  t.after(() => { server.close(); });
  const url = await listen(server);
  app.lookup.find = async () => [harbor];
  const result = await (await fetch(url + "/api/requests/v1/find?q=x", { headers: { "x-api-key": KEY, "x-person-id": zoe } })).json() as any;
  const ask = { bookId: result.books[0].id, kind: "ebook" };
  async function during(path: string, data: object, revoke: () => Promise<void> | void) {
    const started = Promise.withResolvers<void>();
    server.once("request", req => req.once("readable", () => started.resolve()));
    const answer = Promise.withResolvers<number>();
    const req = request(url + path, { method: "POST", headers: { authorization: owner, "x-api-key": KEY,
      "x-person-id": zoe, "content-type": "application/json" } }, res => answer.resolve(res.resume().statusCode!));
    req.write("{");
    await started.promise;
    await revoke();
    req.end(JSON.stringify(data).slice(1));
    return answer.promise;
  }
  const path = "/api/requests/v1/requests";
  assert.equal(await during(path, ask, () => app.store.savePerson(zoe, false, null)), 403);
  assert.equal(await during(path, ask, () => app.store.saveRequestKey(null)), 401);
  assert.deepEqual(app.store.items(), []);
  assert.equal(await during("/api/request-key", {}, () => app.password.save("new-password", "changed-password", false)), 401);
  assert.equal(app.store.requestKey(), null);
});

test("a stale approval cannot take ownership of an admin's book", async () => {
  const { app, ask, call, page } = await asking();
  app.store.saveAskSettings({ ...app.store.askSettings(), askFirst: true });
  const { request } = await ask(zoe);
  const owned = app.add("audiobook", harbor);
  assert.equal(await page(`/asks/${request.id}/approve`, {}), 400);
  assert.equal((await call(zoe, "GET", "/requests")).me.limit.left, 10);
  assert.equal((await call(zoe, "DELETE", "/requests/" + request.id)).code, 200);
  assert.equal(app.store.item(owned.id).status, "wanted");
});

test("repeated requests and withdrawals are limited separately for each profile", async () => {
  const { call, find } = await asking();
  const data = { bookId: (await find(zoe))[0].id, kind: "ebook" };
  for (let i = 0; i < 15; i++) {
    const { request } = await call(zoe, "POST", "/requests", data);
    assert.equal((await call(zoe, "DELETE", "/requests/" + request.id)).code, 200);
  }
  assert.equal((await call(zoe, "POST", "/requests", data)).code, 429);
  assert.equal((await call(sam, "POST", "/requests", data)).code, 200);
});

test("large request lists fit Silo and keep the full quota across pages", async () => {
  const { app, ask, call } = await asking();
  const first = await ask(zoe);
  for (let i = 0; i < 220; i++) {
    app.store.addAsk({ person: zoe, key: String(i), kind: "ebook", book: book("é".repeat(5000) + i),
      status: "waiting", itemId: null, added: false, counts: false });
  }
  const page = await call(zoe, "GET", "/requests");
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 2 ** 21);
  assert.equal(page.me.limit.left, 9);
  const next = await call(zoe, "GET", "/requests?before=" + page.requests.at(-1).id);
  assert.equal(next.requests.at(-1).id, first.request.id);
  assert.equal(page.requests.length + next.requests.length, 221);
  assert.equal(next.me.limit.left, 9);
});

test("adding and Library Card recognize a series prefix, including requests awaiting approval", async () => {
  const series = { series: "Percy Jackson and the Olympians", seriesId: "audible123", seriesNo: "4" };
  const listed = book("Percy Jackson and the Battle of the Labyrinth", series);
  const local = book("The Battle of the Labyrinth", { ...series, sourceId: "test:2" });
  const { app, ask, find } = await asking([listed]);
  app.store.saveAskSettings({ ...app.store.askSettings(), askFirst: true });
  assert.equal((await ask(zoe)).request.status, "waiting");
  const item = app.store.addItem("audiobook", local, "have", null);
  assert.equal(app.add("audiobook", listed).id, item.id);
  assert.deepEqual((await find(zoe))[0].audiobook, { status: "available", mine: true });
  assert.deepEqual((await find(sam))[0].audiobook, { status: "available", mine: false });
  assert.equal((await ask(sam)).request.status, "available");
  assert.equal(app.store.findItem("ebook", listed), null);
  assert.equal(app.store.items().length, 1);
});

test("Library Card shows an owned copy even when the longer title was already requested", async () => {
  const series = { series: "Percy Jackson and the Olympians", seriesId: "audible123", seriesNo: "3" };
  const listed = book("Percy Jackson and the Titan's Curse", series);
  const { app, ask, find, call, settings, prowlarr, qbit } = await asking([listed]);
  const first = await ask(zoe);
  assert.equal(first.request.status, "looking");
  const wanted = app.store.items()[0]!;
  const local = app.store.addItem("audiobook", book("The Titan's Curse", { ...series, seriesId: null }), "have", null);
  app.store.updateBook(local.id, book(local.title, series));
  assert.equal(app.add("audiobook", listed).id, local.id);
  assert.deepEqual((await find(zoe))[0].audiobook, { status: "available", mine: true });
  assert.deepEqual((await find(sam))[0].audiobook, { status: "available", mine: false });
  const repeat = await ask(zoe);
  assert.equal(repeat.request.id, first.request.id);
  assert.equal(repeat.request.status, "available");
  const list = await call(zoe, "GET", "/requests");
  assert.equal(list.requests[0].status, "available");
  assert.equal(list.me.limit.left, first.me.limit.left);
  settings({ autoSearch: true });
  await app.autoSearch();
  assert.equal(prowlarr.searches.length, 0);
  assert.equal(qbit.torrents.length, 0);
  assert.equal(app.store.item(wanted.id).note, "You already have this as The Titan's Curse");
  await app.search(wanted.id);
  assert.ok(prowlarr.searches.length);
});

test("My Requests uses series details added to Wanted after the request", async () => {
  const listed = book("Compass and the Voyage");
  const { app, ask, call } = await asking([listed]);
  assert.equal((await ask(zoe)).request.status, "looking");
  const series = { series: "Compass and the Stars", seriesId: "series:1", seriesNo: "3" };
  app.store.updateBook(app.store.items()[0]!.id, { ...listed, ...series });
  app.store.addItem("audiobook", book("The Voyage", series), "have", null);
  assert.equal((await call(zoe, "GET", "/requests")).requests[0].status, "available");
  assert.equal((await ask(zoe)).request.status, "available");
});

test("a request follows a manual match and the old title can be requested again", async () => {
  const { app, ask, find } = await asking([book("North"), book("South")]);
  const first = await ask(zoe);
  const item = app.store.items()[0]!;
  app.store.updateItem(item.id, { status: "have", path: "/one" });
  await app.matchBook(item.id, book("South"));
  const found = await find(zoe);
  assert.equal(found[0].audiobook, null);
  assert.deepEqual(found[1].audiobook, { status: "available", mine: true });
  assert.equal((await ask(zoe, 1)).request.id, first.request.id);
  assert.equal((await ask(zoe)).request.status, "looking");
});

test("a requester still finds their book under the title they asked for after the owner edits it", async () => {
  const { app, ask, find } = await asking([book("Low Tide"), book("Ebb")]);
  const first = await ask(zoe);
  const { id } = app.store.items()[0]!;
  app.store.updateItem(id, { status: "have", path: "/one" });
  await app.setDetails(id, { title: "Ebb", authors: ["Mira West"], series: null, seriesNo: null });
  const mine = { status: "available", mine: true };
  assert.deepEqual((await find(zoe)).map((b: any) => [b.title, b.audiobook]), [["Low Tide", mine], ["Ebb", mine]]);
  assert.equal((await ask(zoe)).request.id, first.request.id);
  assert.equal(app.store.items().length, 1);
  assert.equal(app.store.asks(zoe)[0]!.book.title, "Low Tide");
});

test("a waiting request follows a book found under the catalogue's name by its first lookup", async () => {
  const listed = book("Compass and the Voyage", { series: "Compass and the Stars", seriesId: "C1", seriesNo: "3" });
  const { app, ask, call } = await asking([listed]);
  app.store.saveAskSettings({ newPeople: true, askFirst: true, maxAsks: 10, askDays: 7 });
  const { id } = app.store.addItem("audiobook", { ...book("The Voyage"), genres: undefined } as any, "have", "/v");
  assert.equal((await ask(zoe)).request.status, "waiting");
  await app.setDetails(id, { title: "The Voyage", authors: ["Mira West"], series: "Mine", seriesNo: "1" });
  app.lookup.find = async () => [{ ...listed, title: "The Voyage" }];
  await app.fillDetails();
  assert.equal((await call(zoe, "GET", "/requests")).requests[0].status, "available");
});
