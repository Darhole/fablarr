// Pretend Prowlarr and qBittorrent with made-up data. Nothing here goes online.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Config } from "../src/config.ts";
import { infoHash } from "../src/torrent.ts";

export const tempDir = () => mkdtempSync(path.join(tmpdir(), "fablarr-"));

export function listen(server: Server): Promise<string> {
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}
async function raw(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** A tiny valid torrent for one file. */
export function makeTorrent(name: string): Buffer {
  const n = Buffer.from(name);
  return Buffer.concat([
    Buffer.from("d8:announce23:http://tracker.invalid/4:infod6:lengthi20e4:name" + n.length + ":"), n,
    Buffer.from("12:piece lengthi16384e6:pieces20:"), createHash("sha1").update(name).digest(), Buffer.from("ee"),
  ]);
}

export interface FakeRelease { title: string; seeders: number; file: string; indexerId?: number; size?: number; downloadUrl?: string }

export async function fakeProwlarr(results: (query: string, category: string) => FakeRelease[]) {
  const searches: URLSearchParams[] = [];
  const requests: string[] = [];
  let base = "";
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    requests.push(url.pathname);
    const json = (v: unknown) => res.end(JSON.stringify(v));
    if (req.headers["x-api-key"] !== "test-key") return void res.writeHead(401).end();
    if (url.pathname === "/api/v1/system/status") return json({ version: "1.2" });
    if (url.pathname === "/api/v1/indexer")
      return json([{ id: 1, name: "Example Books", protocol: "torrent", enable: true, fields: [{ name: "secret", value: "SECRET" }] },
        { id: 2, name: "Another Library", protocol: "torrent", enable: true }]);
    if (url.pathname === "/api/v1/search") {
      searches.push(url.searchParams);
      return json(results(url.searchParams.get("query")!, url.searchParams.get("categories")!).map((r) => ({
        protocol: "torrent", indexer: "Example Books", indexerId: 1, size: 400e6,
        downloadUrl: `${base}/1/download?file=${encodeURIComponent(r.file)}`, ...r,
      })));
    }
    if (url.pathname === "/1/download") return void res.end(makeTorrent(url.searchParams.get("file")!));
    if (url.pathname === "/1/redirect") return void res.writeHead(302, { location: "http://site.invalid/file" }).end();
    res.writeHead(404).end();
  });
  base = await listen(server);
  return { url: base, searches, requests, close: () => server.close() };
}

export interface FakeTorrent { tags?: string; ratio?: number; seeding_time?: number; ratio_limit?: number; hash: string; name: string; category: string; save_path: string; progress: number; state: string; files: { name: string; size: number; priority: number }[]; form?: Record<string, string> }

export async function fakeQbit(opts: { onAdd?: (t: FakeTorrent) => void } = {}) {
  const torrents: FakeTorrent[] = [];
  const paths: string[] = [];
  const sid = randomBytes(8).toString("hex");
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    paths.push(url.pathname);
    const body = await raw(req);
    if (url.pathname === "/api/v2/auth/login") {
      const f = new URLSearchParams(body.toString());
      if (f.get("password") !== "pw") return void res.end("Fails.");
      return void res.writeHead(204, { "set-cookie": `QBT_SID_8080=${sid}; HttpOnly` }).end();
    }
    if (req.headers.cookie !== `QBT_SID_8080=${sid}`) return void res.writeHead(403).end();
    if (url.pathname === "/api/v2/app/version") return void res.end("v5.2.0");
    if (url.pathname === "/api/v2/torrents/categories") return void res.end('{"Audiobooks":{},"Ebooks":{}}');
    if (url.pathname === "/api/v2/torrents/info")
      return void res.end(JSON.stringify(torrents.filter((t) => !url.searchParams.has("category") || t.category === url.searchParams.get("category")).map(({ files, form, ...t }) => ({ ...t, infohash_v1: t.hash, tracker: "http://tracker.invalid/SECRET" }))));
    if (url.pathname === "/api/v2/torrents/files")
      return void res.end(JSON.stringify(torrents.find((t) => t.hash === url.searchParams.get("hash"))?.files ?? []));
    if (url.pathname === "/api/v2/torrents/delete") {
      const query = new URLSearchParams(body.toString());
      const index = torrents.findIndex(t => t.hash === query.get("hashes"));
      if (index < 0 || query.get("deleteFiles") !== "false") return void res.writeHead(400).end();
      torrents.splice(index, 1);
      return void res.end("Ok.");
    }
    if (url.pathname === "/api/v2/torrents/add") {
      const form = await new Response(new Uint8Array(body), { headers: { "content-type": req.headers["content-type"]! } }).formData();
      const file = Buffer.from(await (form.get("torrents") as Blob).arrayBuffer());
      const name = /4:name(\d+):/.exec(file.toString("latin1"))!;
      const start = name.index + name[0].length;
      const text: Record<string, string> = {};
      form.forEach((v, k) => typeof v === "string" && (text[k] = v));
      const t: FakeTorrent = {
        tags: text.tags, hash: infoHash(file), name: file.toString("utf8", start, start + Number(name[1])), category: text.category!,
        save_path: text.savepath!, progress: 0, state: "downloading", files: [], form: text,
      };
      torrents.push(t);
      opts.onAdd?.(t);
      return void res.end("Ok.");
    }
    res.writeHead(404).end();
  });
  const url = await listen(server);
  return { url, torrents, paths, close: () => server.close() };
}

/** Writes made-up files and marks the torrent finished. */
export function finish(t: FakeTorrent, mediaDir: string, qbitMediaDir: string, names: string[]) {
  const dir = path.join(mediaDir, path.relative(qbitMediaDir, t.save_path));
  for (const n of names) {
    mkdirSync(path.dirname(path.join(dir, n)), { recursive: true });
    writeFileSync(path.join(dir, n), `made up: ${n}`, { flag: "wx" });
  }
  t.files = names.map((name) => ({ name, size: Buffer.byteLength(`made up: ${name}`), priority: 1 }));
  t.progress = 1;
  t.state = "stalledUP";
}

export function testConfig(over: Partial<Config> = {}): Config {
  const mediaDir = tempDir();
  for (const d of ["Downloads/Audiobooks", "Downloads/Ebooks", "Audiobooks", "Ebooks"]) mkdirSync(path.join(mediaDir, d), { recursive: true });
  return {
    locked: false, port: 0, bind: "127.0.0.1", dataDir: tempDir(), mediaDir, qbitMediaDir: "/host/media", allowedHosts: [], password: "test-owner",
    prowlarr: { url: "http://127.0.0.1:1", apiKey: "test-key" }, qbit: { url: "http://127.0.0.1:1", apiKey: "", username: "u", password: "pw" },
    audibleUrl: "http://127.0.0.1:1", openLibraryUrl: "http://127.0.0.1:1", appleUrl: "http://127.0.0.1:1", discordUrl: "http://127.0.0.1:1", hardcover: { url: "http://127.0.0.1:1", apiKey: "" }, ...over,
  };
}

export function fakeIndexer(title = "Low Tide Mira West M4B") {
  const calls: URL[] = [];
  const times: number[] = [];
  const handler: import("node:http").RequestListener = (req, res) => {
    const url = new URL(req.url!, "http://" + req.headers.host);
    calls.push(url);
    times.push(Date.now());
    if (url.pathname === "/file") return void res.end(makeTorrent("sample.m4b"));
    if (url.searchParams.get("t") === "caps") return void res.end("<caps/>");
    res.end(`<?xml version="1.0"?><rss><channel><item><title><![CDATA[${title}]]></title>
      <pubDate>2024-11-05T00:00:00Z</pubDate><enclosure length="400000000" url="${url.origin}/file?a=1&amp;b=2"/>
      <torznab:attr name="seeders" value="6"/></item></channel></rss>`);
  };
  return { calls, times, handler };
}

export const nzb = '<nzb><file subject="sample"><groups><group>example</group></groups><segments><segment bytes="20" number="1">example@invalid</segment></segments></file></nzb>';

export function fakeUsenet(client: string) {
  const sab = client === "SABnzbd";
  const erased: string[] = [];
  const jobs: { name: string; par?: string; unpack?: string; deleted?: string; labels: string[]; status: string; path: string; body: string; category: string }[] = [];
  const calls: string[] = [];
  const handler: import("node:http").RequestListener = async (req, res) => {
    const url = new URL(req.url!, "http://local");
    const body = (await raw(req)).toString();
    const rpc = sab ? null : JSON.parse(body);
    const method = sab ? url.searchParams.get("mode") : rpc.method;
    calls.push(method);
    if (sab && url.searchParams.has("limit") !== ["queue", "history"].includes(method)) return void res.writeHead(400).end();
    if (!sab && ((method === "listgroups" && rpc.params[0] !== 0) || (method === "history" && rpc.params[0] !== false)))
      return void res.writeHead(400).end();
    const reply = (result: unknown) => res.end(JSON.stringify(sab ? result : { result }));
    if (sab ? url.searchParams.get("apikey") !== "client-key" : req.headers.authorization !== "Basic " + btoa("user:pass"))
      return void res.writeHead(401).end();
    if (method === "version") return void reply(sab ? { version: "4" } : "24");
    if (method === (sab ? "addfile" : "append")) {
      const category = sab ? /name="cat"\r\n\r\n(.*)\r\n/.exec(body)?.[1] : rpc.params[2];
      const name = sab ? /name="nzbname"\r\n\r\n(.*)\r\n/.exec(body)?.[1] : rpc.params[0].slice(0, -4);
      jobs.push({ name, labels: [], status: "", path: "", body: sab ? body : Buffer.from(rpc.params[1], "base64").toString(), category });
      return void reply(sab ? { status: true, nzo_ids: ["job-" + jobs.length] } : jobs.length);
    }
    if (sab ? url.searchParams.get("name") === "delete" : method === "editqueue") {
      const valid = sab ? url.searchParams.get("value") === "job-1" && url.searchParams.get("del_files") === "0"
        : rpc.params[0] === "HistoryDelete" && rpc.params[3][0] === 1;
      if (!valid) return void res.writeHead(400).end();
      const job = jobs.shift()!;
      if (!sab && (job.par === "FAILURE" || job.unpack === "FAILURE" || job.deleted || job.status.startsWith("FAILURE/")))
        erased.push(job.path);
      return void reply(sab ? { status: true } : true);
    }
    const history = method === "history";
    const slots = jobs.flatMap((j, i) => history !== !!j.status ? [] : [sab ?
      { labels: j.labels, ...(history ? { name: j.name } : { filename: j.name }), nzo_id: "job-" + (i + 1), status: j.status || "Downloading", percentage: "50", storage: j.path } :
      { ParStatus: j.par ?? "NONE", UnpackStatus: j.unpack ?? "NONE", DeleteStatus: j.deleted ?? "NONE", NZBName: j.name, NZBID: i + 1, Status: j.status || "DOWNLOADING", FileSizeMB: 2, RemainingSizeMB: 1, DestDir: j.path }]);
    reply(sab ? { [method]: { slots } } : slots);
  };
  return { handler, jobs, calls, erased };
}

export const newsProwlarr: import("node:http").RequestListener = (req, res) => {
  const url = new URL(req.url!, "http://" + req.headers.host);
  if (url.pathname === "/api/v1/indexer") return void res.end(JSON.stringify([{ id: 3, name: "News", protocol: "usenet", enable: true }]));
  if (url.pathname === "/api/v1/search") return void res.end(JSON.stringify([{
    title: "Low Tide Mira West EPUB", protocol: "usenet", indexerId: 3, indexer: "News", publishDate: new Date(Date.now() - 86400000),
    downloadUrl: url.origin + "/file?apikey=private-key", seeders: 100,
  }]));
  res.end(nzb);
};
