import { clientRelative, parentsOf, possibleAlias, pathStyle, reportedKey, reportedPath } from "./client-path.ts";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import { Locked, type Config } from "./config.ts";
import type { Torrent, TorrentFile } from "./download.ts";
import { Detailed } from "./errors.ts";
import { readJson, said, unreachable } from "./http.ts";
import { folders, kinds, realFolder } from "./media.ts";
import type { Kind } from "./types.ts";
import { xml } from "./xml.ts";

export interface Usenet {
  client: string;
  url: string;
  apiKey: string;
  username: string;
  password: string;
}

const badNzb = "The indexer sent a damaged NZB, or something else such as a login page. Check your account there, or try another release";

/** Checks an NZB and leaves out the indexer's key. Anything wrong with its XML means the same to whoever asked for it. */
export function checkNzb(file: Buffer, key = "") {
  try { return readNzb(file, key); }
  catch (e) { throw e instanceof BadNzb ? e : new Error(badNzb); }
}
class BadNzb extends Error {}

function readNzb(file: Buffer, key: string) {
  // Discard only the standard public identifier. No DTD is read or passed to the client.
  const text = new TextDecoder("utf-8", { fatal: true }).decode(file).replace(
    /^(\s*(?:<\?xml [^?]*\?>\s*)?)<!DOCTYPE nzb PUBLIC "-\/\/newzBin\/\/DTD NZB 1\.1\/\/EN"\s+"http:\/\/www\.newzbin\.com\/DTD\/nzb\/nzb-1\.1\.dtd">/, "$1");
  let start = 0, end = 0;
  let segments = 0;
  const root = xml(text, ({ name, attrs, text, start: offset }, parent, after) => {
    if (name === "head") {
      if (end || parent?.name !== "nzb") throw new Error(badNzb);
      start = offset;
      end = after;
    }
    if (name === "meta" && attrs.type?.toLowerCase() === "password" && text.trim())
      throw new BadNzb("This Usenet release needs a password, so Fablarr skipped it");
    if (name === "file" && parent?.name !== "nzb") throw new Error(badNzb);
    if (name === "segments" && parent?.name !== "file") throw new Error(badNzb);
    if (name === "segment") {
      if (parent?.name !== "segments" || !text.trim() || !(Number(attrs.number) > 0) || !(Number(attrs.bytes) > 0))
        throw new Error(badNzb);
      segments++;
    }
  });
  if (root !== "nzb" || !segments) throw new Error(badNzb);
  const clean = text.slice(0, start) + text.slice(end);
  if (key && clean.includes(key)) throw new BadNzb("The NZB contains the indexer key");
  return Buffer.from(clean);
}

/** Only job IDs returned by add are followed. Keep IDs separate across clients and servers. */
export function usenet(cfg: Config) {
  const { client, url, apiKey, username, password } = cfg.usenet!;
  const sab = client === "SABnzbd";
  const hash = (id: string | number, tag: string) => "u" + createHash("sha256").update(JSON.stringify([client, url, String(id), tag])).digest("hex");

  const odd = `That address answered, but not the way ${client} does. Check the web address, without /api or /jsonrpc`;
  async function call(mode: string, params: unknown[] = [], form?: FormData, check?: () => void) {
    const endpoint = new URL(url + (sab ? "/api" : "/jsonrpc"));
    const headers: Record<string, string> = {};
    let body: FormData | string | undefined;
    if (sab) {
      endpoint.search = new URLSearchParams({ mode, apikey: apiKey, output: "json" }).toString();
      if (mode === "queue" || mode === "history") endpoint.searchParams.set("limit", "1000");
      if (mode === "history" && form) {
        endpoint.searchParams.set("name", "delete");
        endpoint.searchParams.set("value", String(params[0]));
        endpoint.searchParams.set("del_files", "0");
      }
      body = form;
    } else {
      headers.Authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");
      headers["Content-Type"] = "application/json";
      body = JSON.stringify({ method: mode, params, id: 1 });
    }
    await check?.();
    const res = await fetch(endpoint, { method: body ? "POST" : "GET", headers, body,
      redirect: "error", signal: AbortSignal.timeout(20_000) }).catch(e => { throw unreachable(client, url, e); });
    if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? `${client} refused the login. Check it in Settings > Download Clients`
      : `${client} answered with error ${res.status}. Check its address`);
    const data = Object(await readJson(res).catch(() => { throw new Error(odd); }));
    if (data.error || data.status === false)
      throw new Error(`${client} refused the request${said(data.error?.message ?? data.error, apiKey, username, password)}. Check its login in Settings > Download Clients, and its own log`);
    return sab ? data : data.result;
  }

  return {
    async test() {
      const answer = await call("version");
      if (typeof (sab ? answer.version : answer) !== "string") throw new Error(odd);
      await call(sab ? "queue" : "listgroups", [0]);
    },
    async add(file: Buffer, category: string, title: string, check: () => void, key = "") {
      if (cfg.locked) throw new Locked();
      file = checkNzb(file, key);
      // IDs can repeat after a client reset. The name survives in both queue and history.
      const tag = "fab" + Date.now() + randomBytes(12).toString("hex");
      const filename = tag + " " + title.replace(/[^\p{L}\p{N} -]/gu, " ").trim().slice(0, 70) + ".nzb";
      if (sab) {
        const form = new FormData();
        form.set("name", new Blob([new Uint8Array(file)]), filename);
        form.set("cat", category);
        form.set("nzbname", filename.slice(0, -4));
        const answer = await call("addfile", [], form, check);
        const id = answer.nzo_ids?.[0];
        if (typeof id !== "string" || !id) throw new Error("SABnzbd didn't return a job ID");
        return hash(id, tag);
      }
      const id = await call("append", [filename, file.toString("base64"), category, 0, false, false, "", 0, "SCORE", []], undefined, check);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error("NZBGet didn't return a job ID");
      return hash(id, tag);
    },
    async remove(id: string | number) {
      if (cfg.locked) throw new Locked();
      if (sab) {
        if (typeof id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Unexpected SABnzbd job ID");
        if ((await call("history", [id], new FormData())).status !== true) throw new Error("SABnzbd refused removal");
      } else if (!Number.isSafeInteger(id) || !await call("editqueue", ["HistoryDelete", 0, "", [id]]))
        throw new Error("NZBGet refused removal");
    },
    async jobs(inspect?: (paths: string[], complete: boolean) => void) {
      const queue = await call(sab ? "queue" : "listgroups", [0]);
      const history = await call("history", [false]);
      const jobs = new Map<string, Torrent>();
      const paths = new Map<string, number>();
      const styles = new Set<string>();
      const mapping = kinds.map(k => folders(cfg, k).remote).find(dir => pathStyle(dir) === "unc") ?? "/";
      let invalid = false;
      function record(row: any, finished: boolean) {
        const savePath = sab ? row.storage : row.FinalDir || row.DestDir;
        if (savePath) {
          const folder = reportedKey(reportedPath(savePath, mapping))?.toLowerCase();
          if (!folder) invalid = true;
          else {
            styles.add(pathStyle(folder));
            paths.set(folder, (paths.get(folder) ?? 0) + 1);
          }
        }
        const name = sab ? finished ? row.name : row.filename : row.NZBName;
        const tag = /^fab(\d{13})[a-f0-9]{24}/.exec(name);
        if (!tag) return;
        const id = hash(sab ? row.nzo_id : row.NZBID, tag[0]);
        const status = String(sab ? row.status : row.Status);
        const done = finished && (sab ? status === "Completed" : status.startsWith("SUCCESS/"));
        const encrypted = sab ? row.labels?.includes("ENCRYPTED") : status === "WARNING/PASSWORD";
        const failed = sab ? status === "Failed" : finished && !done;
        const progress = sab ? Number(row.percentage) / 100 : 1 - row.RemainingSizeMB / row.FileSizeMB;
        // NZBGet HistoryDelete can erase the destination even after a manual good mark.
        const safe = done && ["NONE", "SKIPPED", "SUCCESS"].includes(row.ParStatus) &&
          ["NONE", "SKIPPED", "SUCCESS"].includes(row.UnpackStatus) && row.DeleteStatus === "NONE";
        jobs.set(id, { jobId: sab ? row.nzo_id : safe ? row.NZBID : undefined, hash: id, hashV1: id, name, savePath, submitted: Number(tag[1]),
          progress: done ? 1 : Math.max(0, Math.min(0.99, progress || 0)), done: done && !encrypted,
          history: finished, failed: !!(encrypted || (sab ? status === "Failed" : status.startsWith("FAILURE/"))),
          problem: encrypted ? "Encrypted job. Check the password in the Usenet client" : failed ? "Usenet job failed. Check the client history" : null });
      }
      const queued = sab ? queue.queue.slots : queue;
      const finished = sab ? history.history.slots : history;
      for (const row of queued) record(row, false);
      for (const row of finished) record(row, true);
      const windowsPaths = [...paths.keys()].filter(p => pathStyle(p) !== "posix");
      const parents = new Set<string>();
      for (const dir of paths.keys())
        for (const p of parentsOf(dir)) parents.add(p);
      for (const job of jobs.values()) if (job.savePath) {
        const dir = reportedKey(reportedPath(job.savePath, mapping))?.toLowerCase();
        if (!dir) continue;
        if (windowsPaths.length) job.mayAlias = file => windowsPaths.some(p => possibleAlias(p, file));
        job.uncertain = invalid || styles.size > 1 || !!job.mayAlias?.(dir);
        job.shared = paths.get(dir)! > 1 || parents.has(dir);
        for (const p of parentsOf(dir)) if (paths.has(p)) job.shared = true;
      }
      inspect?.([...paths.keys()], !invalid && styles.size <= 1 && (!sab || (queued.length < 1000 && finished.length < 1000)) &&
        queued.every((r: any) => sab ? r.storage : r.FinalDir || r.DestDir));
      return jobs;
    },
  };
}

/** History gives the finished job's own folder (sometimes a single file), not a file list. */
export function finishedFiles(cfg: Config, kind: Kind, job: Torrent, chosen = false): TorrentFile[] {
  if (!job.done) throw new Error("Wait for the Usenet client to finish");
  const { downloads, remote } = folders(cfg, kind);
  const dir = job.savePath;
  const relative = dir && clientRelative(remote, reportedPath(dir, remote));
  if (relative === null)
    throw new Detailed("The finished job isn't in the download folder", `The client saved it in ${dir || "an unknown folder"}, and Fablarr expected it in ${remote}. Check Remote Path Mappings, and the category's folder in the client`);
  if (!relative) throw new Error("Each Usenet job needs its own folder");
  const local = path.join(downloads, relative);
  realFolder(cfg.mediaDir, path.dirname(local));
  const root = lstatSync(local);
  if (!chosen) {
    if (job.shared) throw new Error("Several jobs share these files. In Review, choose Match files and select only this book");
    if (!job.submitted || !(Math.floor(root.birthtimeMs) > job.submitted))
      throw new Error("These files may be older than the job. In Review, choose Match files and select only this book");
  }
  const files: TorrentFile[] = [];
  let count = 0;
  function visit(file: string, depth: number) {
    if (++count > 5000 || depth > 30) throw new Error("Too many files or folders in the Usenet job");
    const stat = lstatSync(file);
    if (stat.isDirectory()) for (const child of readdirSync(file)) visit(path.join(file, child), depth + 1);
    else if (stat.isFile()) files.push({ name: path.relative(downloads, file), size: stat.size, wanted: true });
    else throw new Detailed("A Usenet download has something that isn't a normal file or folder", `Check ${file}`);
  }
  visit(local, 0);
  return files;
}
