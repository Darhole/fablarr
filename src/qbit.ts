import { forever } from "./seeding.ts";
import { Locked, type Config } from "./config.ts";
import { readBody, readJson, unreachable } from "./http.ts";

import type { Torrent, TorrentFile } from "./download.ts";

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
    if (!username) throw new Error("qBittorrent isn't connected yet. Set it up in Settings > Download Clients");
    const res = await this.#send("/api/v2/auth/login", { method: "POST", body: new URLSearchParams({ username, password }) });
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]!).join("; ");
    if (!res.ok || (await readBody(res, 4096)).toString().trim() === "Fails." || !cookie) throw new Error("qBittorrent refused the login. Check it in Settings > Download Clients");
    this.#cookie = cookie;
  }

  async #send(path: string, init: RequestInit): Promise<Response> {
    const headers: Record<string, string> = { Referer: this.#cfg.url };
    if (this.#cfg.apiKey) headers.Authorization = `Bearer ${this.#cfg.apiKey}`;
    else if (this.#cookie) headers.Cookie = this.#cookie;
    try {
      return await fetch(this.#cfg.url + path, { ...init, redirect: "error", headers, signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      throw unreachable("qBittorrent", this.#cfg.url, e);
    }
  }

  async #call(path: string, init: RequestInit = {}, check?: () => void): Promise<Response> {
    if (!this.#cfg.apiKey && !this.#cookie) await this.#login();
    await check?.();
    let res = await this.#send(path, init);
    if ((res.status === 401 || res.status === 403) && !this.#cfg.apiKey) {
      await this.#login();
      await check?.();
      res = await this.#send(path, init);
    }
    if (res.status === 401 || res.status === 403) throw new Error("qBittorrent refused the login. Check it in Settings > Download Clients");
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
      throw new Error("That address answered, but not the way qBittorrent does. Check the Web UI address");
  }

  async missingCategories(names: string[]) {
    const categories = await this.#json("/api/v2/torrents/categories");
    return names.filter(name => !Object.hasOwn(categories, name));
  }

  async list(category: string): Promise<Torrent[]> {
    const list = await this.#json("/api/v2/torrents/info" + (category ? "?" + new URLSearchParams({ category }) : ""));
    return list.map((t) => {
      const state = String(t.state);
      return {
        hash: String(t.hash),
        hashV1: String(t.infohash_v1 || t.hash).toLowerCase(),
        name: String(t.name),
        savePath: String(t.save_path),
        progress: Number(t.progress),
        tags: String(t.tags ?? "").split(",").map(s => s.trim()),
        stopped: /^(paused|stopped)UP$/.test(state), ratio: t.ratio, seconds: t.seeding_time,
        ratioLimit: t.max_ratio ?? t.ratio_limit, minutesLimit: t.max_seeding_time ?? t.seeding_time_limit,
        // Before 5.3 the first goal always counted. Default can inherit MatchAll from a category.
        requireAll: t.share_limits_mode !== undefined && t.share_limits_mode !== "MatchAny",
        unknownGoal: t.max_inactive_seeding_time >= 0 || t.min_seed_count >= 0,
        done: Number(t.progress) === 1 && /^(uploading|(stalled|queued|paused|stopped|forced)UP)$/.test(state),
        active: /^(downloading|stalledDL|forcedDL|metaDL|forcedMetaDL)$/.test(state),
        failed: state === "error",
        problem: state === "error" ? "qBittorrent reports an error" : state === "missingFiles" ? "Files are missing" : null,
      };
    });
  }

  async files(hash: string): Promise<TorrentFile[]> {
    const list = await this.#json(`/api/v2/torrents/files?${new URLSearchParams({ hash })}`);
    return list.map((f) => ({ name: String(f.name), size: Number(f.size), wanted: f.priority !== 0 }));
  }

  async all() { return this.list(""); }

  async remove(hash: string) {
    if (this.#locked) throw new Locked();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(hash)) throw new Error("Unexpected torrent hash");
    const body = new URLSearchParams({ hashes: hash, deleteFiles: "false" });
    const res = await this.#call("/api/v2/torrents/delete", { method: "POST", body });
    if (!res.ok) throw new Error("qBittorrent refused removal");
  }

  async add(torrent: { file: Buffer } | { magnet: string }, category: string, savePath: string, check?: () => void, rules = forever, tag = ""): Promise<void> {
    if (this.#locked) throw new Locked();
    const form = new FormData();
    if ("file" in torrent) form.set("torrents", new Blob([new Uint8Array(torrent.file)]), "book.torrent");
    else form.set("urls", torrent.magnet);
    form.set("category", category);
    form.set("savepath", savePath);
    form.set("autoTMM", "false");
    if (tag) form.set("tags", tag);
    if (rules.mode !== "client") {
      form.set("ratioLimit", String(rules.mode === "limits" && rules.ratio || -1));
      form.set("seedingTimeLimit", String(rules.mode === "limits" && rules.days * 1440 || -1));
      form.set("inactiveSeedingTimeLimit", "-1");
      form.set("minSeedCountLimit", "-1");
      if (rules.mode === "limits") form.set("shareLimitsMode", "MatchAny");
    }
    const res = await this.#call("/api/v2/torrents/add", { method: "POST", body: form }, check);
    if (!res.ok || (await readBody(res, 4096)).toString().trim() === "Fails.") throw new Error(`qBittorrent didn't accept the torrent${res.ok ? "" : ` (error ${res.status})`}. It may already have it. qBittorrent's own log may say why`);
  }
}
