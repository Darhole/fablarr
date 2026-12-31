import { constants, lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Method } from "./media.ts";

export const incomplete = ".fablarr-incomplete";

/** Leaves out the disk's number, as some disks get a new one at each restart. */
export function identity(file: string) {
  const s = lstatSync(file, { bigint: true });
  if (!s.isFile()) throw new Error("Expected a regular file");
  return [s.ino, s.birthtimeNs, s.mtimeNs, s.size].join("/");
}

export function unchanged(file: string, expected: string) {
  try { return identity(file) === expected; } catch { return false; }
}

export interface Imported {
  from: string;
  source: string;
  name: string;
  destination: string;
}

/** Waits until it's really on the disk, so a power cut can't take the copy after the original is gone. */
async function flush(file: string) {
  const handle = await fs.open(file);
  try { await handle.sync(); } finally { await handle.close(); }
}

/** Reserve the final name exclusively. Even after a restart scans skip unfinished folders. */
export async function transfer(target: string, sources: { from: string; to: string; size: number }[], method: Method,
  commit: (files: Imported[]) => void) {
  const planned = sources.map(f => ({ ...f, source: identity(f.from) }));
  const marker = path.join(target, incomplete);
  const dirs = [target];
  const made: Imported[] = [];
  try {
    mkdirSync(target);
  } catch (e: any) {
    if (e.code === "EEXIST") throw new Error("This book's folder already exists in the library");
    throw e;
  }
  let marked = false;
  try {
    writeFileSync(marker, "", { flag: "wx" });
    marked = true;
    let copy = method === "copy" || method === "move";
    let checked = false;
    for (const { from, to, size, source } of planned) {
      const dest = path.join(target, to);
      const dir = path.dirname(dest);
      if (!dirs.includes(dir)) {
        mkdirSync(dir);
        dirs.push(dir);
      }
      if (!copy) {
        try { await fs.link(from, dest); }
        catch (e: any) {
          if (!["EXDEV", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(e.code)) throw e;
          if (method !== "fallback") throw new Error("Hard links need a shared disk and mount with hard link support");
          copy = true;
        }
      }
      if (copy) {
        if (!checked) {
          const space = await fs.statfs(target, { bigint: true });
          const bytes = planned.slice(made.length).reduce((sum, f) => sum + BigInt(f.size), 0n);
          if (space.bavail * space.bsize < bytes) throw new Error("Not enough free space in the library");
          checked = true;
        }
        await fs.copyFile(from, dest, constants.COPYFILE_EXCL);
      }
      const destination = identity(dest);
      made.push({ from, source, name: to, destination });
      if (method === "move") await flush(dest);
      if (lstatSync(dest).size !== size || (!copy && source !== destination)) throw new Error("The imported file didn't match the download");
    }
    if (made.some(f => !unchanged(f.from, f.source) || !unchanged(path.join(target, f.name), f.destination)))
      throw new Error("Files changed during import");
    unlinkSync(marker);
    marked = false;
    commit(made);
  } catch (e) {
    for (const f of made) {
      const file = path.join(target, f.name);
      if (unchanged(file, f.destination)) unlinkSync(file);
    }
    for (const dir of dirs.slice(1).reverse()) rmdirSync(dir);
    if (marked && readdirSync(target).some(name => name !== incomplete)) throw e;
    if (marked) unlinkSync(marker);
    rmdirSync(target);
    throw e;
  }
  // A failed unlink must never roll back the only remaining copy.
  // Not every network disk can do this for a folder.
  if (method === "move") for (const dir of [...dirs, path.dirname(target)]) await flush(dir).catch(() => {});
  if (method === "move") for (const f of made) {
    if (!unchanged(f.from, f.source) || !unchanged(path.join(target, f.name), f.destination))
      throw new Error("Files changed after import. Check Downloads");
    unlinkSync(f.from);
  }
}
