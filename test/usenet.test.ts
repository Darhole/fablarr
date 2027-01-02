import { zip } from "./zip.ts";
import { folders } from "../src/media.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { parseResults, indexer, type Direct } from "../src/indexers.ts";
import { rank } from "../src/match.ts";
import { checkNzb, finishedFiles, usenet } from "../src/usenet.ts";
import { fakeIndexer, fakeUsenet, newsProwlarr, nzb, testConfig } from "./fakes.ts";
import { book, serve, serveApp, signedIn } from "./setup.ts";

async function news(client: string) {
  const fake = fakeUsenet(client);
  const cfg = testConfig({ prowlarr: { url: await serve(newsProwlarr), apiKey: "private-key" } });
  const app = new App(cfg);
  const site = (await app.prowlarr.sites())[0]!;
  assert.equal(site.protocol, "usenet");
  app.store.saveSettings({ ...app.store.settings(), siteIds: [site.id], identities: { [site.id]: site.identity } });
  const login = { USENET_CLIENT: client, USENET_URL: await serve(fake.handler), ...(client === "SABnzbd"
    ? { USENET_API_KEY: "client-key" } : { USENET_USERNAME: "user", USENET_PASSWORD: "pass" }) };
  await app.connections.test(cfg, "usenet", login);
  await app.saveConnection("usenet", login);
  const item = app.add("ebook", book("Low Tide"));
  return { fake, cfg, app, item };
}

for (const client of ["SABnzbd", "NZBGet"]) {
  test(client + " gets only NZB contents, follows the job across restart and hard-links it", async () => {
    const { fake, cfg, app, item } = await news(client);
    assert.equal(await app.searchAndGrab(item.id), true);
    assert.equal(app.store.releases(item.id)[0]!.seeders, null);
    const job = fake.jobs[0]!;
    assert.equal(job.category, "Ebooks");
    assert.ok(job.body.includes(nzb));
    assert.doesNotMatch(job.body, /private-key|http:/);
    await app.checkDownloads();
    const download = app.store.downloads()[0]!;
    assert.equal(download.progress, 0.5);
    const folder = cfg.mediaDir + "/Downloads/Ebooks/Finished";
    mkdirSync(folder);
    writeFileSync(folder + "/book.epub", "book");
    job.path = "/host/media/Downloads/Ebooks/Finished";
    job.status = client === "SABnzbd" ? "Completed" : "SUCCESS/ALL";
    const again = new App({ ...cfg, locked: true });
    await again.checkDownloads();
    const done = again.store.item(item.id);
    assert.equal(done.status, "have", done.note ?? "");
    assert.equal(statSync(done.path + "/book.epub").ino, statSync(folder + "/book.epub").ino);
    const url = await serveApp(again);
    assert.equal((await signedIn(url + "/api/downloads/" + download.hash + "/files")).status, 200);
    await assert.rejects(usenet(again.cfg).add(Buffer.from(nzb), "Books", "title", () => {}), /locked/);
    assert.equal(fake.jobs.length, 1);
  });

  test(client + " gets the NZB when Prowlarr redirects to the indexer", async () => {
    const { fake, app, item } = await news(client);
    const keys: unknown[] = [];
    const site = await serve((req, res) => {
      keys.push(req.headers["x-api-key"]);
      if (req.url === "/get?apikey=site-key") res.end(nzb); else res.writeHead(404).end();
    });
    const url = await serve((req, res) => {
      if (req.url === "/api/v1/indexer") res.end(JSON.stringify([{ id: 3, name: "News", protocol: "usenet", enable: true, fields: [{ name: "baseUrl", value: site }] }]));
      else if (req.url!.startsWith("/file")) res.writeHead(301, { location: site + "/get?apikey=site-key" }).end();
      else newsProwlarr(req, res);
    });
    await app.saveConnection("prowlarr", { PROWLARR_URL: url, PROWLARR_API_KEY: "private-key" });
    const [found] = await app.prowlarr.sites();
    app.store.saveSettings({ ...app.store.settings(), siteIds: [3], identities: { 3: found!.identity } });
    assert.equal(await app.searchAndGrab(item.id), true);
    assert.deepEqual(keys, [undefined]);
    assert.ok(fake.jobs[0]!.body.includes(nzb));
    assert.doesNotMatch(fake.jobs[0]!.body, /private-key|site-key|http:/);
    const page = await serveApp(app);
    for (const path of ["/api/state", `/api/items/${item.id}/releases`])
      assert.doesNotMatch(await (await signedIn(page + path)).text(), /private-key|site-key/);
  });

  test(client + " accepts direct Newznab, strips metadata and rejects reused IDs", async () => {
    const { app, item, fake } = await news(client);
    app.store.saveSettings({ ...app.store.settings(), siteIds: [] });
    const feed = fakeIndexer("Low Tide Mira West EPUB");
    const url = await serve((req, res) => {
      if (req.url?.startsWith("/file")) res.end(nzb.replace("<file", '<head><meta type="title">private-key</meta></head><file'));
      else feed.handler(req, res);
    });
    const d = indexer({ name: "News", protocol: "usenet", url, key: "private-key" } as Direct);
    app.store.saveDirect({ ...d, enabled: true });
    assert.ok(await app.searchAndGrab(item.id));
    const job = fake.jobs[0]!;
    assert.ok(job.body.includes(nzb));
    assert.doesNotMatch(job.body, /private-key|<head/);
    job.name = "Unrelated job";
    await app.checkDownloads();
    assert.match(app.store.item(item.id).note!, /history.*Match files/);
  });

  test(client + " failures need attention and cannot trigger another grab", async () => {
    const { fake, app, item } = await news(client);
    app.store.saveSettings({ ...app.store.settings(), autoSearch: true });
    await app.autoSearch();
    fake.jobs[0]!.status = client === "SABnzbd" ? "Failed" : "FAILURE/UNPACK";
    await app.checkDownloads();
    await app.autoSearch(Date.now() + 2 * 86400000);
    assert.equal(app.store.item(item.id).status, "attention");
    assert.equal(app.store.downloads()[0]!.status, "attention");
    assert.equal(fake.jobs.length, 1);
    await assert.rejects(app.saveConnection("usenet", { USENET_URL: "http://other.invalid" }), /again/);
    assert.doesNotMatch(JSON.stringify(app.connections.page()), /client-key|"pass"/);
  });
}

test("direct Newznab results show even without a client, and Usenet limits apply before grabbing", async () => {
  const app = new App(testConfig());
  const fake = fakeIndexer("Low Tide Mira West EPUB");
  const d = indexer({ name: "Test", protocol: "usenet", url: await serve(fake.handler), key: "private-key" } as Direct);
  app.store.saveDirect({ ...d, enabled: true });
  const item = app.add("ebook", book("Low Tide"));
  const [result] = await app.search(item.id);
  assert.equal(fake.calls[0]!.searchParams.get("cat"), "7000,7020");
  assert.equal(result!.seeders, null);
  await assert.rejects(app.grab(result!.id), /Usenet client/);
  const base = await serveApp(app);
  const page = await (await signedIn(base + "/api/items/" + item.id + "/releases")).text();
  assert.match(page, /Usenet client/);
  assert.doesNotMatch(page, /private-key|\/file/);
  app.cfg.usenet = { client: "SABnzbd", url: d.url, apiKey: "key", username: "", password: "" };
  app.store.saveSettings({ ...app.store.settings(), retention: 2, minimumAge: 30 });
  await assert.rejects(app.grab(result!.id), /retention/);
  assert.match(app.unavailable({ ...result!, published: Date.now() })!, /Too new/);
  assert.equal(app.unavailable({ ...result!, published: Date.now() - 3600000 }), null);
  assert.equal(fake.calls.length, 1);
  const torrents = [9, 10].map(seeders => ({ ...result!, protocol: "torrent" as const, seeders }));
  const order = (preference?: "none" | "usenet") => rank([...torrents, result!], item, { preference }).map(r => r.seeders);
  assert.deepEqual(order(), [10, 9, null]);
  assert.deepEqual(order("none"), [10, null, 9]);
  assert.deepEqual(order("usenet"), [null, 10, 9]);
});

test("rejects invalid or protected NZBs and unsafe completed paths", () => {
  for (const body of ["<html/>", "<nzb/>", "<!DOCTYPE nzb>" + nzb, nzb.replace("<file", '<meta type="password">secret</meta><file')])
    assert.throws(() => checkNzb(Buffer.from(body)));
  const cfg = testConfig();
  for (const savePath of ["/host/media/Downloads/Ebooks", "/elsewhere", "/host/media/Downloads/Ebooks/../Audiobooks"])
    assert.throws(() => finishedFiles(cfg, "ebook", { savePath, done: true } as any));
});

test("disabling Newznab during the NZB fetch cancels the client call", async () => {
  const { app, item, fake } = await news("SABnzbd");
  app.store.saveSettings({ ...app.store.settings(), siteIds: [] });
  const feed = fakeIndexer("Low Tide Mira West EPUB");
  const url = await serve((req, res) => {
    if (req.url?.startsWith("/file")) {
      const [d] = app.store.direct();
      app.store.saveDirect({ ...d!, enabled: false });
      res.end(nzb);
    } else feed.handler(req, res);
  });
  const d = indexer({ name: "Test", protocol: "usenet", url, key: "private-key" } as Direct);
  app.store.saveDirect({ ...d, enabled: true });
  const [r] = await app.search(item.id);
  await assert.rejects(app.grab(r!.id), /switched off/);
  assert.equal(fake.jobs.length, 0);
  assert.equal(app.store.item(item.id).status, "wanted");
});

test("only the standard external NZB declaration is discarded and the remaining key is refused", () => {
  const declaration = '<!DOCTYPE nzb PUBLIC "-//newzBin//DTD NZB 1.1//EN" "http://www.newzbin.com/DTD/nzb/nzb-1.1.dtd">';
  assert.equal(checkNzb(Buffer.from(declaration + nzb)).toString(), nzb);
  for (const unsafe of [declaration.replace("http:", "file:"), declaration.replace(">", " [ ]>")])
    assert.throws(() => checkNzb(Buffer.from(unsafe + nzb)));
  assert.throws(() => checkNzb(Buffer.from(nzb), "example@invalid"), /key/);
});

test("Newznab password and original post date take precedence", async () => {
  const { app } = await news("SABnzbd");
  const d = indexer({ name: "News", protocol: "usenet", url: "https://example.invalid", key: "secret" } as Direct);
  const [r] = parseResults(d, Buffer.from(`<rss><item><title>Low Tide</title><link>${d.url}/file</link>
    <pubDate>2025-01-01</pubDate><newznab:attr name="usenetdate" value="2020-03-01"/>
    <newznab:attr name="password" value="1"/></item></rss>`));
  assert.equal(r!.published, Date.UTC(2020, 2, 1));
  assert.match(app.unavailable(r!)!, /Password/);
});

test("SABnzbd ENCRYPTED label stops a queue job without retrying", async () => {
  const { app, item, fake } = await news("SABnzbd");
  await app.searchAndGrab(item.id);
  fake.jobs[0]!.labels.push("ENCRYPTED");
  await app.checkDownloads();
  assert.match(app.store.item(item.id).note!, /Encrypted/);
  assert.equal(app.store.item(item.id).status, "attention");
});

for (const mode of ["shared", "pre-existing"]) test(mode + " job folders require explicit file selection", async () => {
  const { app, item, fake, cfg } = await news("SABnzbd");
  const folder = cfg.mediaDir + "/Downloads/Ebooks/Finished";
  if (mode === "pre-existing") mkdirSync(folder);
  await app.searchAndGrab(item.id);
  const job = fake.jobs[0]!;
  job.path = "/host/media/Downloads/Ebooks/Finished";
  job.status = "Completed";
  if (mode === "shared") {
    mkdirSync(folder);
    fake.jobs.push({ ...job, name: "Other job" });
  }
  writeFileSync(folder + "/sample.epub", "book");
  await app.checkDownloads();
  assert.match(app.store.item(item.id).note!, /Match files/);
  const hash = app.store.downloads()[0]!.hash;
  await assert.rejects(app.assign(hash, item.id), /Match files/);
  await app.assign(hash, item.id, ["Finished/sample.epub"]);
  assert.equal(app.store.item(item.id).status, "have");
});

for (const mode of ["shared", "pre-existing"]) test("a single " + mode + " file isn't taken for the job's own", async () => {
  const { app, item, fake, cfg } = await news("NZBGet");
  const file = cfg.mediaDir + "/Downloads/Ebooks/other.epub";
  if (mode === "pre-existing") writeFileSync(file, "another book");
  await app.searchAndGrab(item.id);
  const job = fake.jobs[0]!;
  job.path = "/host/media/Downloads/Ebooks/other.epub";
  job.status = "SUCCESS/ALL";
  if (mode === "shared") {
    writeFileSync(file, "another book");
    fake.jobs.push({ ...job, name: "Other job" });
  }
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "attention");
  assert.match(app.store.item(item.id).note!, /Match files/);
});

for (const client of ["SABnzbd", "NZBGet"]) {
  test(client + " removes only verified history and optionally the imported download", async () => {
    const { fake, cfg, app, item } = await news(client);
    cfg.qbit.username = cfg.qbit.password = "";
    await app.saveRules({ ...app.store.rules(), usenet: true, usenetFiles: client === "NZBGet" });
    await app.searchAndGrab(item.id);
    const job = fake.jobs[0]!;
    await new Promise(resolve => setTimeout(resolve, 10));
    const folder = cfg.mediaDir + "/Downloads/Ebooks/Finished";
    mkdirSync(folder);
    writeFileSync(folder + "/book.epub", "book");
    job.path = "/host/media/Downloads/Ebooks/Finished";
    job.status = client === "SABnzbd" ? "Completed" : "SUCCESS/ALL";
    if (client === "NZBGet") {
      job.status = "SUCCESS/GOOD";
      for (const key of ["par", "unpack", "deleted"] as const) {
        job[key] = key === "deleted" ? "MANUAL" : "FAILURE";
        await app.checkDownloads();
        assert.deepEqual(fake.erased, []);
        assert.equal(fake.jobs.length, 1);
        delete job[key];
      }
    }
    await app.checkDownloads();
    assert.equal(fake.jobs.length, 0, app.problems.cleanup ?? "");
    assert.equal(statSync(app.store.item(item.id).path + "/book.epub").size, 4);
    assert.equal(!!statSync(folder + "/book.epub", { throwIfNoEntry: false }), client === "SABnzbd");
  });
}

for (const client of ["SABnzbd", "NZBGet"]) {
  test(client + " blocks a failed job by indexer, title and size and skips it on the next search", async () => {
    const { fake, app, item } = await news(client);
    app.store.saveSettings({ ...app.store.settings(), retryUsenet: true, autoSearch: true });
    await app.searchAndGrab(item.id);
    if (client === "SABnzbd") fake.jobs[0]!.labels = ["ENCRYPTED"];
    else {
      await app.saveRules({ ...app.store.rules(), usenet: true });
      fake.jobs[0]!.status = "FAILURE/UNPACK";
    }
    await app.checkDownloads();
    assert.equal(app.store.blocks().length, 1);
    assert.equal(fake.jobs.length, 1);
    const [r] = await app.search(item.id);
    assert.equal(r!.verdict, "no");
    assert.match(r!.reasons.join(), /Blocked/);
    const { blocked } = await import("../src/failures.ts");
    assert.equal(blocked({ ...r!, siteId: 4 }, app.store.blocks()), false);
    assert.equal(blocked({ ...r!, size: r!.size + 1 }, app.store.blocks()), false);
  });
}

test("opted-in removal clears only failed Usenet history and leaves unverified files alone", async () => {
  const { app, cfg, fake, item } = await news("SABnzbd");
  app.store.saveSettings({ ...app.store.settings(), retryUsenet: true });
  await app.saveRules({ ...app.store.rules(), usenet: true, usenetFiles: true });
  await app.searchAndGrab(item.id);
  const folder = cfg.mediaDir + "/Downloads/Ebooks/Failed";
  mkdirSync(folder);
  writeFileSync(folder + "/partial.epub", "keep");
  fake.jobs[0]!.path = "/host/media/Downloads/Ebooks/Failed";
  fake.jobs[0]!.status = "Failed";
  await app.checkDownloads();
  assert.equal(fake.jobs.length, 0);
  assert.equal(statSync(folder + "/partial.epub").size, 4);
  assert.equal(app.store.item(item.id).status, "attention");
});

test("Usenet Move leaves a zip and any unpacked originals alone, without a cleanup receipt", async () => {
  for (const unpacked of [false, true]) {
    const { fake, cfg, app, item } = await news("SABnzbd");
    cfg.layout = { audiobook: folders(cfg, "audiobook"), ebook: folders(cfg, "ebook"), usenet: "move" };
    await app.searchAndGrab(item.id);
    const job = fake.jobs[0]!;
    await app.checkDownloads();
    await new Promise(resolve => setTimeout(resolve, 10));
    const folder = cfg.mediaDir + "/Downloads/Ebooks/Finished";
    mkdirSync(folder);
    const data = zip(["book.epub"]);
    writeFileSync(folder + "/book.zip", data);
    if (unpacked) writeFileSync(folder + "/book.epub", "unpacked");
    job.path = "/host/media/Downloads/Ebooks/Finished";
    job.status = "Completed";
    await app.checkDownloads();
    const done = app.store.item(item.id);
    assert.equal(done.status, "have", done.note ?? "");
    assert.equal(readFileSync(done.path + "/book.epub", "utf8"), unpacked ? "unpacked" : "contents of book.epub");
    assert.deepEqual(readFileSync(folder + "/book.zip"), data);
    if (unpacked) assert.equal(readFileSync(folder + "/book.epub", "utf8"), "unpacked");
    assert.equal(app.store.sent(app.store.downloads()[0]!.hash)!.receipt, undefined);
  }
});

test("UNC jobs share parent folders across case changes but not sibling names", async () => {
  const { fake, cfg, app, item } = await news("SABnzbd");
  cfg.qbitMediaDir = "\\\\Server\\Share";
  cfg.qbit.username = cfg.qbit.password = "";
  await app.saveRules({ ...app.store.rules(), usenet: true, usenetFiles: true });
  await app.searchAndGrab(item.id);
  const job = fake.jobs[0]!;
  await new Promise(resolve => setTimeout(resolve, 10));
  const folder = cfg.mediaDir + "/Downloads/Ebooks/Books";
  mkdirSync(folder);
  writeFileSync(folder + "/book.epub", "book");
  job.path = "\\\\server\\SHARE\\Downloads\\Ebooks\\Books";
  job.status = "Completed";
  const other = { ...job, name: "Other job" };
  fake.jobs.push(other);
  for (const path of ["./", "D:/Books", "/data/Books"]) {
    other.path = path;
    let complete = true;
    const jobs = await usenet(cfg).jobs((_, ok) => complete = ok);
    assert.equal(complete, false);
    assert.equal([...jobs.values()][0]!.uncertain, true);
  }
  for (const name of ["BOOKS", "Ebooks", "Books2"]) {
    other.path = "//server/second/" + name;
    const jobs = await usenet(cfg).jobs();
    assert.equal([...jobs.values()][0]!.uncertain, name !== "Books2");
  }
  other.path = "//server/second/BOOK.epub";
  const [current] = (await usenet(cfg).jobs()).values();
  assert.ok(current?.mayAlias?.("\\\\server\\share\\downloads\\ebooks\\books\\book.epub"));
  for (const suffix of ["", "/books", "/BOOKS/sub", "/Books2"]) {
    other.path = "//Server/share/downloads/ebooks" + suffix;
    const jobs = await usenet(cfg).jobs();
    assert.equal([...jobs.values()][0]!.shared, suffix !== "/Books2");
  }
  await app.checkDownloads();
  assert.equal(fake.jobs.length, 1);
  assert.equal(statSync(app.store.item(item.id).path + "/book.epub").size, 4);
  assert.ok(!statSync(folder + "/book.epub", { throwIfNoEntry: false }));
});

test("Move leaves Windows files alone while a torrent uses them", async () => {
  const { folders } = await import("../src/media.ts");
  const { torrent } = await import("../src/download.ts");
  const { fake, cfg, app, item } = await news("NZBGet");
  cfg.qbitMediaDir = "D:\\Media";
  cfg.layout = { audiobook: folders(cfg, "audiobook"), ebook: folders(cfg, "ebook"), usenet: "move" };
  await app.searchAndGrab(item.id);
  const job = fake.jobs[0]!;
  await new Promise(resolve => setTimeout(resolve, 10));
  const folder = cfg.mediaDir + "/Downloads/Ebooks/Finished";
  mkdirSync(folder);
  writeFileSync(folder + "/book.epub", "book");
  job.path = "d:/Media/Downloads/Ebooks/Finished";
  job.status = "SUCCESS/ALL";
  app.downloader.all = async () => [torrent("a".repeat(40), "Other", "D:/MEDIA/downloads", 1, true, false)];
  app.downloader.files = async () => [{ name: "EBOOKS\\Finished\\Book.epub", size: 4, wanted: true }];
  await app.checkDownloads();
  assert.match(app.store.item(item.id).note!, /Other jobs may share/);
  assert.equal(statSync(folder + "/book.epub").size, 4);
});
