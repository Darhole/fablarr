// The web page and the small API behind it.
import { timingSafeEqual, createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { Locked } from "./config.ts";
import { NeedsAttention } from "./importer.ts";
import type { App } from "./app.ts";
import type { StoredRelease } from "./store.ts";
import type { Book, Kind } from "./types.ts";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8",
  svg: "image/svg+xml", woff2: "font/woff2",
};

/** Only plain file names directly inside public/. */
function pageFile(pathname: string): { file: URL; type: string } | null {
  const m = /^\/([a-z0-9-]+\.(js|css|svg|woff2))$/.exec(pathname === "/" ? "/" : pathname);
  const name = pathname === "/" ? "index.html" : m?.[1];
  if (!name) return null;
  const file = new URL(`../public/${name}`, import.meta.url);
  return existsSync(file) ? { file, type: TYPES[name.split(".").pop()!]! } : null;
}
const HEADERS = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' https: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

class BadRequest extends Error {}

const str = (v: unknown, max = 500): string => {
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new BadRequest("Something is missing or too long");
  return v.trim();
};
const optional = (v: unknown, max = 500) => (v === null || v === undefined || v === "" ? null : str(v, max));
const strings = (v: unknown) => {
  if (!Array.isArray(v) || v.length > 100) throw new BadRequest("Expected a list");
  return v.map((x) => str(x, 200));
};
const files = (v: unknown) => {
  if (!Array.isArray(v) || !v.length || v.length > 5000) throw new BadRequest("Choose at least one file");
  return v.map((x) => str(x, 2000));
};
const kind = (v: unknown): Kind => {
  if (v !== "audiobook" && v !== "ebook") throw new BadRequest("Choose audiobook or ebook");
  return v;
};

function book(v: any): Book {
  // A cover that can't be used is left out rather than refusing the book.
  const cover = typeof v?.cover === "string" && v.cover.length < 2000 && v.cover.startsWith("https://") ? v.cover : null;
  const authors = strings(v?.authors);
  if (!authors.length) throw new BadRequest("The book needs an author");
  const seriesNo = optional(v.seriesNo, 10);
  if (seriesNo && !/^\d+(\.\d+)?$/.test(seriesNo)) throw new BadRequest("The series number isn't a number");
  return {
    title: str(v.title), subtitle: optional(v.subtitle), authors, narrators: strings(v.narrators ?? []),
    series: optional(v.series), seriesNo, seriesId: optional(v.seriesId, 20),
    year: Number.isInteger(v.year) ? v.year : null,
    cover, sourceId: str(v.sourceId, 100),
    genres: strings(v.genres ?? []).slice(0, 10), description: optional(v.description, 5000),
    runtimeMin: Number.isInteger(v.runtimeMin) ? v.runtimeMin : null, publisher: optional(v.publisher), language: optional(v.language, 50),
  };
}

export function createWebServer(app: App): Server {
  const { store } = app;
  const digest = (s: string) => createHash("sha256").update(s).digest();

  /** Other names are refused, so a website can't point its own name at this app and use it through your browser. */
  const knownHost = (name: string) =>
    isIP(name.replace(/^\[|\]$/g, "")) > 0 || name === "localhost" || name.endsWith(".local") || app.cfg.allowedHosts.includes(name);

  function refuse(req: IncomingMessage): [number, string] | null {
    const host = (req.headers.host ?? "").toLowerCase();
    if (!knownHost(host.replace(/:\d+$/, ""))) return [403, "This address isn't allowed"];
    if (app.cfg.password) {
      const given = Buffer.from(/^Basic (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "", "base64").toString();
      if (!timingSafeEqual(digest(given.slice(given.indexOf(":") + 1)), digest(app.cfg.password))) return [401, "Password needed"];
    }
    if (req.method !== "GET") {
      if (req.headers.origin && new URL(req.headers.origin).host !== host) return [403, "Request from another site"];
      if (!req.headers["content-type"]?.startsWith("application/json")) return [415, "Expected JSON"];
    }
    return null;
  }

  async function body(req: IncomingMessage): Promise<any> {
    let text = "";
    for await (const chunk of req) if ((text += chunk).length > 100_000) throw new BadRequest("Too much data");
    try {
      return JSON.parse(text || "{}");
    } catch {
      throw new BadRequest("Expected JSON");
    }
  }

  /** Every book, without the long descriptions, as the page asks for this every few seconds. */
  function items() {
    const choices = store.choices();
    return store.items().map(({ description: _d, ...i }) => ({ ...i, choices: i.status === "wanted" || i.status === "attention" ? (choices.get(i.id) ?? 0) : 0 }));
  }
  /** The download link stays on the server. */
  const withoutLinks = (releases: StoredRelease[]) => releases.map(({ url: _url, ...r }) => r);

  async function api(req: IncomingMessage, url: URL): Promise<unknown> {
    const route = `${req.method} ${url.pathname.slice(4)}`;
    let m: RegExpExecArray | null;
    const is = (pattern: RegExp) => (m = pattern.exec(route)) !== null;

    if (route === "GET /state")
      return { items: items(), downloads: store.downloads(), history: store.history(), settings: store.settings(), locked: app.cfg.locked, problems: { ...app.problems, hardcover: app.lookup.hardcover.problem } };
    if (route === "GET /find") return app.lookup.find(str(url.searchParams.get("q"), 200));
    if (route === "GET /series") return app.lookup.series(str(url.searchParams.get("id"), 20));
    if (route === "GET /sites") return app.prowlarr.sites();
    if (is(/^GET \/items\/(\d+)$/)) {
      const item = store.item(Number(m![1]));
      return { ...item, choices: store.choices().get(item.id) ?? 0, history: store.history(item.id) };
    }
    if (is(/^GET \/items\/(\d+)\/releases$/)) return withoutLinks(store.releases(Number(m![1])));
    if (is(/^GET \/items\/(\d+)\/editions$/)) return app.lookup.editions(store.item(Number(m![1])));
    if (is(/^GET \/downloads\/([0-9a-f]{40,64})\/files$/)) return app.contents(m![1]!);

    const data = await body(req);
    if (route === "POST /items") return app.add(kind(data.kind), book(data.book));
    if (route === "POST /scan") return app.scan();
    if (route === "POST /settings")
      return store.saveSettings({
        autoSearch: data.autoSearch === true,
        siteIds: Array.isArray(data.siteIds) ? data.siteIds.filter(Number.isInteger) : [],
        ignoreWords: strings(data.ignoreWords ?? []),
      });
    if (is(/^POST \/items\/(\d+)\/search$/)) return withoutLinks(await app.search(Number(m![1])));
    if (is(/^POST \/items\/(\d+)\/auto$/)) return { grabbed: await app.searchAndGrab(Number(m![1])) };
    if (is(/^POST \/items\/(\d+)\/narrator$/))
      return app.setNarrator(Number(m![1]), optional(data.narrator, 200));
    if (is(/^POST \/items\/(\d+)\/edition$/)) return app.setEdition(Number(m![1]), book(data.book));
    if (is(/^POST \/items\/(\d+)\/details$/)) {
      const { title, authors, series, seriesNo } = book({ ...data, authors: [data.author], sourceId: "edited" });
      return app.setDetails(Number(m![1]), { title, authors, series, seriesNo: series ? seriesNo : null });
    }
    if (is(/^DELETE \/items\/(\d+)$/)) return store.removeItem(Number(m![1]));
    if (is(/^POST \/releases\/(\d+)\/grab$/)) return app.grab(Number(m![1]));
    if (is(/^POST \/downloads\/([0-9a-f]{40,64})\/assign$/)) 
      return app.assign(m![1]!, Number(data.itemId), data.files === undefined ? undefined : files(data.files));
    if (is(/^POST \/downloads\/([0-9a-f]{40,64})\/ignore$/)) return app.ignore(m![1]!);
    throw new BadRequest("Not found");
  }

  function send(res: ServerResponse, status: number, type: string, content: string | Buffer) {
    res.writeHead(status, { ...HEADERS, "Content-Type": type, ...(status === 401 && { "WWW-Authenticate": 'Basic realm="Fablarr"' }) });
    res.end(content);
  }

  return createServer(async (req, res) => {
    const json = (status: number, value: unknown) => send(res, status, "application/json", JSON.stringify(value ?? null));
    try {
      const refused = refuse(req);
      if (refused) return json(refused[0], { error: refused[1] });
      const url = new URL(req.url ?? "/", "http://app");
      if (url.pathname.startsWith("/api/")) return json(200, await api(req, url));
      const page = req.method === "GET" ? pageFile(url.pathname) : null;
      if (!page) return json(404, { error: "Not found" });
      send(res, 200, page.type, readFileSync(page.file));
    } catch (e) {
      // Only messages written for people are shown. Anything else could hold data that shouldn't be.
      const forPeople = e instanceof BadRequest || e instanceof Locked || e instanceof NeedsAttention || (e as Error)?.constructor === Error;
      if (!forPeople || "code" in (e as Error)) console.error("Unexpected problem:", (e as any)?.name, (e as any)?.code ?? "");
      json(400, { error: forPeople && !("code" in (e as Error)) ? (e as Error).message : "Something went wrong" });
    }
  });
}
