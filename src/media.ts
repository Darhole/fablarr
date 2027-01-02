import { clientJoin, clientPath, clientRelative, clientRoot, windows } from "./client-path.ts";
import { accessSync, constants, lstatSync } from "node:fs";
import path from "node:path";
import { Detailed, ownerMessage } from "./errors.ts";
import { FORMATS } from "./match.ts";
import { CATEGORY, type Config } from "./config.ts";
import { defaults, patterns } from "./naming.ts";
import type { Kind } from "./types.ts";

export const kinds: Kind[] = ["audiobook", "ebook"];
export type Method = "link" | "fallback" | "copy" | "move";
export type Layout = Record<Kind, Partial<typeof defaults> & {
  upgrade?: boolean; cutoff?: string; bin?: string; days?: number;
  library: string; downloads: string; remote: string; category: string; naming: string;
}> & { deleteBooks?: boolean; saveDetails?: boolean; torrent?: Exclude<Method, "move">; usenet?: Method };
export type Folders = Pick<Config, "mediaDir" | "qbitMediaDir" | "layout">;

export function folders(cfg: Folders, kind: Kind) {
  const name = CATEGORY[kind];
  const custom = cfg.layout?.[kind];
  const downloads = custom?.downloads ?? path.join(cfg.mediaDir, "Downloads", name);
  return {
    upgrade: false, cutoff: FORMATS[kind][0]!, bin: "", days: 30, ...defaults, ...custom,
    library: custom?.library ?? path.join(cfg.mediaDir, name),
    category: custom?.category ?? name, naming: custom?.naming ?? "series",
    downloads, remote: custom?.remote || clientJoin(cfg.qbitMediaDir, path.relative(cfg.mediaDir, downloads)),
  };
}

function full(value: string) {
  if (typeof value !== "string" || !value.startsWith("/") || /[\x00-\x1f\\]/.test(value) ||
      value.split("/").includes("..") || value.length > 2000) throw new Error("Use a full path starting with / and no ..");
  return path.normalize(value).replace(/\/$/, "") || "/";
}

function overlaps(a: string, b: string) {
  a = a.toLowerCase();
  b = b.toLowerCase();
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}

export function layout(cfg: Folders, data: Layout): Layout {
  const { torrent = "link", usenet = "link" } = data;
  const methods = ["link", "fallback", "copy"];
  if (!methods.includes(torrent) || ![...methods, "move"].includes(usenet)) throw new Error("Choose an import method");
  const { deleteBooks = false, saveDetails = false } = data;
  if (typeof deleteBooks !== "boolean") throw new Error("Choose whether book files can be deleted");
  if (typeof saveDetails !== "boolean") throw new Error("Choose whether to save book details");
  const result = { torrent, usenet, deleteBooks, saveDetails } as Layout;
  for (const kind of kinds) {
    const { library, downloads, remote, category, naming } = data[kind];
    if (typeof category !== "string" || !category.trim() || category.length > 100 || /[\x00-\x1f]/.test(category))
      throw new Error("Enter a category for each book type");
    if (!["series", "title", "author-title", "custom"].includes(naming)) throw new Error("Choose a folder naming style");
    const { bin = "", days = 30 } = data[kind];
    if (!Number.isInteger(days) || days < 0 || days > 36500) throw new Error("Check how many days to keep books");
    const { upgrade = false, cutoff = FORMATS[kind][0]! } = data[kind];
    if (typeof upgrade !== "boolean" || !FORMATS[kind].includes(cutoff)) throw new Error("Choose a format for upgrades");
    if (upgrade && !bin) throw new Error("Set up the recycle bin before enabling upgrades");
    const mapping = remote === "" ? "" : clientPath(remote);
    if (!windows(mapping) && mapping.includes("\\")) throw new Error("Use / between folders in a Linux or Mac path");
    result[kind] = { upgrade, cutoff, bin: bin === "" ? "" : full(bin), days, ...patterns(data[kind]), library: full(library), downloads: full(downloads), remote: mapping, category: category.trim(), naming };
  }
  const roots = kinds.flatMap(k => [result[k].library, result[k].downloads, ...(result[k].bin ? [result[k].bin!] : [])]);
  const root = path.resolve(cfg.mediaDir);
  for (const [i, dir] of roots.entries()) {
    if (!dir.startsWith(root + "/")) throw new Error("Choose folders inside " + root);
    if (roots.slice(i + 1).some(other => overlaps(dir, other))) throw new Error("Use separate library and download folders and recycle bins");
  }
  const [a, b] = [result.audiobook, result.ebook];
  if (a.category.toLowerCase() === b.category.toLowerCase()) throw new Error("Use different categories for each book type");
  const next = { ...cfg, layout: result };
  const audio = folders(next, "audiobook").remote.toLowerCase();
  const text = folders(next, "ebook").remote.toLowerCase();
  if (clientRoot(audio) || clientRoot(text) ||
      clientRelative(audio, text) !== null || clientRelative(text, audio) !== null)
    throw new Error("Use separate remote download folders");
  return result;
}

/** Check every component below the mounted media folder, including intermediate symlinks. */
export function realFolder(root: string, dir: string) {
  let current = path.resolve(root);
  if (!dir.startsWith(current + "/")) throw new Error("Choose a folder inside the media folder");
  for (const part of path.relative(current, dir).split(path.sep)) {
    current = path.join(current, part);
    if (!lstatSync(current).isDirectory()) throw new Detailed("Use real folders, without symbolic links", `${current} isn't one`);
  }
  return lstatSync(current);
}

export function folderProblem(cfg: Folders & Partial<Pick<Config, "qbit" | "usenet">>) {
  const problems = [], missing = [];
  const torrents = cfg.qbit?.username || cfg.qbit?.apiKey || cfg.qbit?.password;
  const links = (torrents || !cfg.usenet) && (cfg.layout?.torrent ?? "link") === "link"
    || cfg.usenet && (cfg.layout?.usenet ?? "link") === "link";
  for (const kind of kinds) {
    const { library, downloads } = folders(cfg, kind);
    const found = [];
    for (const [dir, use] of [[downloads, constants.R_OK | constants.X_OK], [library, constants.R_OK | constants.W_OK | constants.X_OK]] as const) try {
      found.push(realFolder(cfg.mediaDir, dir));
      accessSync(dir, use);
    } catch (e: any) {
      if (e.code === "ENOENT") missing.push(dir);
      else problems.push(ownerMessage(e));
    }
    const [source, target] = found;
    if (source && target) {
      if (links && source.dev !== target.dev) problems.push(`${library} and ${downloads} must share a filesystem`);
      if (source.dev === target.dev && source.ino === target.ino) problems.push("Library and downloads must be separate");
    }
  }
  if (missing.length) problems.unshift(`Fablarr can't find ${missing.join(" or ")}. Check the folders in Settings > Media Management, and that compose.yml gives Fablarr the same files`);
  return problems.join(". ") || null;
}
