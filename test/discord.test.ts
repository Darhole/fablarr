// Posting requests to Discord, with a pretend Discord.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { post, webhook } from "../src/discord.ts";
import { Requests } from "../src/requests.ts";
import { Store } from "../src/store.ts";
import type { Book } from "../src/types.ts";
import { book, harbor, serve, serveApp, setup, signedIn } from "./setup.ts";

const URL_ = "https://discord.com/api/webhooks/123/secret-token";
const all = { asked: true, approved: true, declined: true, ready: true };

async function talking(books: Book[] = [harbor]) {
  const s = await setup();
  const posts: any[] = [];
  const answer = { status: 204, headers: {} as Record<string, string> };
  const base = await serve((req, res) => {
    let text = "";
    req.on("data", (d) => (text += d)).on("end", () => {
      posts.push({ path: req.url, ...JSON.parse(text) });
      res.writeHead(answer.status, answer.headers).end();
    });
  });
  const app = new (s.app.constructor as any)({ ...s.cfg, discordUrl: base }) as typeof s.app;
  app.lookup.find = async () => books;
  const requests = new Requests(app);
  const ask = async (id: string, name: string, n = 0): Promise<any> => {
    const person = requests.person(id, name, false);
    const found = (await requests.find(person, "x")) as any;
    return (requests.ask(person, found.books[n].id, "audiobook") as any).request;
  };
  const said = () => posts.map((p) => [p.embeds[0].author.name, p.embeds[0].fields[1].value]);
  return { ...s, app, posts, answer, requests, ask, said };
}

test("only a real Discord webhook address is taken", () => {
  assert.equal(webhook(` ${URL_} `), "123/secret-token");
  assert.equal(webhook("https://canary.discord.com/api/v10/webhooks/123/secret-token?wait=true"), "123/secret-token");
  for (const bad of ["", null, "discord", URL_.replace("https", "http"), URL_.replace("discord.com", "discord.com.example.org"),
    URL_.replace("discord.com", "example.org"), URL_.replace("discord.com", "discord.com:444"), "https://discord.com/api/webhooks/123", URL_ + "/../../x/y/z"])
    assert.throws(() => webhook(bad), /whole webhook address/, String(bad));
});

test("a request is posted when it's made and when the book is ready, once", async () => {
  const { app, ask, posts, said } = await talking();
  app.discord.save(URL_, all);
  await ask("a:1", "Zo%C3%AB");
  await ask("a:2", "Sam");
  await app.discord.work();
  assert.deepEqual(said(), [["New book request", "Zoë"], ["New book request", "Sam"]]);
  assert.equal(posts[0].path, "/api/webhooks/123/secret-token");
  assert.deepEqual(posts[0].allowed_mentions, { parse: [] });
  assert.equal(posts[0].embeds[0].title, "The Glass Harbor (2019)");
  const { id } = app.store.items()[0]!;
  app.store.updateItem(id, { status: "have" });
  await app.discord.work();
  assert.deepEqual(said().slice(2), [["Requested book is in the library", "Zoë, Sam"]]);
  app.store.updateItem(id, { status: "wanted" }); // its file went missing, and came back
  app.store.updateItem(id, { status: "have" });
  await app.discord.work();
  assert.equal(posts.length, 3);
});

test("yes and no are posted when requests wait, and a book that's here already is just ready", async () => {
  const { app, ask, requests, said } = await talking([harbor, book("Low Tide"), book("Ebb")]);
  app.discord.save(URL_, all);
  app.store.saveAskSettings({ ...app.store.askSettings(), askFirst: true });
  const [a, b] = [await ask("a:1", "Zoe"), await ask("a:1", "Zoe", 1)];
  requests.decide(a.id, true, null);
  requests.decide(b.id, false, "Private words");
  await ask("a:1", "Zoe", 2);
  app.store.addItem("audiobook", book("Ebb"), "have", null);
  await app.discord.work();
  assert.deepEqual(said().map(([what]) => what), ["New book request, waiting for approval", "New book request, waiting for approval",
    "Book request approved", "Book request declined", "New book request, waiting for approval", "Requested book is in the library"]);
});

test("nothing is posted for events switched off, or while Discord is off", async () => {
  const { app, ask, posts } = await talking([harbor, book("Low Tide")]);
  await ask("a:1", "Zoe");
  app.store.updateItem(app.store.items()[0]!.id, { status: "have" });
  await app.discord.work();
  app.discord.save(URL_, { ...all, asked: false });
  await ask("a:1", "Zoe", 1);
  await app.discord.work(); // and the book that was ready before isn't news
  assert.equal(posts.length, 0);
});

test("a post waits out trouble, and one Discord refuses doesn't hold up the rest", async () => {
  const { app, ask, answer, posts } = await talking([harbor, book("Low Tide")]);
  app.discord.save(URL_, all);
  await ask("a:1", "Zoe");
  Object.assign(answer, { status: 429, headers: { "retry-after": "60" } });
  await app.discord.work();
  assert.match(app.discord.problem!, /pause/);
  await app.discord.work(Date.now() + 50_000);
  assert.equal(posts.length, 1); // still waiting
  app.discord.save(null, all);
  await app.discord.work(Date.now() + 50_000);
  assert.equal(posts.length, 1); // saving doesn't cut the pause short
  Object.assign(answer, { status: 404, headers: {} });
  await app.discord.work(Date.now() + 61_000);
  assert.match(app.discord.problem!, /Make a new one/);
  answer.status = 400;
  await ask("a:1", "Zoe", 1);
  app.discord.save(null, all); // saving tries again at once
  await app.discord.work();
  assert.equal(posts.length, 4);
  answer.status = 204;
  await app.discord.work();
  assert.equal(posts.length, 4);
});

test("a new webhook gets nothing meant for the old one, nor books that were ready before", async () => {
  const { app, ask, answer, posts } = await talking([harbor, book("Low Tide")]);
  await ask("a:1", "Zoe");
  app.store.updateItem(app.store.items()[0]!.id, { status: "have" });
  app.discord.save(URL_, all); // before the background check notices the book
  answer.status = 500;
  await ask("a:1", "Zoe", 1);
  const sending = app.discord.work();
  app.discord.save(URL_.replace("123", "456"), all);
  await sending;
  answer.status = 204;
  await app.discord.work();
  assert.deepEqual(posts.map((p) => p.path.includes("456")), [false]);
});

test("a post is given up after a day, and removing the webhook drops what's waiting", async () => {
  const { app, ask, answer, posts } = await talking([harbor, book("Low Tide")]);
  app.discord.save(URL_, all);
  answer.status = 500;
  await ask("a:1", "Zoe");
  await app.discord.work();
  await app.discord.work(Date.now() + 25 * 60 * 60 * 1000);
  assert.equal(app.store.nextPost(), undefined);
  await ask("a:1", "Zoe", 1);
  app.discord.remove();
  assert.deepEqual([app.store.nextPost(), app.discord.problem, posts.length], [undefined, null, 1]);
});

test("names and titles can't format, link or ping", () => {
  const ask = { book: book("[Free](https://example.org) *Tide*", { cover: "http://example.org/x.png" }), kind: "ebook" as const, status: "approved" as const };
  const body: any = post("asked", ask, ["<@123> _me_ https://example.org", "x".repeat(500)]);
  assert.equal(body.embeds[0].title, "\\[Free\\](https:\u200b//example.org) \\*Tide\\*");
  assert.match(body.embeds[0].fields[1].value, /^\\<@123\\> \\_me\\_ https:\u200b\/\/example/);
  assert.ok(body.embeds[0].fields[1].value.length < 1024);
  assert.equal(body.embeds[0].thumbnail, undefined);
});

test("the page never gets the webhook back, and errors don't quote it", async () => {
  const { app, answer, posts } = await talking();
  const url = await serveApp(app);
  const call = async (method: string, path: string, data?: unknown) => {
    const res = await signedIn(url + "/api" + path, { method, headers: { "content-type": "application/json" }, ...(data !== undefined && { body: JSON.stringify(data) }) });
    return { code: res.status, text: await res.text() };
  };
  assert.deepEqual(JSON.parse((await call("GET", "/discord")).text), { saved: false, events: all });
  assert.equal((await call("POST", "/discord", { events: all })).code, 400);
  assert.equal((await call("POST", "/discord/test", { url: URL_ })).code, 200);
  assert.match(posts[0].content, /Test from Fablarr/);
  assert.equal((await call("POST", "/discord", { url: URL_, events: { ...all, declined: false } })).code, 200);
  assert.equal((await call("POST", "/discord", { url: "", events: { asked: true } })).code, 200); // blank keeps it
  answer.status = 404;
  const seen = [await call("GET", "/discord"), await call("GET", "/state"), await call("POST", "/discord/test", {})];
  assert.deepEqual(JSON.parse(seen[0]!.text), { saved: true, events: { asked: true, approved: false, declined: false, ready: false } });
  assert.equal(seen[2]!.code, 400);
  assert.ok(seen.every(({ text }) => !text.includes("secret-token")));
  assert.equal((await fetch(url + "/api/discord")).status, 401);
  assert.equal((await call("DELETE", "/discord", {})).code, 200);
  assert.equal(app.store.discord().hook, null);
});

test("books ready before an update aren't announced", async () => {
  const { app, cfg, ask } = await talking();
  await ask("a:1", "Zoe");
  app.store.updateItem(app.store.items()[0]!.id, { status: "have" });
  app.store.close();
  const db = new DatabaseSync(path.join(cfg.dataDir, "fablarr.db"));
  db.exec("ALTER TABLE asks DROP COLUMN told");
  db.close();
  const store = new Store(cfg.dataDir);
  assert.deepEqual([store.newlyReady(), store.asks()[0]!.told], [[], true]);
  store.close();
});
