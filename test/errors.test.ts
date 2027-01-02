import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import nodeFs, { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { client } from "../src/clients.ts";
import { Detailed, ownerMessage, publicMessage } from "../src/errors.ts";
import { said, unreachable } from "../src/http.ts";
import { Prowlarr } from "../src/prowlarr.ts";
import { usenet } from "../src/usenet.ts";
import { finish, testConfig } from "./fakes.ts";
import { addByHand, book, serve, serveApp, setup, signedIn } from "./setup.ts";

const failed = (code: string, syscall: string, path?: string, dest?: string) => Object.assign(new Error(code + ": " + path), { code, syscall, path, dest });

test("the owner sees which file a system error is about, and nobody else does", async () => {
  const real = await fs.link("/nowhere/a.epub", "/elsewhere/b.epub").catch(e => e);
  for (const [e, expected] of [
    [real, /can't find \/nowhere\/a\.epub or \/elsewhere\/b\.epub.*compose\.yml/],
    [failed("EACCES", "mkdir", "/mnt/media/Books"), /isn't allowed to use \/mnt\/media\/Books.*EACCES/],
    [failed("EROFS", "open", "/mnt/media/Books"), /\/mnt\/media\/Books, as it's read-only/],
    [failed("ENOSPC", "write"), /no space left for a file/],
    [failed("ESTALE", "scandir", "/mnt/media"), /couldn't read or write \/mnt\/media.*network share/],
    [failed("ENOTEMPTY", "rmdir", "/mnt/media/x"), /Something went wrong with \/mnt\/media\/x \(ENOTEMPTY\)/],
  ] as const) {
    assert.match(ownerMessage(e), expected);
    assert.doesNotMatch(publicMessage(e), /\//);
  }
});

test("errors that aren't about local files stay generic for everyone", () => {
  for (const e of [failed("ECONNREFUSED", "connect", "/private?apikey=SECRET"), failed("ENOENT", "getaddrinfo", "/SECRET"),
    failed("ENOENT", "open", "https://example.invalid/SECRET"), Object.assign(new Error("SECRET"), { code: "ERR_X" }), new TypeError("SECRET")]) {
    assert.doesNotMatch(ownerMessage(e), /SECRET/);
    assert.match(publicMessage(e), /^Something went wrong/);
  }
  const e = new Detailed("Short", "Check /mnt/media");
  assert.deepEqual([publicMessage(e), ownerMessage(e)], ["Short", "Short. Check /mnt/media"]);
});

test("an address is shown without its login, path or key, and localhost gets a hint", async () => {
  const url = "http://user:SECRET@localhost:9696/SECRET?apikey=SECRET";
  const e = unreachable("Prowlarr", url, new TypeError("fetch failed"));
  assert.match(ownerMessage(e), /Prowlarr\. Nothing usable answered at http:\/\/localhost:9696\. In Docker.*own container/);
  assert.doesNotMatch(ownerMessage(e), /SECRET/);
  assert.equal(publicMessage(e), "Couldn't reach Prowlarr");
  assert.match(ownerMessage(unreachable("Prowlarr", "http://prowlarr:9696", new DOMException("", "TimeoutError"))), /took too long/);
  const moved = await serve((_q, r) => r.writeHead(302, { location: "/elsewhere" }).end());
  await assert.rejects(new Prowlarr({ url: moved, apiKey: "k" }, true).test(), /sent Fablarr to another address/);
});

test("a service's reason is passed on only if it's a known one", async () => {
  assert.equal(said("API Key Incorrect"), ": API Key Incorrect");
  for (const reason of ["Invalid token abc123", "Connection refused by 192.168.1.16:8080", "see http://example.invalid", { message: "x" }, undefined])
    assert.equal(said(reason), "");
  const url = await serve((_q, r) => r.end(JSON.stringify({ status: false, error: "API Key Incorrect" })));
  const cfg = testConfig({ usenet: { client: "SABnzbd", url, apiKey: "private-key", username: "", password: "" } });
  await assert.rejects(usenet(cfg).test(), /SABnzbd refused the request: API Key Incorrect\./);
});

test("something that isn't the client says so, rather than a code", async () => {
  const url = await serve((_q, r) => r.end("<html>Sign in</html>"));
  for (const type of ["Transmission", "Deluge", "rTorrent"])
    await assert.rejects(client(testConfig({ client: type, qbit: { url, apiKey: "", username: "u", password: "p" } })).test(), new RegExp(type));
  const cfg = testConfig({ usenet: { client: "NZBGet", url, apiKey: "", username: "u", password: "p" } });
  await assert.rejects(usenet(cfg).test(), /not the way NZBGet does/);
});

test("a download Fablarr can't see says where it looked and where the client saved it", async () => {
  const { app, cfg, qbit } = await setup();
  app.add("audiobook", book("Low Tide"));
  finish(addByHand(qbit, "a", "Low Tide Mira West M4B"), cfg.mediaDir, cfg.qbitMediaDir, ["Tide/Low Tide.m4b"]);
  rmSync(cfg.mediaDir + "/Downloads/Audiobooks/Tide", { recursive: true });
  await app.checkDownloads();
  const note = app.store.downloads()[0]!.note!;
  assert.ok(note.includes(cfg.mediaDir + "/Downloads/Audiobooks/Tide/Low Tide.m4b"), note);
  assert.ok(note.includes(cfg.qbitMediaDir + "/Downloads/Audiobooks"), note);
  assert.match(note, /Remote Path Mappings/);
});

test("missing folders are named once", async () => {
  const { app, cfg } = await setup();
  rmSync(cfg.mediaDir + "/Downloads", { recursive: true });
  app.scan();
  assert.equal(app.folders!.split("Check the folders").length, 2);
  for (const d of ["Audiobooks", "Ebooks"]) assert.ok(app.folders!.includes(cfg.mediaDir + "/Downloads/" + d));
});

test("the page shows a path, but the request API and setup don't", async t => {
  const { app } = await setup();
  const url = await serveApp(app);
  const problem = () => { throw failed("EACCES", "open", "/mnt/media/SECRET"); };
  app.search = async () => problem();
  const item = app.add("audiobook", book("Low Tide"));
  const shown = await signedIn(`${url}/api/items/${item.id}/search`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.match((await shown.json() as any).error, /\/mnt\/media\/SECRET/);
  const key = "a-request-key";
  app.store.saveRequestKey(key);
  app.store.asks = problem as any;
  const asked = await fetch(url + "/api/requests/v1/requests", { headers: { "x-api-key": key, "x-person-id": "1", "x-person-name": "Zoe" } });
  assert.equal(asked.status, 400);
  assert.equal((await asked.json() as any).error, "Something went wrong (EACCES)");

  const fresh = new App({ ...testConfig(), password: "" });
  fresh.scan = problem;
  const first = await fetch(await serveApp(fresh) + "/api/setup", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: fresh.password.code, password: "a long enough password" }) });
  assert.doesNotMatch(await first.text(), /SECRET/);
  // Setup's own files are sent before anyone has signed in.
  const page = await serveApp(new App({ ...testConfig(), password: "" }));
  const { readFileSync } = nodeFs;
  t.mock.method(nodeFs, "readFileSync", (...args: Parameters<typeof readFileSync>) => String(args[0]).endsWith("setup.html") ? problem() : readFileSync(...args));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.equal((await (await fetch(page)).json() as any).error, "Something went wrong (EACCES)");
});

test("a book that's gone from the client is still recognized from an older note", async () => {
  const { app, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const t = addByHand(qbit, "a", "Something Else M4B");
  for (const note of ["It's no longer in the download client", "It's no longer in qBittorrent"]) {
    app.store.saveDownload({ hash: t.hash, name: t.name, kind: "audiobook", status: "attention", itemId: item.id, note, progress: 0 });
    await app.setDetails(item.id, { title: "High Tide", authors: ["Mira West"], series: null, seriesNo: null });
    assert.equal(app.store.download(t.hash)?.itemId ?? null, null, note);
  }
});

test("the log never gets a path from the hourly bin check", async () => {
  const { app, cfg } = await setup();
  const layout = app.connections.media(cfg);
  for (const kind of ["Audiobooks", "Ebooks"]) mkdirSync(cfg.mediaDir + "/Recycle/" + kind, { recursive: true });
  await app.saveLayout({ ...layout, deleteBooks: true, audiobook: { ...layout.audiobook, bin: cfg.mediaDir + "/Recycle/Audiobooks", days: 1 },
    ebook: { ...layout.ebook, bin: cfg.mediaDir + "/Recycle/Ebooks", days: 1 } });
  const item = app.store.addItem("ebook", book("Low Tide"), "have", cfg.mediaDir + "/Ebooks/Mira West/Low Tide");
  const id = "2027-01-01-" + randomUUID();
  const file = cfg.mediaDir + "/Recycle/Ebooks/" + id;
  mkdirSync(file);
  writeFileSync(file + "/book.epub", "changed");
  app.store.recycle({ id, at: 0, item, file, stamp: "an earlier one" });
  const e = await app.emptyBin().catch(e => e); // main.ts logs this with publicMessage
  assert.equal(publicMessage(e), "Some books couldn't be deleted");
  assert.ok(app.problems.bin!.includes(file));
});

test("a copy through a linked folder is refused before Fablarr looks for the file", async () => {
  const { app, cfg, qbit } = await setup();
  await app.saveLayout({ ...app.connections.media(cfg), torrent: "copy" });
  app.add("audiobook", book("Low Tide"));
  finish(addByHand(qbit, "a", "Low Tide Mira West M4B"), cfg.mediaDir, cfg.qbitMediaDir, ["Tide/Low Tide.m4b"]);
  rmSync(cfg.mediaDir + "/Downloads/Audiobooks/Tide", { recursive: true });
  symlinkSync(cfg.dataDir, cfg.mediaDir + "/Downloads/Audiobooks/Tide");
  await app.checkDownloads();
  assert.match(app.store.downloads()[0]!.note!, /Use real folders, without symbolic links/);
});
