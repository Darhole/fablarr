import assert from "node:assert/strict";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { client } from "../src/clients.ts";
import { Locked } from "../src/config.ts";
import { testConfig } from "./fakes.ts";
import { serve } from "./setup.ts";

const hash = "a".repeat(40);
const category = "Spoken";
const dir = "/seed/audio";
const file = Buffer.from("pretend");
const magnet = "magnet:?xt=urn:btih:" + hash;

for (const dir of ["/seed/audio", "D:\\Seed\\Audio", "\\\\Server\\Share\\Audio"])
for (const type of ["Transmission", "Deluge", "rTorrent"]) {
  test(type + " checks the login, lists only selected downloads and sends the right folder " + dir, async () => {
    const reported = type === "Deluge" ? dir.toLowerCase().replaceAll("\\", "/") : dir;
    const calls: string[] = [];
    const url = await serve(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const json = (value: unknown) => res.end(JSON.stringify(value));
      if (type !== "Deluge") assert.equal(req.headers.authorization, "Basic " + btoa("user:secret"));
      if (type === "Transmission" && !req.headers["x-transmission-session-id"])
        return void res.writeHead(409, { "X-Transmission-Session-Id": "session" }).end();
      if (type === "rTorrent") {
        const method = body.split("<methodName>")[1]!.split("</methodName>")[0]!;
        calls.push(method);
        const xml = (v: any): string => "<value>" + (Array.isArray(v) ? "<array><data>" + v.map(xml).join("") + "</data></array>"
          : typeof v === "string" ? "<string>" + v + "</string>" : "<i8>" + v + "</i8>") + "</value>";
        if (method.startsWith("load.")) {
          assert.ok(body.includes("d.directory.set=" + dir.replaceAll("\\", "/")));
          assert.ok(body.includes("d.custom1.set=" + category));
        }
        const value = method === "system.client_version" ? "0.9.8" : method === "d.multicall2"
          ? [[hash, "A", dir, category, 42, 42, 1, 0, 1, 0], [hash, "B", dir, "Other", 0, 42, 0, 0, 0, 0]]
          : method === "f.multicall" ? [["a.epub", 42, 1]] : 0;
        return void res.end("<methodResponse><params><param>" + xml(value) + "</param></params></methodResponse>");
      }
      const { method, params, arguments: args } = JSON.parse(body);
      calls.push(method);
      if (type === "Transmission") {
        assert.equal(req.headers["x-transmission-session-id"], "session");
        if (method === "torrent-add") {
          assert.equal(args["download-dir"], dir);
          assert.deepEqual(args.labels, [category]);
          assert.equal(args.filename ?? args.metainfo, args.filename ? magnet : file.toString("base64"));
        }
        const torrents = args.ids ? [{ files: [{ name: "a.epub", length: 42 }], fileStats: [{ wanted: true }] }]
          : [{ hashString: hash, name: "A", labels: [category], downloadDir: dir, percentDone: 1, status: 6, error: 0 }, { labels: ["Other"] }];
        return void json({ result: "success", arguments: { version: "4.0", torrents, "torrent-added": {} } });
      }
      if (method === "auth.login") {
        assert.deepEqual(params, ["secret"]);
        res.setHeader("Set-Cookie", "_session_id=madeup; HttpOnly");
      } else assert.equal(req.headers.cookie, "_session_id=madeup");
      if (method.startsWith("core.add_")) assert.equal(params.at(-1).download_location, dir);
      const result = method === "core.get_torrents_status" ? { [hash]: { name: "A", save_path: reported, progress: 100, state: "Seeding" }, invalid: { save_path: "./" }, other: { save_path: dir.startsWith("/") ? "/Seed/Audio" : dir + "2" } }
        : method === "core.get_torrent_status" ? { files: [{ index: 0, path: "a.epub", size: 42 }], file_priorities: [1] } : true;
      json({ result });
    });
    const cfg = testConfig({ qbitMediaDir: "/seed" });
    const app = new App(cfg);
    const values = { QBIT_MEDIA_DIR: dir, QBIT_CLIENT: type, QBIT_URL: url, QBIT_USERNAME: type === "Deluge" ? "" : "user", QBIT_PASSWORD: "secret" };
    await app.connections.test(cfg, "qbit", values);
    assert.deepEqual(calls, type === "Transmission" ? ["session-get"] : type === "Deluge" ? ["auth.login", "web.connected"] : ["system.client_version"]);
    await app.saveConnection("qbit", values);
    await app.saveLayout({
      audiobook: { library: cfg.mediaDir + "/audio", downloads: cfg.mediaDir + "/seed", category, remote: dir, naming: "title" },
      ebook: { library: cfg.mediaDir + "/books", downloads: cfg.mediaDir + "/incoming", category: "Text", remote: "/seed/text", naming: "series" },
    });
    const again = new App(testConfig({ dataDir: cfg.dataDir, mediaDir: cfg.mediaDir }));
    assert.equal(again.cfg.client, type);
    const list = await again.downloader.list(category);
    assert.equal(list.length, 1);
    assert.deepEqual([list[0]!.done, list[0]!.savePath], [true, reported]);
    assert.deepEqual(await again.downloader.files(hash), [{ name: "a.epub", size: 42, wanted: true }]);
    await again.downloader.add({ file }, category, dir);
    await again.downloader.add({ magnet }, category, dir);
    const count = calls.length;
    await assert.rejects(client({ ...cfg, locked: true }).add({ file }, category, dir), Locked);
    if (type === "rTorrent") await assert.rejects(again.downloader.add({ file }, "label;command", dir), /simple/);
    await assert.rejects(again.connections.test(again.cfg, "qbit", { QBIT_URL: url + "/other" }), /again/);
    assert.equal(calls.length, count);
    assert.doesNotMatch(JSON.stringify(again.connections.page()), /secret/);
  });
}

test("changing client requires a fresh login and redirects never receive it", async () => {
  let seen = false;
  const other = await serve((_req, res) => { seen = true; res.end(); });
  const url = await serve((_req, res) => res.writeHead(307, { location: other }).end());
  const app = new App(testConfig({ qbit: { url, username: "user", password: "secret", apiKey: "" } }));
  await assert.rejects(app.saveConnection("qbit", { QBIT_CLIENT: "Transmission" }), /again/);
  for (const type of ["Transmission", "Deluge", "rTorrent"])
    await assert.rejects(client({ ...app.cfg, client: type }).test(), /reach/);
  assert.equal(seen, false);
});

test("client login and session retries respect a revoked permission", async () => {
  for (const type of ["Transmission", "Deluge", "qBittorrent"]) {
    let allowed = true, count = 0;
    const url = await serve((_req, res) => {
      count++;
      allowed = false;
      if (type === "Transmission") return void res.writeHead(409, { "X-Transmission-Session-Id": "new" }).end();
      res.setHeader("Set-Cookie", "session=test");
      res.end(type === "Deluge" ? '{"result":true}' : "Ok.");
    });
    const c = client(testConfig({ client: type, qbit: { url, username: "u", password: "p", apiKey: "" } }));
    await assert.rejects(c.add({ file }, category, dir, () => { if (!allowed) throw new Error("revoked"); }), /revoked/);
    assert.equal(count, 1);
  }
});

test("Transmission refuses a job labelled as both formats", async () => {
  const url = await serve((_req, res) => res.end(JSON.stringify({ result: "success", arguments: {
    torrents: [{ labels: ["Audiobooks", "Ebooks"], hashString: hash }] } })));
  const cfg = testConfig({ client: "Transmission" });
  cfg.qbit.url = url;
  await assert.rejects(client(cfg).list("Audiobooks"), /both book labels/);
});

test("Deluge renews an expired session and shares a single inventory", async () => {
  let calls = 0, logins = 0;
  const url = await serve(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (JSON.parse(body).method === "auth.login") {
      res.setHeader("Set-Cookie", "id=" + ++logins);
      return void res.end('{"result":true}');
    }
    res.end(++calls === 1 ? '{"error":{"code":1}}' : '{"result":{}}');
  });
  const app = new App(testConfig());
  await app.saveConnection("qbit", { QBIT_CLIENT: "Deluge", QBIT_PASSWORD: "dummy", QBIT_URL: url });
  await app.checkDownloads();
  assert.equal(app.problems.qbittorrent, null);
  assert.deepEqual([calls, logins], [2, 2]);
  await app.checkDownloads();
  assert.equal(calls, 3);
});

test("rTorrent accepts namespaced sizes and rejects incomplete rows", async () => {
  let tag = "ex:i8";
  const url = await serve(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const rows = body.includes("d.multicall2") ? [[hash, "Set", dir + "/Set", category, 40, 42, 1, 0, 1, 1]]
      : [["Disc 1/A.m4b", 40, 1], ["Disc 2/B.m4b", 2, 0]];
    const xml = rows.map(r => "<array><data>" + r.map(v => typeof v === "number"
      ? `<${tag}>${v}</${tag}>` : `<string>${v}</string>`).join("") + "</data></array>").join("");
    res.end("<methodResponse><array><data>" + xml + "</data></array></methodResponse>");
  });
  const cfg = testConfig({ client: "rTorrent" });
  cfg.qbit.url = url;
  const c = client(cfg);
  const [job] = await c.list(category);
  assert.equal(job?.ownDirectory, true);
  assert.deepEqual([job?.savePath, job?.done], [dir + "/Set", true]); // finished, though one file was left out
  assert.deepEqual((await c.files(hash)).map(f => [f.name, f.size, f.wanted]), [["Disc 1/A.m4b", 40, true], ["Disc 2/B.m4b", 2, false]]);
  tag = "unknown";
  await assert.rejects(c.files(hash), /can't read/);
  await assert.rejects(c.list(category), /can't read/);
});

test("Transmission sets the ratio only on a new ID, uses a private label and keeps data on removal", async () => {
  const calls: any[] = [];
  const url = await serve(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const rpc = JSON.parse(body);
    calls.push(rpc);
    res.end(JSON.stringify({ result: "success", arguments: { "torrent-added": { hashString: hash } } }));
  });
  const c = client(testConfig({ client: "Transmission", qbit: { url, username: "u", password: "pw", apiKey: "" } }));
  const { forever } = await import("../src/seeding.ts");
  await c.add({ file }, category, dir, undefined, { ...forever, mode: "limits", ratio: 2 }, "fab-test");
  await c.remove!(hash);
  assert.deepEqual(calls.map(r => r.method), ["torrent-add", "torrent-set", "torrent-remove"]);
  assert.deepEqual(calls[0].arguments.labels, [category, "fab-test"]);
  assert.deepEqual(calls[1].arguments, { ids: [hash], seedRatioMode: 1, seedRatioLimit: 2, seedIdleMode: 2 });
  assert.equal(calls[2].arguments["delete-local-data"], false);
});

test("Deluge can stop at a ratio or inherit the client rules", async () => {
  const options: any[] = [];
  const url = await serve(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const rpc = JSON.parse(body);
    if (rpc.method === "auth.login") res.setHeader("Set-Cookie", "session=test");
    else options.push(rpc.params.at(-1));
    res.end(JSON.stringify({ result: hash }));
  });
  const c = client(testConfig({ client: "Deluge", qbit: { url, username: "", password: "pw", apiKey: "" } }));
  const { forever } = await import("../src/seeding.ts");
  await c.add({ file }, category, dir, undefined, { ...forever, mode: "limits", ratio: 2 });
  await c.add({ magnet }, category, dir, undefined, { ...forever, mode: "client" });
  assert.equal(options[0].stop_at_ratio, true);
  assert.equal(options[0].stop_ratio, 2);
  assert.equal(options[0].remove_at_ratio, false);
  assert.equal(options[1].stop_at_ratio, undefined);
});
