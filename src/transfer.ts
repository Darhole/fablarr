import { constants, lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Method } from "./media.ts";

export const incomplete = ".fablarr-incomplete";

/** Mounts can assign new device and inode numbers after restart. */
export function identity(file: string) {
  const s = lstatSync(file, { bigint: true });
  if (!s.isFile()) throw new Error("Expected a regular file");
  return [s.birthtimeNs, s.mtimeNs, s.size].join("/");
}

export function nodeId(file: string) {
  const s = lstatSync(file, { bigint: true });
  return s.dev + "/" + s.ino;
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

/** Waits until a copy is really on the disk, so a power cut can't take it after the original is gone. */
async function flush(file: string) {
  const handle = await fs.open(file);
  try { await handle.sync(); } finally { await handle.close(); }
}

/** Reserve the final name exclusively. Even after a restart scans skip unfinished folders. */
export async function transfer(target: string, sources: { from: string; to: string; size: number }[], method: Method | "staged",
  commit: (files: Imported[]) => string | void) {
  let final = target;
  const nodes = new Map<string, string>();
  // A copy has no node here, as Docker Desktop can give a new file another number moments later.
  const same = (file: string, original: string, stamp: string) =>
    unchanged(file, stamp) && (!nodes.has(original) || nodeId(file) === nodes.get(original));
  // Zip staging files and their links are also new. Check their timestamps and size instead.
  if (method !== "staged") for (const f of sources) nodes.set(f.from, nodeId(f.from));
  const planned = sources.map(f => ({ ...f, source: identity(f.from) }));
  const marker = path.join(target, incomplete);
  const dirs = [target];
  const made: Imported[] = [];
  try {
    mkdirSync(target);
  } catch (e: any) {
    if (e.code === "EEXIST" && lstatSync(marker, { throwIfNoEntry: false }))
      throw new Error("Unfinished copy in the library. Check the files before trying again");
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
          if (!["EXDEV", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM"].includes(e.code)) throw e;
          if (method !== "fallback" && method !== "staged") throw new Error("Hard links need a shared disk and mount with hard link support");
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
      if (!copy && method !== "staged") nodes.set(dest, nodeId(dest));
      if (copy || method === "staged") await flush(dest);
      if (lstatSync(dest).size !== size || (!copy && method !== "staged" && nodes.get(from) !== nodes.get(dest))) throw new Error("The imported file didn't match the download");
    }
    if (copy || method === "staged") for (const dir of [...dirs].reverse().concat(path.dirname(target))) await flush(dir).catch(() => {});
    if (made.some(f => !same(f.from, f.from, f.source) || !same(path.join(target, f.name), path.join(target, f.name), f.destination)))
      throw new Error("Files changed during import");
    unlinkSync(marker);
    marked = false;
    final = commit(made) ?? target;
  } catch (e) {
    for (const f of made) {
      const file = path.join(target, f.name);
      if (same(file, file, f.destination)) unlinkSync(file);
    }
    for (const dir of dirs.slice(1).reverse()) rmdirSync(dir);
    if (marked && readdirSync(target).some(name => name !== incomplete)) throw e;
    if (marked) unlinkSync(marker);
    rmdirSync(target);
    throw e;
  }
  // A failed unlink must never roll back the only remaining copy.
  if (method === "move") for (const f of made) {
    if (!same(f.from, f.from, f.source) || !same(path.join(final, f.name), path.join(target, f.name), f.destination))
      throw new Error("Files changed after import. Check Downloads");
    unlinkSync(f.from);
  }
}
