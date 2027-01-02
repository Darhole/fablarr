import { examples } from "./naming.ts";
import { blockedNote } from "./failures.ts";
import { upgradable } from "./upgrades.ts";
import { FORMATS, UNKNOWN } from "./match.ts";
// The web page and the small API behind it.
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { gzipSync } from "node:zlib";
import { ownerMessage, publicMessage } from "./errors.ts";
import { indexer } from "./indexers.ts";
import type { App } from "./app.ts";
import { bookKey, kindsOf } from "./lookup.ts";
import { Refused, Requests } from "./requests.ts";
import type { Settings, StoredRelease } from "./store.ts";
import type { Book, Kind, Quality } from "./types.ts";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
};

/** Only plain file names directly inside public/. */
function pageFile(pathname: string): { file: URL; type: string } | null {
  const name = pathname === "/" ? "index.html" : /^\/([a-z0-9-]+\.(?:js|css|svg))$/.exec(pathname)?.[1];
  if (!name) return null;
  const file = new URL(`../public/${name}`, import.meta.url);
  return existsSync(file) ? { file, type: TYPES[name.split(".").pop()!]! } : null;
}

const VERSION: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
/** Other apps ask for books here. It has its own key, which opens nothing else. */
const REQUEST_API = "/api/requests/v1/";
const HEADERS = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' https: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

const str = (v: unknown, max = 500): string => {
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new Error("Something is missing or too long");
  return v.trim();
};
const optional = (v: unknown, max = 500) => (v === null || v === undefined || v === "" ? null : str(v, max));
const strings = (v: unknown) => {
  if (!Array.isArray(v) || v.length > 100) throw new Error("Expected a list");
  return v.map((x) => str(x, 200));
};
const files = (v: unknown) => {
  if (!Array.isArray(v) || !v.length || v.length > 5000) throw new Error("Choose at least one file");
  for (const x of v) str(x, 2000);
  return v; // as they are, since a file name can start or end with a space
};
const whole = (v: unknown, min: number, max: number): number => {
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) throw new Error(`Enter a whole number from ${min} to ${max}`);
  return v as number;
};
const kind = (v: unknown): Kind => {
  if (v !== "audiobook" && v !== "ebook") throw new Error("Choose audiobook or ebook");
  return v;
};

const ALL_FORMATS = { audiobook: [...FORMATS.audiobook, UNKNOWN], ebook: [...FORMATS.ebook, UNKNOWN] };
function qualityFor(kind: Kind, all: any): Quality {
  const formats = strings(all?.[kind]?.formats);
  if (!formats.length) throw new Error(`Tick at least one ${kind} format`);
  if (new Set(formats).size !== formats.length || !formats.every((f) => ALL_FORMATS[kind].includes(f))) throw new Error("Choose formats from the list");
  const [smallest, ideal, largest] = ["smallest", "ideal", "largest"].map((k) => whole(all[kind][k], 0, 1_000_000)) as [number, number, number];
  if (largest && smallest > largest) throw new Error(`The smallest ${kind} size is larger than the largest`);
  if (ideal && (ideal < smallest || largest && ideal > largest)) throw new Error(`The ideal ${kind} size is outside your limits`);
  return { formats, smallest, ideal, largest };
}

function book(v: any): Book {
  // A cover that can't be used is left out rather than refusing the book.
  const cover = typeof v?.cover === "string" && v.cover.length < 2000 && v.cover.startsWith("https://") ? v.cover : null;
  const authors = strings(v?.authors);
  if (!authors.length) throw new Error("The book needs an author");
  const seriesNo = optional(v.seriesNo, 10);
  if (seriesNo && !/^\d+(\.\d+)?$/.test(seriesNo)) throw new Error("The series number isn't a number");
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
  const requests = new Requests(app);
  const started = Date.now(); // the count of changes begins again with each start
  const digest = (s: string) => createHash("sha256").update(s).digest();

  /** Other names are refused, so a website can't point its own name at this app and use it through your browser. */
  const knownHost = (name: string) =>
    isIP(name.replace(/^\[|\]$/g, "")) > 0 || name === "localhost" || name.endsWith(".local") || app.cfg.allowedHosts.includes(name);

  /** Each wrong guess is answered a second late, five at a time, so guessing is slow. */
  function guard(name: string) {
    let wrongGuesses = 0;
    return async (given: string | undefined, matches: (value: string) => Promise<boolean>): Promise<[number, string] | null> => {
      if (!given) return [401, `${name} needed`];
      if (wrongGuesses >= 5) return [429, "Too many wrong guesses. Try again in a moment"];
      wrongGuesses++;
      try {
        if (await matches(given)) return null;
        await new Promise((r) => setTimeout(r, 1000));
      } finally {
        wrongGuesses--;
      }
      return [401, `${name} needed`];
    };
  }
  const passwordGuard = guard("Password");
  const keyGuard = guard("Request key");

  async function passwordProblem(req: IncomingMessage) {
    const sent = /^Basic (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const given = sent && Buffer.from(sent, "base64").toString();
    return passwordGuard(given && given.slice(given.indexOf(":") + 1), value => app.password.matches(value));
  }
  async function keyProblem(req: IncomingMessage): Promise<[number, string] | null> {
    const key = store.requestKey();
    if (!key) return [401, "Requests from other apps are off"];
    return keyGuard(req.headers["x-api-key"]?.toString(), async value => timingSafeEqual(digest(value), digest(key)));
  }

  /** Says only that Fablarr is running, without a password, for tools that watch or update it. Sonarr and Radarr have the same. */
  const isPing = (req: IncomingMessage, url: URL) => /^(GET|HEAD)$/.test(req.method ?? "") && url.pathname === "/ping";

  async function refuse(req: IncomingMessage, url: URL): Promise<[number, string] | null> {
    const host = (req.headers.host ?? "").toLowerCase();
    if (!knownHost(host.replace(/:\d+$/, ""))) return [403, "This address isn't allowed"];
    if (isPing(req, url)) return null;
    if (!app.password.code && url.pathname.startsWith(REQUEST_API)) return keyProblem(req);
    if (req.headers.origin && new URL(req.headers.origin).host !== host) return [403, "Request from another site"];
    if (req.method !== "GET" && !req.headers["content-type"]?.startsWith("application/json")) return [415, "Expected JSON"];
    if (app.password.code) {
      if (req.method === "POST" && url.pathname === "/api/setup") return null;
      if (req.method === "GET" && ["/", "/style.css", "/mark.svg", "/ui.js", "/setup.js"].includes(url.pathname)) return null;
      return [403, "Finish setup first"];
    }
    return passwordProblem(req);
  }

  async function body(req: IncomingMessage): Promise<any> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      if ((size += chunk.length) > 100_000) throw new Error("Too much data");
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString() || "{}"); // joined first, as a letter can be split between chunks
    } catch {
      throw new Error("Expected JSON");
    }
  }

  /** Every book, without the long descriptions, as the page asks for this every few seconds. */
  function items() {
    const choices = store.choices();
    const series = store.series();
    return store.items().map(({ description: _d, ...i }) => ({ ...i, key: bookKey(i), ...(i.was && { was: { ...i.was, key: bookKey(i.was) } }), seriesTotal: series.get(i.seriesId ?? "")?.total ?? null, choices: i.status === "wanted" || i.status === "attention" ? (choices.get(i.id) ?? 0) : 0 }));
  }
  /** The key says when two results are the same book, so the page and the list always agree. */
  const withKeys = <T extends Book>(books: T[]) => books.map((b) => ({ ...b, key: bookKey(b) }));
  /** The download link stays on the server. */
  const withoutLinks = (id: number, releases: StoredRelease[]) => {
    const { formats } = store.settings().quality![store.item(id).kind];
    return releases.map(({ url: _url, infoHash: _hash, ...r }) => ({ ...r, wanted: formats.includes(r.format ?? UNKNOWN),
      unavailable: r.reasons.includes(blockedNote) ? blockedNote : app.unavailable(r) }));
  };

  async function requestApi(req: IncomingMessage, url: URL): Promise<unknown> {
    const path = url.pathname.slice(REQUEST_API.length - 1);
    if (req.method === "GET" && path === "/check") return { app: "Fablarr", version: 1 };
    const asking = req.method === "POST" && path === "/requests";
    const data = asking ? await body(req) : null;
    if (asking && req.headers["x-api-key"] !== store.requestKey()) throw new Refused(401, "Request key changed");
    const person = requests.person(req.headers["x-person-id"], req.headers["x-person-name"], req.headers["x-person-admin"] === "true");
    if (req.method === "GET" && path === "/find") return requests.find(person, url.searchParams.get("q"));
    if (req.method === "GET" && path === "/requests") return requests.list(person, url.searchParams.get("before"));
    if (asking) return requests.ask(person, data?.bookId, data?.kind);
    const id = /^\/requests\/(\d{1,15})$/.exec(path)?.[1];
    if (req.method === "DELETE" && id) return requests.withdraw(person, Number(id));
    throw new Refused(404, "Not found");
  }

  async function api(req: IncomingMessage, url: URL): Promise<unknown> {
    // "/items/12/search" is handled as "/items/<id>/search", and the 12 kept aside. A real address can't contain "<".
    const path = url.pathname.slice(4);
    const ID = /(?<=^\/(items|releases|asks)\/)\d+(?=\/|$)|(?<=^\/downloads\/)u?[0-9a-f]{40,64}(?=\/)/;
    const key = ID.exec(path)?.[0] ?? "";
    const id = Number(key);
    const route = `${req.method} ${path.replace(ID, "<id>")}`;

    if (route === "GET /state") {
      const locked = app.cfg.locked;
      const problems = { ...app.problems, folders: app.folders, categories: app.categories, hardcover: app.lookup.hardcover.problem, discord: app.discord.problem };
      // The page asks every few seconds and says what it already has, so a long list is only put together again once something changes.
      const version = digest(JSON.stringify([started, store.revision(), locked, problems, app.indexers.problems])).toString("hex");
      if (url.searchParams.get("have") === version) return null;
      return { version, indexerProblems: app.indexers.problems, sitesVersion: app.connections.sitesVersion, items: items(), downloads: store.downloads(), history: store.history(), settings: store.settings(), formats: ALL_FORMATS, asks: requests.waiting(), locked, problems };
    }
    if (route === "GET /find") {
      const query = str(url.searchParams.get("q"), 200);
      if (url.searchParams.has("editions")) return app.lookup.find(query, undefined, undefined, true);
      return withKeys(await app.withSeriesTotals(await app.lookup.find(query), 3000)).map((b) => ({ ...b, kinds: kindsOf(b) }));
    }
    if (route === "GET /series") return withKeys(await app.lookup.series(str(url.searchParams.get("id"), 50)));
    if (route === "GET /connections") return { bin: store.bin().map(({ id, item, at, problem }) => ({ id, title: item.title, kind: item.kind, at, problem })),
      formats: FORMATS, fields: app.connections.page(), rules: store.rules(), layout: app.connections.media(app.cfg), passwordFixed: Boolean(app.cfg.password), version: VERSION };
    if (route === "GET /save-details") return app.details;
    if (route === "GET /indexers") return store.direct().map(({ key: _key, ...d }) => d);
    if (route === "GET /sites") {
      const list = await app.sites();
      const { siteIds, identities } = store.settings();
      return list.map(s => ({ ...s, selected: s.enabled && siteIds.includes(s.id) && identities?.[s.id] === s.identity }));
    }
    if (route === "GET /blocked") return store.blocks().map(({ key, title, site }) => ({ key, title, site }));
    if (route === "GET /people") return { key: store.requestKey(), settings: store.askSettings(), people: store.people() };
    if (route === "GET /discord") {
      const { hook, events } = store.discord();
      return { saved: Boolean(hook), events };
    }
    if (route === "GET /items/<id>") {
      const item = store.item(id);
      return { ...item, upgrade: upgradable(app.cfg, item, store), deleteBooks: app.cfg.layout?.deleteBooks === true, choices: store.choices().get(item.id) ?? 0, history: store.history(item.id) };
    }
    if (route === "GET /items/<id>/releases") return withoutLinks(id, app.results(id));
    if (route === "GET /items/<id>/editions") return app.lookup.editions(store.item(id));
    if (route === "GET /downloads/<id>/files") return app.contents(key);

    const attempt = route === "POST /settings" ? ++store.settingsSaves : 0;
    const revision = app.password.revision;
    const data = await body(req);
    if (revision !== app.password.revision) throw new Refused(401, "Password changed");
    if (route === "POST /indexers" || route === "DELETE /indexers" || route === "POST /indexers/test") {
      const old = store.direct().find(d => d.id === data.id);
      if (data.id !== undefined && (!old || old.version !== data.version)) throw new Error("Indexer changed. Reload Settings");
      if (route === "POST /indexers") {
        const saved = indexer(data, old);
        const { key: _key, ...row } = saved;
        return { ...row, id: store.saveDirect(saved) };
      }
      if (!old) throw new Error("Save the indexer first");
      if (route === "DELETE /indexers") { store.saveDirect(old, true); return; }
      app.checkDirect(old, true);
      await app.indexers.run(old.id, () => app.indexers.query(old, app.cfg.locked, () => app.checkDirect(old, true)));
      return;
    }
    if (route === "POST /unblock") return store.unblock(str(data.key, 100));
    if (route === "POST /downloads/<id>/block") return app.blockAndRetry(key);
    if (route === "POST /seeding") return app.saveRules(data);
    if (route === "POST /names") return examples(data, kind(data.kind));
    if (route === "POST /rename") return app.rename(data.books);
    if (route === "POST /items/<id>/upgrade") return { grabbed: await app.upgrade(id) };
    if (route === "POST /items/<id>/delete-files") return app.deleteBook(id, data.token, data.wanted);
    if (route === "POST /save-details") return app.saveAllDetails();
    if (route === "POST /restore") return app.restore(data.id);
    if (route === "POST /media") return app.saveLayout(data);
    if (route === "POST /connections/test") return app.connections.test(app.cfg, data.service, data);
    if (route === "POST /connections") return app.saveConnection(data.service, data);
    if (route === "POST /password") return app.password.save(data.current, data.password, false);
    if (route === "POST /items") return app.add(kind(data.kind), book(data.book));
    if (route === "POST /scan") return app.scan();
    if (route === "POST /series/merge") {
      str(data.from); // checked but not trimmed, as it has to be the exact name
      return app.mergeSeries(data.from, str(data.into));
    }
    if (route === "POST /request-key") {
      store.saveRequestKey(randomBytes(32).toString("hex"));
      return { key: store.requestKey() };
    }
    if (route === "DELETE /request-key") return store.saveRequestKey(null);
    if (route === "POST /discord/test") return app.discord.test(data.url);
    if (route === "POST /discord") {
      const on = (event: string) => data.events?.[event] === true;
      return app.discord.save(data.url, { asked: on("asked"), approved: on("approved"), declined: on("declined"), ready: on("ready") });
    }
    if (route === "DELETE /discord") return app.discord.remove();
    if (route === "POST /asks/<id>/approve") return requests.decide(id, true, null);
    if (route === "POST /asks/<id>/decline") return requests.decide(id, false, optional(data.reason, 300));
    if (route === "POST /people")
      return store.savePerson(str(data.id, 200), data.allowed === true, data.max === null ? null : whole(data.max, 0, 1000));
    if (route === "POST /settings") {
      // Each tab sends only its own settings. The rest stay as they are.
      const chosen: Partial<Settings> = {};
      if ((data.siteIds !== undefined || data.autoSearch === true) && data.sitesVersion !== app.connections.sitesVersion)
        throw new Error("Prowlarr may have changed. Reload Settings and check the indexers");
      if (data.siteIds !== undefined) {
        const selected: number[] = Array.isArray(data.siteIds) ? data.siteIds : [];
        const ids = [...new Set(selected.filter(id => Number.isSafeInteger(id) && id > 0))];
        const identities: Record<number, string> = {};
        const sites = ids.length ? await app.prowlarr.sites() : [];
        // A newer save, such as switching automatic search off, may have started while this one waited.
        if (store.settingsSaves !== attempt) throw new Error("Settings were just changed. Reload Settings");
        if (data.sitesVersion !== app.connections.sitesVersion || revision !== app.password.revision) throw new Error("Reload Settings");
        for (const id of ids) {
          const site = sites.find(s => s.id === id && s.enabled);
          if (!site || site.identity !== data.identities?.[id]) throw new Error("Indexers changed. Reload Settings");
          identities[id] = site.identity;
        }
        app.problems.prowlarr = null;
        Object.assign(chosen, { siteIds: ids, identities });
      }
      const saved = store.settings();
      const { preference, retention, minimumAge, autoSearch, ignoreWords, preferWords, avoidWords, quality, retryTorrent, retryUsenet, stalledHours } = { ...saved, ...data };
      store.saveSettings({
        ...saved, ...chosen,
        preference: preference === "usenet" || preference === "none" ? preference : "torrent",
        retention: whole(retention ?? 0, 0, 100000),
        minimumAge: whole(minimumAge ?? 0, 0, 1000000),
        retryTorrent: retryTorrent === true, retryUsenet: retryUsenet === true,
        stalledHours: whole(stalledHours ?? 0, 0, 87600),
        autoSearch: autoSearch === true,
        ignoreWords: strings(ignoreWords), preferWords: strings(preferWords), avoidWords: strings(avoidWords),
        quality: { audiobook: qualityFor("audiobook", quality), ebook: qualityFor("ebook", quality) },
      });
      return store.settings();
    }
    if (route === "POST /ask-settings")
      return store.saveAskSettings({
        newPeople: data.newPeople === true, askFirst: data.askFirst === true,
        maxAsks: whole(data.maxAsks, 0, 1000), askDays: whole(data.askDays, 1, 365),
      });
    if (route === "POST /items/<id>/search") return withoutLinks(id, await app.search(id));
    if (route === "POST /items/<id>/auto") return { grabbed: await app.searchAndGrab(id) };
    if (route === "POST /items/<id>/narrator") return app.setNarrator(id, optional(data.narrator, 200));
    if (route === "POST /items/<id>/match") return app.matchBook(id, book(data.book));
    if (route === "POST /items/<id>/edition") return app.setEdition(id, book(data.book));
    if (route === "POST /items/<id>/details") {
      const { title, authors, series, seriesNo } = book({ ...data, authors: [data.author], sourceId: "edited" });
      const others = store.item(id).authors.slice(1).filter((a) => a !== authors[0]);
      return app.setDetails(id, { title, authors: [...authors, ...others], series, seriesNo: series ? seriesNo : null });
    }
    if (route === "DELETE /items/<id>") return store.removeItem(id);
    if (route === "POST /releases/<id>/grab") return app.grab(id);
    if (route === "POST /downloads/<id>/assign")
      return app.assign(key, Number(data.itemId), data.files === undefined ? undefined : files(data.files));
    if (route === "POST /downloads/<id>/ignore") return app.ignore(key);
    throw new Error("Not found");
  }

  function send(req: IncomingMessage, res: ServerResponse, status: number, type: string, content: string | Buffer) {
    const zip = content.length > 1000 && /\bgzip\b/.test(req.headers["accept-encoding"]?.toString() ?? "");
    res.writeHead(status, {
      ...HEADERS, "Content-Type": type, ...(zip && { "Content-Encoding": "gzip" }), ...(status === 401 && { "WWW-Authenticate": 'Basic realm="Fablarr", charset="UTF-8"' }),
    });
    res.end(zip ? gzipSync(content) : content);
  }

  return createServer(async (req, res) => {
    const json = (status: number, value: unknown) => send(req, res, status, "application/json", JSON.stringify(value ?? null));
    let owner = false;
    try {
      const url = new URL(req.url ?? "/", "http://app");
      const refused = await refuse(req, url);
      if (refused) return json(refused[0], { error: refused[1] });
      if (isPing(req, url)) return json(200, { status: "OK" });
      if (req.method === "POST" && url.pathname === "/api/setup") {
        const data = await body(req);
        await app.password.save(data.code, data.password, true);
        app.scan();
        return json(200, null);
      }
      if (url.pathname.startsWith(REQUEST_API)) return json(200, await requestApi(req, url));
      owner = url.pathname.startsWith("/api/") && !app.password.code; // past the password check
      if (url.pathname.startsWith("/api/")) return json(200, await api(req, url));
      const page = req.method === "GET" ? pageFile(url.pathname) : null;
      if (!page) return json(404, { error: "Not found" });
      if (app.password.code && url.pathname === "/")
        return send(req, res, 200, page.type, readFileSync(new URL("../public/setup.html", import.meta.url)));
      send(req, res, 200, page.type, readFileSync(page.file));
    } catch (e) {
      json(e instanceof Refused ? e.status : 400, { error: owner ? ownerMessage(e) : publicMessage(e) });
    }
  });
}
