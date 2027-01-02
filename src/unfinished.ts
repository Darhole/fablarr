import { closeSync, existsSync, lstatSync, openSync, readdirSync, readSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerMessage } from "./errors.ts";
import { folderId } from "./importer.ts";
import { folders, kinds, realFolder, type Folders } from "./media.ts";
import { createdAt, identity, incomplete, unchanged, type Plan } from "./transfer.ts";
import type { Store } from "./store.ts";

export interface Unfinished extends Plan {
  target: string;
  library: string;
  downloads: string;
  itemId?: number;
}

/** Whether a file holds nothing but the start of another, so removing it loses nothing. */
function startsLike(file: string, original: string) {
  const [a, b] = [Buffer.alloc(1 << 20), Buffer.alloc(1 << 20)];
  const part = openSync(file, "r");
  try {
    const whole = openSync(original, "r");
    try {
      for (let at = 0;;) {
        const length = readSync(part, a, 0, a.length, at);
        if (!length) return true;
        for (let got = 0; got < length;) {
          const more = readSync(whole, b, got, length - got, at + got);
          if (!more) return false;
          got += more;
        }
        if (a.compare(b, 0, length, 0, length)) return false;
        at += length;
      }
    } finally { closeSync(whole); }
  } finally { closeSync(part); }
}

/** Removes one unfinished folder, or throws before touching it if anything isn't as the plan says. */
function clear(cfg: Folders, plan: Unfinished) {
  const { target, created, files, originals } = plan;
  realFolder(cfg.mediaDir, target);
  // Cut off before its time was saved, so nothing had been put in it.
  if (created ? createdAt(target) !== created : readdirSync(target).length) throw new Error("Fablarr can't be sure it's the folder it made");
  const downloads = realpathSync(plan.downloads) + path.sep;
  if (!originals.every(([file, stamp]) => unchanged(file, stamp) && realpathSync(file).startsWith(downloads)))
    throw new Error("The download is missing or changed, so this may be the only copy");

  // Files are made in order. Only the first without a saved identity can have been cut off, and none after it was started.
  const next = files.findIndex(f => !f.made);
  const marker = path.join(target, incomplete);
  const dirs = [target];
  const found: [file: string, stamp: string][] = [];
  for (const dir of dirs) for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    const name = path.relative(target, file);
    if (entry.isDirectory() && files.some(f => path.dirname(f.name) === name)) {
      dirs.push(file);
      continue;
    }
    const i = files.findIndex(f => f.name === name);
    const f = files[i];
    if (!entry.isFile() || (!f && file !== marker)) throw new Error(`Fablarr didn't put ${name} there`);
    const size = lstatSync(file).size;
    const stamp = identity(file);
    // A cut-off copy has no final size or time to compare, so it has to be the start of its original. Someone may have put
    // another book there since. What came out of a zip has no original to compare with.
    const original = originals[i]?.[1] === f?.source ? originals[i]?.[0] : undefined;
    const ours = !f ? size === 0 : f.made ? stamp === f.made : i === next && (stamp === f.source ||
      (plan.copies && size <= f.size && (!size || (!!original && startsLike(file, original)))));
    if (!ours) throw new Error(`${name} has changed`);
    if (f) found.push([file, stamp]);
  }

  // Hide it from scans first, in case this is cut off too.
  if (!lstatSync(marker, { throwIfNoEntry: false })) writeFileSync(marker, "", { flag: "wx" });
  for (const [file, stamp] of found) {
    if (!unchanged(file, stamp)) throw new Error(`${path.relative(target, file)} has changed`);
    unlinkSync(file);
  }
  for (const dir of dirs.slice(1).reverse()) rmdirSync(dir);
  unlinkSync(marker);
  rmdirSync(target);
}

/**
 * Clears up imports that a restart cut off, so they can start again. Run it after `recoverMoves`, which may have to put an
 * upgrade's folder back first, before a scan, and never during an import.
 */
export function recoverImports(cfg: Folders, store: Store) {
  for (const plan of store.unfinished()) {
    const { target, library, downloads, itemId } = plan;
    try {
      // The paths may have changed or a disk may be away. Keep the plan for next time.
      if (!kinds.some(k => folders(cfg, k).library === library && folders(cfg, k).downloads === downloads)) continue;
      realFolder(cfg.mediaDir, library);
      realFolder(cfg.mediaDir, downloads);
      if (!readdirSync(library).length || !readdirSync(downloads).length) continue; // a mount point without its disk
    } catch { continue; }
    if (!existsSync(path.dirname(target))) continue;
    // A scan may have added the book while its plan was waiting, but never one with a marker. An item can also keep the path
    // of a book that was deleted before this import.
    const owned = !lstatSync(path.join(target, incomplete), { throwIfNoEntry: false }) && store.items().some(i => i.path && (folderId(i.path) === folderId(target) || i.path.startsWith(target + "/")));
    if (!owned && lstatSync(target, { throwIfNoEntry: false })) {
      try {
        clear(cfg, plan);
        store.log(`Removed an unfinished copy after a restart: ${target}. If the book isn't imported again soon, choose Match files in Review`, itemId);
      } catch (e: any) {
        store.log(`Left an unfinished copy alone. Check ${target} by hand. ${ownerMessage(e)}`, itemId);
        if (e.code) continue; // perhaps the disk, so try again next time
      }
    }
    store.saveUnfinished(target);
  }
}
