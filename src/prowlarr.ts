import { RateLimit } from "./indexers.ts";
// Talks to Prowlarr, and follows its redirects to fetch a file. Nothing here knows any particular site.
import { createHash } from "node:crypto";
import { Locked, type Config } from "./config.ts";
import { isPrivate, readBody, readJson, unreachable } from "./http.ts";
import { namesOf, splitEdition } from "./match.ts";
import type { Item, Kind, Release } from "./types.ts";

const CATEGORY_IDS: Record<Kind, number[]> = { audiobook: [3030], ebook: [7000, 7020] };

// Prowlarr expands Books to all its subcategories. Only other Books subcategories rule out an ebook.
function ebookCategories(categories?: { id: number }[]): boolean {
  return !categories || categories.every(({ id }) => id <= 7000 || id >= 8000 || id === 7020);
}

export interface Site {
  id: number;
  name: string;
  enabled: boolean;
  identity: string;
  protocol?: Release["protocol"];
  priority?: number;
  minimum?: number;
}

/** A number can be reused after an indexer is replaced, but not the time it was added. Never expose its connection fields. */
export function siteIdentity(i: any): string {
  const urls = (i.fields ?? []).filter((f: any) => /^(baseUrl|apiPath|url)$/i.test(f.name)).map((f: any) => f.value);
  return createHash("sha256").update(JSON.stringify([i.name, i.implementation, i.definitionName, i.configContract, i.added, urls, ...(i.protocol === "usenet" ? ["usenet"] : [])])).digest("hex");
}

export class Prowlarr {
  #url: string;
  #key: string;
  #locked: boolean;
  /** Where its indexers are, as set in Prowlarr. Some run at home, such as NZBHydra. */
  #origins = new Set<string>();
  constructor(cfg: Config["prowlarr"], locked: boolean) {
    this.#locked = locked;
    this.#url = cfg.url.replace(/\/+$/, "");
    this.#key = cfg.apiKey;
  }

  async #get(path: string, timeout: number): Promise<any> {
    if (!this.#key) throw new Error("Prowlarr isn't connected yet. Set it up in Settings > Indexers");
    let res: Response;
    try {
      res = await fetch(this.#url + path, { redirect: "error", headers: { "X-Api-Key": this.#key }, signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      throw unreachable("Prowlarr", this.#url, e);
    }
    if (!res.ok && (res.status === 429 || res.headers.has("retry-after"))) throw new RateLimit(res);
    if (res.status === 401) throw new Error("Prowlarr refused the API key. Copy it again from Prowlarr's Settings > General");
    if (!res.ok) throw new Error(`Prowlarr answered with error ${res.status}`);
    try {
      return await readJson(res);
    } catch {
      throw new Error("Prowlarr sent an answer Fablarr can't read");
    }
  }

  async test() {
    const status = await this.#get("/api/v1/system/status", 15_000);
    if (!status?.version) throw new Error("That address answered, but not the way Prowlarr does. Check it, including any URL base");
  }

  /** Prowlarr answers from its own records without contacting the indexers. */
  async sites(): Promise<Site[]> {
    const list: any[] = await this.#get("/api/v1/indexer", 15_000);
    this.#origins = new Set(list.flatMap((i) => i.fields ?? []).filter((f: any) => f.name === "baseUrl" && URL.canParse(f.value)).map((f: any) => new URL(f.value).origin));
    return list
      .filter((i) => i.protocol === "torrent" || i.protocol === "usenet")
      .map((i) => {
        const minimum = i.fields?.find((f: any) => f.name === "minimumSeeders")?.value;
        return { id: Number(i.id), name: String(i.name), enabled: Boolean(i.enable), identity: siteIdentity(i),
          protocol: i.protocol, priority: Number(i.priority) || 25, minimum: Number.isInteger(minimum) && minimum >= 0 ? minimum : 1 };
      });
  }

  /**
   * Searches only the sites that are switched on. With none, it refuses: Prowlarr reads an empty list as "all sites".
   * If nothing turns up it tries once more, as long as that's still `allowed`.
   */
  async search(item: Pick<Item, "kind" | "title" | "authors">, sites: () => number[] | Promise<number[]>, allowed = () => true, warn?: (e: unknown) => void): Promise<Release[]> {
    if (this.#locked) throw new Locked();
    return searchTerms(item, q => this.#query(q, item.kind, sites), allowed, warn);
  }

  async #query(query: string, kind: Kind, sites: () => number[] | Promise<number[]>): Promise<Release[]> {
    const siteIds = await sites(); // read each time, as one may just have been switched off
    if (!siteIds.length) throw new Error("No indexers are switched on in Settings");
    const q = new URLSearchParams({ query, type: "search", limit: "100" });
    for (const id of CATEGORY_IDS[kind]) q.append("categories", String(id));
    for (const id of siteIds) q.append("indexerIds", String(id));
    const list: any[] = await this.#get(`/api/v1/search?${q}`, 90_000);
    const found = list
      .filter((r) => (r.protocol === "torrent" || r.protocol === "usenet") && siteIds.includes(r.indexerId))
      .filter((r) => kind !== "ebook" || ebookCategories(r.categories))
      .map((r) => ({
        title: String(r.title).replaceAll(this.#key, "…").slice(0, 500),
        site: String(r.indexer),
        siteId: Number(r.indexerId),
        infoHash: typeof r.infoHash === "string" && /^[a-f0-9]{40}$/i.test(r.infoHash) ? r.infoHash.toLowerCase() : undefined,
        size: Number(r.size) || 0,
        protocol: r.protocol,
        seeders: r.protocol === "torrent" && typeof r.seeders === "number" ? r.seeders : null,
        grabs: Number.isInteger(r.grabs) && r.grabs >= 0 ? r.grabs : null,
        password: r.password === true || r.password === 1,
        published: Date.parse(r.usenetDate) || Date.parse(r.publishDate) || null,
        url: String(r.downloadUrl || r.magnetUrl),
      }));
    const usable = found.filter((r) => this.#throughProwlarr(r.url) && !/https?:\/\/|magnet:\?/i.test(r.title));
    if (found.length && !usable.length) throw new Error("Prowlarr's download links don't go through Prowlarr. Check its address in Fablarr's settings");
    return usable;
  }

  #throughProwlarr(url: string): boolean {
    // qBittorrent reads one link per line, so a line break could carry a second address.
    if (/[\u0000-\u001f\u007f]/.test(url)) return false;
    if (url.startsWith("magnet:")) return true;
    return /^https?:\/\//i.test(url) && URL.canParse(url) && new URL(url).origin === new URL(this.#url).origin;
  }

  /** Gets a torrent or NZB, from Prowlarr or from wherever it redirects to. It always does that for Usenet. */
  async fetchTorrent(url: string, check?: () => void | Promise<void>, site = "the indexer"): Promise<{ file: Buffer } | { magnet: string }> {
    if (this.#locked) throw new Locked();
    if (!this.#throughProwlarr(url)) throw new Error("The download link doesn't go through Prowlarr");
    let left = false;
    for (let hop = 0; hop <= 4; hop++) {
      await check?.();
      if (url.startsWith("magnet:")) return { magnet: url };
      // The indexer's link can hold a private key, so it never goes in a message.
      const failed = (status?: number) => new Error(left ? `Couldn't get the file from ${site}${status ? ` (error ${status})` : ""}. Check that your account there has downloads left`
        : status === 401 ? "Prowlarr refused the API key. Copy it again from Prowlarr's Settings > General"
        : `Prowlarr couldn't get the file from ${site}${status ? ` (error ${status})` : ""}. Prowlarr's log may say why`);
      let res: Response;
      try {
        res = await fetch(url, { redirect: "manual", headers: left ? {} : { "X-Api-Key": this.#key }, signal: AbortSignal.timeout(60_000) });
      } catch {
        throw left ? failed() : new Error(`Prowlarr didn't answer when asked for the file from ${site}. Check that it's running`);
      }
      if (res.ok) return { file: await readBody(res) };
      await res.body?.cancel();
      if (res.status === 429 || res.headers.has("retry-after")) throw new RateLimit(res);
      const to = res.headers.get("location");
      if (!to || res.status < 300 || res.status >= 400) throw failed(res.status);
      const next = URL.canParse(to, url) ? new URL(to, url).href : "";
      const inside = this.#throughProwlarr(next);
      // An indexer must not be able to send Fablarr back into Prowlarr.
      if (!/^(https?:\/\/|magnet:\?)/i.test(next) || (left && inside && !next.startsWith("magnet:"))) throw new Error("The download link leads somewhere Fablarr can't use");
      left ||= !inside;
      // Nor to anything else at home, unless it's an indexer's own address in Prowlarr.
      if (!next.startsWith("magnet:") && !inside && !this.#origins.has(new URL(next).origin)) {
        const home = await isPrivate(next).catch(() => { throw new Error(`Couldn't look up the address of ${site}. Check Fablarr's internet connection and DNS`); });
        if (home) throw new Error("The download link leads to a private address that isn't an indexer in Prowlarr");
      }
      url = next;
    }
    throw new Error("Too many redirects");
  }
}

export async function searchTerms(item: Pick<Item, "title" | "authors">, query: (q: string) => Promise<Release[]>, allowed = () => true, warn?: (e: unknown) => void) {
  const plain = (s: string) => s.replace(/[’‘`]/g, "'").replace(/[^\p{L}\p{N}']+/gu, " ").trim();
  // Without an edition, which releases rarely name, and under both names if the book has two.
  const titles = namesOf(splitEdition(item.title).title.split(":")[0]!).map(plain);
  const each = async (author: string) => {
    const found = new Map<string, Release>();
    let failure: unknown;
    for (const title of titles) {
      if (!allowed()) break;
      try {
        for (const r of await query(`${title} ${author}`.trim())) found.set(r.url, r);
      } catch (e) {
        failure = e;
        if (e instanceof RateLimit) break;
      }
    }
    if (failure && !found.size) throw failure;
    if (failure) warn?.(failure);
    return [...found.values()];
  };
  const found = await each(plain(item.authors[0] ?? ""));
  return found.length || !allowed() ? found : each("");
}
