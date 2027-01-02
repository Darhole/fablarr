import { clientKey, reportedKey, reportedPath } from "./client-path.ts";
import { forever } from "./seeding.ts";
import { Locked, type Config } from "./config.ts";
import { readBody } from "./http.ts";
import { folders, kinds } from "./media.ts";
import { torrent, type Torrent } from "./download.ts";
import { QBit } from "./qbit.ts";
import { RTorrent } from "./rtorrent.ts";

export type Client = Partial<Pick<QBit, "all" | "remove">> & Pick<QBit, "test" | "list" | "files" | "add" | "missingCategories"> & {
  // Clients that return all jobs can share one response across both book types.
  inventory?: () => Promise<(category: string) => Torrent[]>;
};

export function client(cfg: Config): Client {
  const { client: type, locked } = cfg;
  if (!type || type === "qBittorrent") return new QBit(cfg.qbit, locked);
  const { url, username, password } = cfg.qbit;
  const auth = "Basic " + Buffer.from(username + ":" + password).toString("base64");
  let cookie = "", session = "";
  async function post(body: string, xml = false, retry = true, check?: () => void): Promise<string> {
    const headers: Record<string, string> = { "Content-Type": xml ? "text/xml" : "application/json" };
    if (type !== "Deluge") headers.Authorization = auth;
    if (session) headers["X-Transmission-Session-Id"] = session;
    if (cookie) headers.Cookie = cookie;
    await check?.();
    let res;
    try {
      res = await fetch(url, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new Error("Couldn't reach the download client. Check the full address");
    }
    if (res.status === 409 && type === "Transmission" && retry) {
      session = res.headers.get("X-Transmission-Session-Id") ?? "";
      await res.body?.cancel();
      return post(body, false, false, check);
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error("Check the download client address and login");
    }
    if (type === "Deluge" && res.headers.has("set-cookie"))
      cookie = res.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
    return (await readBody(res)).toString();
  }
  if (type === "rTorrent") return new RTorrent(body => post(body, true), locked);
  async function transmissionJobs() {
    const fields = ["hashString", "name", "labels", "downloadDir", "percentDone", "status", "error", "uploadRatio", "isFinished"];
    const { torrents } = await transmission("torrent-get", { fields });
    return torrents.map((t: any) => ({ ...torrent(t.hashString, t.name, t.downloadDir, t.percentDone, ![1, 2].includes(t.status), t.error),
      tags: t.labels, stopped: t.status === 0, finished: t.isFinished === true, ratio: t.uploadRatio })) as Torrent[];
  }
  if (type === "Transmission") return {
    all: transmissionJobs,
    async remove(hash) {
      if (locked) throw new Locked();
      await transmission("torrent-remove", { ids: [hash], "delete-local-data": false });
    },
    async test() {
      if (!(await transmission("session-get", {})).version) throw new Error("Expected a Transmission version");
    },
    async missingCategories() { return []; },
    async list(category) { return (await this.inventory!())(category); },
    async inventory() {
      const { torrents } = await transmission("torrent-get", { fields: ["hashString", "name", "labels", "downloadDir", "percentDone", "status", "error"] });
      const labels = kinds.map(k => folders(cfg, k).category);
      if (torrents.some((t: any) => Array.isArray(t.labels) && labels.every(label => t.labels.includes(label))))
        throw new Error("A Transmission job has both book labels. Remove one label before importing");
      return category => torrents.filter((t: any) => Array.isArray(t.labels) && t.labels.includes(category))
        .map((t: any) => ({ ...torrent(t.hashString, t.name, t.downloadDir, t.percentDone, ![1, 2].includes(t.status), t.error),
          active: t.status === 4, failed: t.error === 3 })); // 1 and 2 are tracker warnings or errors, not a failed torrent.
    },
    async files(hash) {
      const { torrents } = await transmission("torrent-get", { ids: [hash], fields: ["files", "fileStats"] });
      const t = torrents[0];
      return t.files.map((f: any, i: number) => ({ name: f.name, size: f.length, wanted: t.fileStats[i].wanted }));
    },
    async add(data, category, dir, check, rules, tag) {
      if (locked) throw new Locked();
      const result = await transmission("torrent-add", { "download-dir": dir, labels: tag ? [category, tag] : [category],
        ...("file" in data ? { metainfo: data.file.toString("base64") } : { filename: data.magnet }) }, check);
      const added = result["torrent-added"];
      if (!added) throw new Error("Transmission didn't add it. Check for an existing copy");
      if (rules && rules.mode !== "client" && /^[a-f0-9]{40}$/i.test(added.hashString))
        await transmission("torrent-set", { ids: [added.hashString], seedIdleMode: 2, seedRatioMode: rules.mode === "forever" ? 2 : 1,
          ...(rules.mode === "limits" ? { seedRatioLimit: rules.ratio } : {}) });
    },
  };

  async function transmission(method: string, args: object, check?: () => void) {
    const answer = JSON.parse(await post(JSON.stringify({ method, arguments: args }), false, true, check));
    if (answer.result !== "success") throw new Error("Transmission refused the request");
    return answer.arguments;
  }

  if (type !== "Deluge") throw new Error("Choose a download client");
  async function deluge(method: string, params: unknown[] = [], check?: () => void, retry = true): Promise<any> {
    if (!cookie && method !== "auth.login" && !await deluge("auth.login", [password]))
      throw new Error("Deluge refused the password");
    const answer = JSON.parse(await post(JSON.stringify({ method, params, id: 1 }), false, false, check));
    if (answer.error) {
      cookie = "";
      if (retry && method.startsWith("core.get_") && answer.error.code === 1)
        return deluge(method, params, check, false);
      throw new Error("Check the Deluge password and Web UI daemon connection");
    }
    return answer.result;
  }
  return {
    async all() {
      const rows = await deluge("core.get_torrents_status", [{}, ["name", "save_path", "progress"]]);
      return Object.entries(rows).map(([hash, t]: any) => torrent(hash, t.name, t.save_path, t.progress / 100, false, false));
    },
    async test() {
      if (!await deluge("web.connected")) throw new Error("Connect the Deluge Web UI to its daemon first");
    },
    async missingCategories() { return []; },
    async list(category) { return (await this.inventory!())(category); },
    async inventory() {
      const rows = await deluge("core.get_torrents_status", [{}, ["name", "save_path", "progress", "state"]]);
      return category => {
        const dir = kinds.map(k => folders(cfg, k)).find(f => f.category === category)!.remote;
        return Object.entries(rows).filter(([, t]: any) => reportedKey(reportedPath(t.save_path, dir)) === clientKey(dir))
          .map(([hash, t]: any) => ({ ...torrent(hash, t.name, t.save_path, t.progress / 100,
            ["Seeding", "Paused", "Queued"].includes(t.state), t.state === "Error"), active: t.state === "Downloading" }));
      };
    },
    async files(hash) {
      const t = await deluge("core.get_torrent_status", [hash, ["files", "file_priorities"]]);
      return t.files.map((f: any) => ({ name: f.path, size: f.size, wanted: t.file_priorities[f.index] > 0 }));
    },
    async add(data, _category, download_location, check, rules = forever) {
      if (locked) throw new Locked();
      const options = { download_location, move_completed: false,
        ...(rules.mode === "client" ? {} : { stop_at_ratio: rules.mode === "limits" }),
        ...(rules.mode === "limits" ? { stop_ratio: rules.ratio, remove_at_ratio: false } : {}) };
      const id = "file" in data ? await deluge("core.add_torrent_file", ["book.torrent", data.file.toString("base64"), options], check)
        : await deluge("core.add_torrent_magnet", [data.magnet, options], check);
      if (!id) throw new Error("Deluge didn't add the download");
    },
  };
}
