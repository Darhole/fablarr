import { clientJoin, clientKey, clientPath, clientRelative, pathStyle, reportedKey, differentVolume, possibleAlias } from "./client-path.ts";
import { lstatSync, unlinkSync } from "node:fs";
import path from "node:path";
import type { Client } from "./clients.ts";
import type { Config } from "./config.ts";
import { folders, realFolder } from "./media.ts";
import { reached } from "./seeding.ts";
import type { Store } from "./store.ts";
import { nodeId, unchanged } from "./transfer.ts";
import { usenet } from "./usenet.ts";

const key = (file: string) => clientPath(file).normalize().toLowerCase();

/** Include jobs outside our categories. Unknown paths and incomplete inventories fail closed. */
export async function separate(client: Client, paths: Iterable<string>, skip?: string) {
  const files = new Set(Array.from(paths, key));
  if (!client.all) return false;
  for (const other of await client.all()) {
    if (other.hash === skip) continue;
    const root = reportedKey(other.savePath)?.normalize().toLowerCase();
    if (!root || [...files].some(f => pathStyle(f) !== pathStyle(root))) return false;
    const aliases = new Set([...files].filter(f => differentVolume(root, f)).map(f => path.win32.basename(f)));
    if (!aliases.size && ![...files].some(f => clientRelative(root, f) !== null)) continue;
    const list = await client.files(other.hash).catch(() => []);
    if (!list.length) return false;
    for (const file of list) {
      const name = key(clientJoin(root, file.name));
      if (files.has(name) || aliases.has(path.win32.basename(name))) return false;
    }
  }
  return true;
}

export async function cleanup(cfg: Config, store: Store, client: Client) {
  const current = store.rules();
  if (cfg.locked || (!current.usenet && (!current.torrents || current.mode === "forever"))) return;
  const hasTorrents = cfg.qbit.username || cfg.qbit.apiKey || cfg.qbit.password;
  let torrents;
  for (const d of store.pendingRemoval()) {
    const news = d.hash.startsWith("u");
    if (news ? !current.usenet || !cfg.usenet : !current.torrents || current.mode === "forever" || !client.remove) continue;
    const sent = store.sent(d.hash);
    const receipt = sent?.receipt;
    if (!sent || !receipt || receipt.itemId !== d.itemId || !d.itemId) continue;
    const { library, remote, downloads } = folders(cfg, d.kind);
    const item = store.item(d.itemId);
    if (!item.path?.startsWith(library + "/") || item.status !== "have") continue;
    const files = new Set<string>();
    const originals = [];
    for (const f of receipt.files) {
      if (!f.from.startsWith(downloads + "/")) break;
      files.add(key(clientJoin(remote, path.relative(downloads, f.from))));
      if (lstatSync(f.from, { throwIfNoEntry: false })) originals.push(f);
    }
    if (files.size !== receipt.files.length) continue;
    const moved = news && !originals.length && cfg.layout?.usenet === "move";
    if (!moved && originals.length !== files.size) continue;

    let remove: () => Promise<void>;
    let skip: string | undefined;
    if (news) {
      const api = usenet(cfg);
      let complete = false;
      const job = (await api.jobs((_, ok) => complete = ok)).get(d.hash);
      if (!complete || !job?.done || job.shared || clientKey(job.savePath) !== clientKey(receipt.path) || !job.jobId) continue;
      if (job.uncertain || [...files].some(f => job.mayAlias?.(f))) continue;
      remove = () => api.remove(job.jobId!);
    } else {
      if (!sent.tag || sent.client !== cfg.client || sent.url !== cfg.qbit.url || !client.all) continue;
      torrents ??= new Map((await client.all()).map(t => [t.hashV1, t]));
      const t = torrents.get(d.hash);
      if (!t || !t.tags?.includes(sent.tag) || clientKey(t.savePath) !== clientKey(receipt.path) || !reached(t, sent.rules)) continue;
      const list = await client.files(t.hash);
      if (list.length !== files.size || !list.every(f => f.wanted && files.has(key(clientJoin(t.savePath, f.name))))) continue;
      skip = t.hash;
      remove = () => client.remove!(t.hash);
      if (!await clearOfNews()) continue;
    }
    if (hasTorrents && !await separate(client, files, skip)) continue;
    // A client may accept a removal before it finishes, or another job may have arrived.
    async function clearOfNews() {
      if (!cfg.usenet) return true;
      let safe = false;
      await usenet(cfg).jobs((paths, complete) => safe = complete && !paths.some(p =>
        [...files].some(f => pathStyle(f) !== pathStyle(p) || possibleAlias(key(p), f) || clientRelative(key(p), f) !== null)));
      return safe;
    }
    const nodes = new Map<string, string>();
    function same(file: string, stamp: string) {
      if (!unchanged(file, stamp)) return false;
      const current = nodeId(file);
      if (!nodes.has(file)) nodes.set(file, current);
      return nodes.get(file) === current;
    }
    function verified() {
      if (cfg.locked || store.itemIfThere(item.id)?.path !== item.path) return false;
      realFolder(cfg.mediaDir, item.path!);
      return receipt!.files.every(f => {
        const saved = store.importedFile(f.from, f.source);
        if (!saved || saved.path !== item.path || saved.destination !== f.destination) return false;
        const dest = path.join(saved.path, saved.name);
        realFolder(cfg.mediaDir, path.dirname(dest));
        realFolder(cfg.mediaDir, path.dirname(f.from));
        return same(dest, f.destination) && (moved || same(f.from, f.source));
      });
    }
    if (!verified()) continue;
    await remove(); // Always keep data in the client call. Never ask it to delete a directory.
    store.saveSent(d.hash);
    if ((news ? current.usenetFiles : current.torrentFiles) && originals.length &&
        (!hasTorrents || await separate(client, files)) && await clearOfNews() && verified())
      for (const f of originals) unlinkSync(f.from);
    store.log("Removed the finished download for " + item.title, item.id);
    return; // One removal per check. Start the next one with a fresh inventory.
  }
}
