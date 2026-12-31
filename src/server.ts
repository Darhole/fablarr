// The web page and the small API behind it.
import { timingSafeEqual, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import type { App } from "./app.ts";
import type { Book, Kind } from "./types.ts";

const PAGES: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
};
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
const kind = (v: unknown): Kind => {
  if (v !== "audiobook" && v !== "ebook") throw new BadRequest("Choose audiobook or ebook");
  return v;
};

function book(v: any): Book {
  const cover = optional(v?.cover);
  const authors = strings(v?.authors);
  if (!authors.length) throw new BadRequest("The book needs an author");
  const seriesNo = optional(v.seriesNo, 10);
  if (seriesNo && !/^\d+(\.\d+)?$/.test(seriesNo)) throw new BadRequest("The series number isn't a number");
  return {
    title: str(v.title), subtitle: optional(v.subtitle), authors, narrators: strings(v.narrators ?? []),
    series: optional(v.series), seriesNo, seriesId: optional(v.seriesId, 20),
    year: Number.isInteger(v.year) ? v.year : null,
    cover: cover && /^https:\/\//.test(cover) ? cover : null, sourceId: str(v.sourceId, 100),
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

  async function api(req: IncomingMessage, url: URL): Promise<unknown> {
    const route = `${req.method} ${url.pathname.slice(4)}`;
    let m: RegExpExecArray | null;
    const is = (pattern: RegExp) => (m = pattern.exec(route)) !== null;

    if (route === "GET /state")
      return { items: store.items(), downloads: store.downloads(), history: store.history(), settings: store.settings(), locked: app.cfg.locked, problems: { ...app.problems, hardcover: app.lookup.hardcover.problem } };
    if (route === "GET /find") return app.lookup.find(str(url.searchParams.get("q"), 200));
    if (route === "GET /series") return app.lookup.series(str(url.searchParams.get("id"), 20));
    if (route === "GET /sites") return app.prowlarr.sites();

    const data = await body(req);
    if (route === "POST /items") return app.add(kind(data.kind), book(data.book));
    if (route === "POST /scan") return app.scan();
    if (route === "POST /settings")
      return store.saveSettings({
        autoSearch: data.autoSearch === true,
        siteIds: Array.isArray(data.siteIds) ? data.siteIds.filter(Number.isInteger) : [],
        ignoreWords: strings(data.ignoreWords ?? []),
      });
    if (is(/^POST \/items\/(\d+)\/search$/))
      // The download link stays on the server.
      return (await app.search(Number(m![1]))).map(({ url: _url, ...r }) => r);
    if (is(/^POST \/items\/(\d+)\/auto$/)) return { grabbed: await app.searchAndGrab(Number(m![1])) };
    if (is(/^POST \/items\/(\d+)\/narrator$/))
      return store.updateItem(Number(m![1]), { wantNarrator: optional(data.narrator, 200) });
    if (is(/^DELETE \/items\/(\d+)$/)) return store.removeItem(Number(m![1]));
    if (is(/^POST \/releases\/(\d+)\/grab$/)) return app.grab(Number(m![1]));
    if (is(/^POST \/downloads\/([0-9a-f]{40,64})\/assign$/)) return app.assign(m![1]!, Number(data.itemId));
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
      const page = req.method === "GET" && Object.hasOwn(PAGES, url.pathname) ? PAGES[url.pathname]! : null;
      if (!page) return json(404, { error: "Not found" });
      send(res, 200, page[1], readFileSync(new URL(`../public/${page[0]}`, import.meta.url)));
    } catch (e) {
      json(400, { error: e instanceof Error ? e.message : "Something went wrong" });
    }
  });
}
