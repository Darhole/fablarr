import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { Locked } from "./config.ts";
import { AlreadyOwned, ownerMessage } from "./errors.ts";
import { address, readBody, unreachable } from "./http.ts";
import { xml } from "./xml.ts";
import type { Kind, Release } from "./types.ts";

export interface Direct {
  id: number;
  version: string;
  name: string;
  url: string;
  path: string;
  key: string;
  protocol: "torrent" | "usenet";
  audiobook: string;
  ebook: string;
  priority: number;
  minimum: number;
  enabled: boolean;
}

export function indexer(data: Direct, old?: Direct): Direct {
  function field(value: string, max = 200) {
    if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value))
      throw new Error("Check the indexer fields");
    return value.trim();
  }
  function categories(value: string) {
    const ids = field(value).replaceAll(" ", "");
    if (!/^\d+(,\d+)*$/.test(ids)) throw new Error("Separate category numbers with commas");
    return ids;
  }
  const protocol = data.protocol;
  if (!["torrent", "usenet"].includes(protocol)) throw new Error("Choose Torznab or Newznab");
  const url = address(field(data.url, 2000));
  const path = field(data.path ?? "/api");
  if (!/^\/[\w./~-]*$/.test(path) || path.includes("..")) throw new Error("Use an API path such as /api");
  const same = old && old.url === url && old.path === path && old.protocol === protocol;
  const key = data.key ? field(data.key, 4096) : same ? old.key : "";
  if (!key) throw new Error("Enter the API key for this address");
  const priority = data.priority ?? 25, minimum = data.minimum ?? 1;
  if (!Number.isInteger(priority) || priority < 1 || priority > 50) throw new Error("Choose a priority from 1 to 50");
  if (!Number.isSafeInteger(minimum) || minimum < 0) throw new Error("Check the minimum number of seeders");
  return { id: old?.id ?? 0, version: randomUUID(), name: field(data.name), url, path, key, protocol,
    audiobook: categories(data.audiobook ?? "3030"), ebook: categories(data.ebook ?? "7000,7020"),
    priority, minimum, enabled: !!same && data.enabled === true };
}

export class RateLimit extends Error {
  until: number;
  constructor(response: Response) {
    super("Too many requests");
    const after = response.headers.get("retry-after") ?? "";
    this.until = /^\d+$/.test(after) ? Date.now() + Math.min(Number(after) * 1000, 8e15) : Date.parse(after) || 0;
  }
}

/** Keep the wait and failures separate for each indexer. */
export class Indexers {
  problems: Record<number, string> = {};
  #failures = new Map<number, { count: number; until: number }>();
  #next = new Map<string, number>();

  #ready(id: number) {
    const last = this.#failures.get(id);
    if (last && last.until > Date.now()) throw new Error(this.problems[id] ?? "Indexer paused");
  }

  async run<T>(id: number, task: (warn: (e: unknown) => void) => Promise<T>) {
    this.#ready(id);
    let warned = false;
    const warn = (e: unknown) => {
      warned = true;
      this.#ready(id);
      const count = (this.#failures.get(id)?.count ?? 0) + 1;
      const delay = count > 1 || e instanceof RateLimit ? Math.min(3600, 30 * 2 ** (count - 1)) : 0;
      const until = Math.max(Date.now() + delay * 1000, e instanceof RateLimit ? e.until : 0);
      this.#failures.set(id, { count, until });
      this.problems[id] = ownerMessage(e) + (delay ? " · paused until " + new Date(until).toISOString() : "");
    };
    try {
      const result = await task(warn);
      if (!warned) {
        this.#failures.delete(id);
        delete this.problems[id];
      }
      return result;
    } catch (e) {
      if (!(e instanceof AlreadyOwned)) warn(e);
      throw e;
    }
  }

  async request(d: Direct, url: string, check: () => void, download = false): Promise<{ file: Buffer } | { magnet: string }> {
    const origin = new URL(d.url).origin;
    const signal = AbortSignal.timeout(60_000);
    for (let hop = 0; hop <= 4; hop++) {
      if (!safeLink(url, d)) throw new Error("The download link leaves this indexer's address, so Fablarr didn't follow it. Adding the indexer through Prowlarr may work");
      if (url.startsWith("magnet:")) return { magnet: url };
      const delay = () => (this.#next.get(origin) ?? 0) - Date.now();
      while (delay() > 0) await wait(delay(), undefined, { signal });
      this.#ready(d.id);
      check();
      this.#next.set(origin, Date.now() + 2000);
      const res = await fetch(url, { redirect: "manual", signal }).catch(e => { throw unreachable("the indexer", d.url, e); });
      if (res.ok) return { file: await readBody(res, download ? 20_000_000 : 4_000_000) };
      await res.body?.cancel();
      if (res.status === 429 || res.headers.has("retry-after")) throw new RateLimit(res);
      const to = res.headers.get("location");
      if (!download || !to || res.status < 300 || res.status >= 400) throw new Error(`The indexer answered with error ${res.status}. Check its address, API path and key`);
      url = new URL(to, url).href;
    }
    throw new Error("Too many redirects");
  }

  async query(d: Direct, locked: boolean, check: () => void, search?: { kind: Kind; query: string }) {
    if (locked) throw new Locked();
    const url = new URL(d.url + d.path);
    url.searchParams.set("apikey", d.key);
    url.searchParams.set("t", search ? "search" : "caps");
    if (search) {
      url.searchParams.set("cat", d[search.kind]);
      url.searchParams.set("q", search.query);
      url.searchParams.set("limit", "100");
    }
    const answer = await this.request(d, url.href, check);
    if (!("file" in answer)) throw new Error("The indexer sent a magnet link instead of results. Check the API path");
    return parseResults(d, answer.file, !search);
  }
}

function safeLink(url: string, d: Direct) {
  if (/[\x00-\x1f\x7f]/.test(url)) return false;
  if (url.startsWith("magnet:?")) return d.protocol === "torrent" && !url.includes(d.key);
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) return false;
  const link = new URL(url);
  return !link.username && !link.password && link.origin === new URL(d.url).origin;
}

export function parseResults(d: Direct, data: Buffer, caps = false) {
  const results: Release[] = [];
  let fields: Record<string, string> = Object.create(null);
  let refused = false;
  const root = xml(data, ({ name, attrs, text }, parent) => {
    if (name === "error") {
      const code = /^\d{1,5}$/.test(attrs.code ?? "") ? attrs.code : "?";
      const description = (attrs.description ?? "").replaceAll(d.key, "…").slice(0, 150);
      throw new Error("Indexer error " + code + " · " + (/^[\w .,…'-]+$/.test(description) ? description : "Check the indexer settings"));
    }
    if (parent?.name === "item") {
      if (name.endsWith(":attr") && attrs.name) fields[attrs.name.toLowerCase()] = attrs.value ?? "";
      else if (name === "enclosure") {
        fields.enclosure = attrs.url ?? "";
        fields.length = attrs.length ?? "";
      } else fields[name] = text.trim();
    }
    if (name !== "item") return;
    const { title, enclosure, link, magneturl, infohash, length, size, pubDate, seeders, grabs, usenetdate, password } = fields;
    fields = Object.create(null);
    const url = [enclosure, link, magneturl].find((s) => s && safeLink(s, d));
    if (!url) { refused = true; return; }
    if (!title || results.length >= 100 || /https?:\/\/|magnet:\?/i.test(title)) return;
    const posted = d.protocol === "usenet" && usenetdate
      ? /^\d{10}$/.test(usenetdate) ? Number(usenetdate) * 1000 : Date.parse(usenetdate) : null;
    results.push({ title: title.slice(0, 500).replaceAll(d.key, "…"), site: d.name, siteId: d.id, protocol: d.protocol,
      priority: d.priority, minimum: d.minimum, url, size: Number(size || length) || 0,
      infoHash: infohash && /^[a-f0-9]{40}$/i.test(infohash) ? infohash.toLowerCase() : undefined,
      password: password === "1" || password === "true",
      grabs: /^\d{1,9}$/.test(grabs ?? "") ? Number(grabs) : null,
      published: posted || Date.parse(pubDate ?? "") || null, seeders: d.protocol === "torrent" && /^\d+$/.test(seeders ?? "") ? Number(seeders) : null });
  });
  if (root !== (caps ? "caps" : "rss")) throw new Error("The indexer's answer isn't what Torznab or Newznab sends. Check the address and API path");
  if (refused && !results.length) throw new Error("This indexer's download links lead to another address, which Fablarr doesn't follow. Adding it through Prowlarr may work");
  return results;
}
