import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import { clientJoin, clientKey, clientRelative, differentVolume, pathStyle, possibleAlias, reportedKey, reportedPath } from "./client-path.ts";
import type { Client } from "./clients.ts";
import type { Torrent, TorrentFile } from "./download.ts";
import { isBook, NeedsAttention, source } from "./importer.ts";
import { folders, realFolder, type Folders } from "./media.ts";
import type { Kind } from "./types.ts";
import type { Store } from "./store.ts";
import { identity, unchanged } from "./transfer.ts";
import { entries } from "./zip.ts";

const rar = /\.(rar|r\d\d)$/i;
const zip = /\.zip$/i;
const key = (name: string) => name.normalize().toLowerCase();

/** rTorrent puts the torrent folder in savePath. Other clients include it in every file name. */
async function besideRar(client: Client, t: Torrent, files: TorrentFile[], cfg: Folders, kind: Kind, archive: string, name: string, store: Store) {
  const { downloads, remote } = folders(cfg, kind);
  const root = t.ownDirectory ? "" : name.split("/")[0]! + "/";
  if (t.ownDirectory === false || !files.every(f => f.name.startsWith(root) && !/[\\:]/.test(f.name) &&
      f.name.split("/").every(p => p && p !== "." && p !== "..")))
    throw new NeedsAttention("This rar needs its own torrent folder. Fablarr can't look for books in a shared folder");
  let dir = archive;
  for (const _ of name.slice(root.length).split("/")) dir = path.dirname(dir);
  if (!dir.startsWith(downloads + "/")) throw new NeedsAttention("The rar must have its own folder inside Downloads");
  realFolder(downloads, dir);
  const base = key(clientKey(clientJoin(reportedPath(t.savePath, remote), root)));
  const shared = new NeedsAttention("This rar needs a separate folder. Check the other torrents in the client");
  const aliases = new Set<string>();
  if (!client.all) throw shared;
  for (const other of await client.all()) {
    if (other.hash === t.hash) continue;
    const save = reportedKey(reportedPath(other.savePath, remote))?.normalize().toLowerCase();
    if (!save || pathStyle(save) !== pathStyle(base)) throw shared;
    if (clientRelative(base, save) !== null || possibleAlias(save, base) || possibleAlias(base, save)) throw shared;
    if (!differentVolume(save, base) && clientRelative(save, base) === null) continue;
    const list = await client.files(other.hash);
    if (!list.length) throw shared;
    for (const f of list) {
      const file = key(clientJoin(save, f.name));
      if (clientRelative(base, file) !== null || possibleAlias(base, file)) throw shared;
      // Another drive may map directly to this folder, hiding its name.
      if (differentVolume(save, base)) aliases.add(path.win32.basename(file));
    }
  }
  const listed = new Set(files.map(f => key(f.name)));
  const found = files.filter(f => f.wanted && !rar.test(f.name));
  let count = 0;
  function visit(file: string, relative: string, depth: number) {
    if (++count > 5000 || depth > 30) throw new NeedsAttention("Too many files in the rar folder");
    const stat = lstatSync(file);
    if (aliases.has(key(path.basename(file)))) throw shared;
    if (stat.isDirectory()) {
      for (const child of readdirSync(file)) visit(path.join(file, child), relative ? relative + "/" + child : child, depth + 1);
    } else if (!stat.isFile() || relative.includes("\\")) throw new NeedsAttention("Use real files and folders beside the rar");
    else if (!listed.has(key(relative))) {
      // Linking the first book in a set changes ctime without changing its contents.
      const recent = Date.now() - 60000;
      const linked = stat.ctimeMs > recent && stat.nlink > 1 && store.importedFile(file, identity(file));
      if (stat.mtimeMs > recent || /\.(tmp|part|partial)$/i.test(relative) ||
          (stat.ctimeMs > recent && !(linked && unchanged(path.join(linked.path, linked.name), linked.destination))))
        throw new NeedsAttention("Wait a minute after extraction finishes, then choose Match files");
      if (relative.split("/").some(part => part.startsWith(".") || part === "__MACOSX")) return;
      found.push({ name: relative, size: stat.size, wanted: true });
    }
  }
  visit(dir, root.slice(0, -1), 0);
  return found;
}

export async function downloadFiles(cfg: Folders, kind: Kind, client: Client, t: Torrent, files: TorrentFile[], store: Store) {
  const wanted = files.filter(f => f.wanted);
  const archives = wanted.filter(f => zip.test(f.name) || rar.test(f.name));
  const archived = archives.length > 0;
  if (!archived || !t.done || wanted.some(f => isBook(kind, f.name))) return { files, archived };
  const news = t.hash.startsWith("u");
  const save = news ? folders(cfg, kind).remote : t.savePath;
  const locate = (f: TorrentFile) => source(kind, save, f.name, cfg, f.size, true);
  const zips = archives.filter(f => zip.test(f.name));
  if (zips.length) {
    const inside: TorrentFile[] = [];
    let total = 0;
    if (zips.length > 50) throw new NeedsAttention("Too many zip files");
    for (const f of zips) {
      for (const entry of await entries(locate(f), f.size)) {
        total += entry.size;
        if (inside.length >= 5000 || total > 20 * 1024 ** 3) throw new NeedsAttention("Zip files expand too much");
        if (entry.name.split("/").some(p => p.startsWith(".") || p === "__MACOSX")) continue;
        inside.push({ name: f.name + "/" + entry.name, size: entry.size, wanted: true, entry });
      }
    }
    return { files: inside, archived };
  }
  const first = archives[0]!;
  if (!news) {
    const found = await besideRar(client, t, files, cfg, kind, locate(first), first.name, store);
    if (found.some(f => isBook(kind, f.name))) return { files: found, archived };
  }
  throw new NeedsAttention("This download is a rar. Extract it in its own folder, then choose Match files");
}
