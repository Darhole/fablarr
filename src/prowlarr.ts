// Talks to Prowlarr only. Nothing here knows or contacts any particular site.
import { Locked } from "./config.ts";
import type { Item, Kind, Release } from "./types.ts";

const CATEGORY_ID: Record<Kind, number> = { audiobook: 3030, ebook: 7020 };

export interface Site {
  id: number;
  name: string;
  enabled: boolean;
}

export class Prowlarr {
  #url: string;
  #key: string;
  #locked: boolean;
  constructor(cfg: { url: string; apiKey: string }, locked: boolean) {
    this.#locked = locked;
    this.#url = cfg.url.replace(/\/+$/, "");
    this.#key = cfg.apiKey;
  }

  async #get(path: string, timeout: number): Promise<any> {
    if (!this.#key) throw new Error("Prowlarr isn't connected yet");
    let res: Response;
    try {
      res = await fetch(this.#url + path, { redirect: "error", headers: { "X-Api-Key": this.#key }, signal: AbortSignal.timeout(timeout) });
    } catch {
      throw new Error("Couldn't reach Prowlarr");
    }
    if (res.status === 401) throw new Error("Prowlarr refused the API key");
    if (!res.ok) throw new Error(`Prowlarr answered with error ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new Error("Prowlarr sent an answer Fablarr can't read");
    }
  }

  /** Torrent sites set up in Prowlarr. Prowlarr answers this from its own records, without contacting them. Keeps only the ID, name and state. */
  async sites(): Promise<Site[]> {
    const list: any[] = await this.#get("/api/v1/indexer", 15_000);
    return list
      .filter((i) => i.protocol === "torrent")
      .map((i) => ({ id: Number(i.id), name: String(i.name), enabled: Boolean(i.enable) }));
  }

  /** Searches only the sites that are switched on. With none, it refuses: Prowlarr reads an empty list as "all sites". */
  async search(item: Pick<Item, "kind" | "title" | "authors">, sites: () => number[]): Promise<Release[]> {
    if (this.#locked) throw new Locked();
    const plain = (s: string) => s.replace(/[’‘`]/g, "'").replace(/[^\p{L}\p{N}']+/gu, " ").trim();
    const title = plain(item.title.split(":")[0]!);
    let found = await this.#query(`${title} ${plain(item.authors[0] ?? "")}`.trim(), item.kind, sites);
    if (!found.length) found = await this.#query(title, item.kind, sites);
    return found;
  }

  async #query(query: string, kind: Kind, sites: () => number[]): Promise<Release[]> {
    const siteIds = sites(); // read each time, as one may just have been switched off
    if (!siteIds.length) throw new Error("No sites are switched on in Settings");
    const q = new URLSearchParams({ query, type: "search", limit: "100" });
    q.append("categories", String(CATEGORY_ID[kind]));
    for (const id of siteIds) q.append("indexerIds", String(id));
    const list: any[] = await this.#get(`/api/v1/search?${q}`, 90_000);
    const ours = list.filter((r) => r.protocol === "torrent" && siteIds.includes(r.indexerId));
    const usable = ours.filter((r) => this.#throughProwlarr(String(r.downloadUrl || r.magnetUrl)));
    if (ours.length && !usable.length) throw new Error("Prowlarr's download links don't go through Prowlarr. Check its address in Fablarr's settings");
    return usable
      .map((r) => ({
        title: String(r.title),
        site: String(r.indexer),
        siteId: Number(r.indexerId),
        size: Number(r.size) || 0,
        seeders: Number(r.seeders) || 0,
        url: String(r.downloadUrl || r.magnetUrl),
      }));
  }

  #throughProwlarr(url: string): boolean {
    return url.startsWith("magnet:") || (URL.canParse(url) && new URL(url).origin === new URL(this.#url).origin);
  }

  /** Gets the torrent through Prowlarr. Refuses any link that would go straight to a site. */
  async fetchTorrent(url: string): Promise<{ file: Buffer } | { magnet: string }> {
    if (this.#locked) throw new Locked();
    if (url.startsWith("magnet:")) return { magnet: url };
    if (!this.#throughProwlarr(url)) throw new Error("The download link doesn't go through Prowlarr");
    let res: Response;
    try {
      res = await fetch(url, { redirect: "manual", headers: { "X-Api-Key": this.#key }, signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new Error("Couldn't get the torrent from Prowlarr");
    }
    const to = res.headers.get("location");
    if (to?.startsWith("magnet:")) return { magnet: to };
    if (to) throw new Error("Prowlarr is set to redirect for this site. Turn off Redirect for it in Prowlarr");
    if (!res.ok) throw new Error(`Prowlarr couldn't get the torrent (error ${res.status})`);
    return { file: Buffer.from(await res.arrayBuffer()) };
  }
}
