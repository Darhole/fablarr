import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import { Locked, type Config } from "./config.ts";
import type { Torrent, TorrentFile } from "./download.ts";
import { readJson } from "./http.ts";
import { folders, realFolder } from "./media.ts";
import type { Kind } from "./types.ts";
import { xml } from "./xml.ts";

export interface Usenet {
  client: string;
  url: string;
  apiKey: string;
  username: string;
  password: string;
}

export function checkNzb(file: Buffer) {
  let segments = 0;
  const root = xml(file, ({ name, attrs, text }, parent) => {
    if (name === "meta" && attrs.type?.toLowerCase() === "password" && text.trim())
      throw new Error("Password-protected NZB. Check the release");
    if (name === "file" && parent?.name !== "nzb") throw new Error("Invalid NZB file");
    if (name === "segments" && parent?.name !== "file") throw new Error("Invalid NZB file");
    if (name === "segment") {
      if (parent?.name !== "segments" || !text.trim() || !(Number(attrs.number) > 0) || !(Number(attrs.bytes) > 0))
        throw new Error("Invalid NZB segment");
      segments++;
    }
  });
  if (root !== "nzb" || !segments) throw new Error("Expected an NZB with file segments");
}

/** Only job IDs returned by add are followed. Keep IDs separate across clients and servers. */
export function usenet(cfg: Config) {
  const { client, url, apiKey, username, password } = cfg.usenet!;
  const sab = client === "SABnzbd";
  const hash = (id: string | number) => "u" + createHash("sha256").update(JSON.stringify([client, url, String(id)])).digest("hex");

  async function call(mode: string, params: unknown[] = [], form?: FormData, check?: () => void) {
    const endpoint = new URL(url + (sab ? "/api" : "/jsonrpc"));
    const headers: Record<string, string> = {};
    let body: FormData | string | undefined;
    if (sab) {
      endpoint.search = new URLSearchParams({ mode, apikey: apiKey, output: "json", limit: "1000" }).toString();
      body = form;
    } else {
      headers.Authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");
      headers["Content-Type"] = "application/json";
      body = JSON.stringify({ method: mode, params, id: 1 });
    }
    await check?.();
    const res = await fetch(endpoint, { method: body ? "POST" : "GET", headers, body,
      redirect: "error", signal: AbortSignal.timeout(20_000) }).catch(() => { throw new Error("Couldn't reach the Usenet client"); });
    if (!res.ok) throw new Error("Check the Usenet client address and login");
    const data = await readJson(res);
    if (data.error || data.status === false) throw new Error("The Usenet client refused the request");
    return sab ? data : data.result;
  }

  return {
    async test() {
      const answer = await call("version");
      if (typeof (sab ? answer.version : answer) !== "string") throw new Error("Expected a Usenet client version");
      await call(sab ? "queue" : "listgroups");
    },
    async add(file: Buffer, category: string, title: string, check: () => void) {
      if (cfg.locked) throw new Locked();
      checkNzb(file);
      const filename = title.replace(/[^\p{L}\p{N} -]/gu, " ").trim().slice(0, 70) + ".nzb";
      if (sab) {
        const form = new FormData();
        form.set("name", new Blob([new Uint8Array(file)]), filename);
        form.set("cat", category);
        const answer = await call("addfile", [], form, check);
        const id = answer.nzo_ids?.[0];
        if (typeof id !== "string" || !id) throw new Error("SABnzbd didn't return a job ID");
        return hash(id);
      }
      const id = await call("append", [filename, file.toString("base64"), category, 0, false, false, "", 0, "SCORE", []], undefined, check);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error("NZBGet didn't return a job ID");
      return hash(id);
    },
    async jobs() {
      const queue = await call(sab ? "queue" : "listgroups");
      const history = await call("history");
      const jobs = new Map<string, Torrent>();
      function record(row: any, finished: boolean) {
        const id = hash(sab ? row.nzo_id : row.NZBID);
        const status = String(sab ? row.status : row.Status);
        const done = finished && (sab ? status === "Completed" : status.startsWith("SUCCESS/"));
        const failed = /fail|password|encrypted|deleted|aborted|error/i.test(status) || (!sab && finished && !done)
          || (sab && (row.encrypted === true || /^ENCRYPTED \//i.test(row.filename ?? "")));
        const progress = sab ? Number(row.percentage) / 100 : 1 - row.RemainingSizeMB / row.FileSizeMB;
        jobs.set(id, { hash: id, hashV1: id, name: "", savePath: sab ? row.storage : row.FinalDir || row.DestDir,
          progress: done ? 1 : Math.max(0, Math.min(0.99, progress || 0)), done: done && !failed,
          problem: failed ? "Usenet job failed or needs a password. Check the client" : null });
      }
      for (const row of sab ? queue.queue.slots : queue) record(row, false);
      for (const row of sab ? history.history.slots : history) record(row, true);
      return jobs;
    },
  };
}

/** History gives the finished job's own folder (sometimes a single file), not a file list. */
export function finishedFiles(cfg: Config, kind: Kind, job: Torrent): TorrentFile[] {
  if (!job.done) throw new Error("Wait for the Usenet client to finish");
  const { downloads, remote } = folders(cfg, kind);
  const dir = job.savePath;
  if (!dir || !path.isAbsolute(dir) || dir.split("/").includes("..") || !path.normalize(dir).startsWith(remote + "/"))
    throw new Error("Check the completed Usenet folder and Remote Path Mappings");
  const relative = path.relative(remote, dir);
  if (!relative) throw new Error("Each Usenet job needs its own folder");
  const local = path.join(downloads, relative);
  realFolder(cfg.mediaDir, path.dirname(local));
  const files: TorrentFile[] = [];
  let count = 0;
  function visit(file: string, depth: number) {
    if (++count > 5000 || depth > 30) throw new Error("Too many files or folders in the Usenet job");
    const stat = lstatSync(file);
    if (stat.isDirectory()) for (const child of readdirSync(file)) visit(path.join(file, child), depth + 1);
    else if (stat.isFile()) files.push({ name: path.relative(downloads, file), size: stat.size, wanted: true });
    else throw new Error("Use real files and folders for Usenet downloads");
  }
  visit(local, 0);
  return files;
}
