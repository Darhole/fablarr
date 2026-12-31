// Adds torrents to qBittorrent and reads their progress. It has no way to
// pause, move, rename or delete a torrent, and drops tracker links on arrival.
import { Locked, type Config } from "./config.ts";
import { readBody, readJson } from "./http.ts";

export interface Torrent {
  hash: string;
  hashV1: string;
  name: string;
  savePath: string;
  progress: number;
  /** Finished, and its files are in their final place. */
  done: boolean;
  problem: string | null;
}
export interface TorrentFile {
  name: string;
  size: number;
  wanted: boolean;
}

export class QBit {
  #cfg: Config["qbit"];
  #cookie = "";
  #locked: boolean;
  constructor(cfg: Config["qbit"], locked: boolean) {
    this.#locked = locked;
    this.#cfg = { ...cfg, url: cfg.url.replace(/\/+$/, "") };
  }

  async #login(): Promise<void> {
    const { username, password } = this.#cfg;
    if (!username) throw new Error("qBittorrent isn't connected yet");
    const res = await this.#send("/api/v2/auth/login", { method: "POST", body: new URLSearchParams({ username, password }) });
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");
    if (!res.ok || (await readBody(res, 4096)).toString().trim() === "Fails." || !cookie) throw new Error("qBittorrent refused the login");
    this.#cookie = cookie;
  }

  async #send(path: string, init: RequestInit): Promise<Response> {
    const headers: Record<string, string> = { Referer: this.#cfg.url };
    if (this.#cfg.apiKey) headers.Authorization = `Bearer ${this.#cfg.apiKey}`;
    else if (this.#cookie) headers.Cookie = this.#cookie;
    try {
      return await fetch(this.#cfg.url + path, { ...init, redirect: "error", headers, signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new Error("Couldn't reach qBittorrent");
    }
  }

  async #call(path: string, init: RequestInit = {}): Promise<Response> {
    if (!this.#cfg.apiKey && !this.#cookie) await this.#login();
    let res = await this.#send(path, init);
    if ((res.status === 401 || res.status === 403) && !this.#cfg.apiKey) {
      await this.#login();
      res = await this.#send(path, init);
    }
    if (res.status === 401 || res.status === 403) throw new Error("qBittorrent refused the login");
    return res;
  }

  async #json(path: string): Promise<any[]> {
    const res = await this.#call(path);
    if (!res.ok) throw new Error(`qBittorrent answered with error ${res.status}`);
    try {
      return await readJson(res);
    } catch {
      throw new Error("qBittorrent sent an answer Fablarr can't read");
    }
  }

  async test() {
    const res = await this.#call("/api/v2/app/version");
    if (!res.ok || !/^v?\d+\./.test((await readBody(res, 4096)).toString()))
      throw new Error("Check the qBittorrent address. Expected its version");
  }

  async missingCategories(names: string[]) {
    const categories = await this.#json("/api/v2/torrents/categories");
    return names.filter(name => !Object.hasOwn(categories, name));
  }

  async list(category: string): Promise<Torrent[]> {
    const list = await this.#json(`/api/v2/torrents/info?${new URLSearchParams({ category })}`);
    return list.map((t) => {
      const state = String(t.state);
      return {
        hash: String(t.hash),
        hashV1: String(t.infohash_v1 || t.hash).toLowerCase(),
        name: String(t.name),
        savePath: String(t.save_path),
        progress: Number(t.progress),
        done: Number(t.progress) === 1 && /^(uploading|(stalled|queued|paused|stopped|forced)UP)$/.test(state),
        problem: state === "error" ? "qBittorrent reports an error" : state === "missingFiles" ? "Files are missing" : null,
      };
    });
  }

  async files(hash: string): Promise<TorrentFile[]> {
    const list = await this.#json(`/api/v2/torrents/files?${new URLSearchParams({ hash })}`);
    return list.map((f) => ({ name: String(f.name), size: Number(f.size), wanted: f.priority !== 0 }));
  }

  /** Adds a torrent that seeds without limit. */
  async add(torrent: { file: Buffer } | { magnet: string }, category: string, savePath: string): Promise<void> {
    if (this.#locked) throw new Locked();
    const form = new FormData();
    if ("file" in torrent) form.set("torrents", new Blob([new Uint8Array(torrent.file)]), "book.torrent");
    else form.set("urls", torrent.magnet);
    form.set("category", category);
    form.set("savepath", savePath);
    form.set("autoTMM", "false");
    form.set("ratioLimit", "-1");
    form.set("seedingTimeLimit", "-1");
    form.set("inactiveSeedingTimeLimit", "-1");
    const res = await this.#call("/api/v2/torrents/add", { method: "POST", body: form });
    if (!res.ok || (await readBody(res, 4096)).toString().trim() === "Fails.") throw new Error("qBittorrent didn't accept the torrent");
  }
}
