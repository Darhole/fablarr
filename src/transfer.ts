import { constants, lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Detailed } from "./errors.ts";
import type { Method } from "./media.ts";

export const incomplete = ".fablarr-incomplete";

/** Mounts can assign new device and inode numbers after restart. */
export function identity(file: string) {
  const s = lstatSync(file, { bigint: true });
  if (!s.isFile()) throw new Detailed("Expected a normal file", `Check ${file}`);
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

/** What an import puts in its folder. It's saved before anything is made, so `recoverImports` can clear it up after a restart. */
export interface Plan {
  /** When Fablarr made the folder. Missing until it has. */
  created?: string;
  /** Whether files may be copied, so a cut-off one can be any size up to its full one. */
  copies: boolean;
  /** The files in Downloads the book comes from, with their identities. For a zip, that's the zip. */
  originals: [file: string, stamp: string][];
  /** In the order they're made. Each gets its `made` identity once it's finished. */
  files: { name: string; size: number; source: string; made?: string }[];
}

export const createdAt = (dir: string) => String(lstatSync(dir, { bigint: true }).birthtimeNs);

const amount = (n: bigint) => n >= 1_000_000_000n ? (Number(n) / 1e9).toFixed(1) + " GB" : (Number(n) / 1e6).toFixed(1) + " MB";
export const noSpace = (needed: bigint, free: bigint) =>
  new Error(`Not enough free space in the library. This needs ${amount(needed)}, and ${amount(free)} is free`);

/** Waits until a copy is really on the disk, so a power cut can't take it after the original is gone. */
export async function flush(file: string) {
  const handle = await fs.open(file);
  try { await handle.sync(); } finally { await handle.close(); }
}

/**
 * Reserve the final name exclusively. Even after a restart scans skip unfinished folders.
 * `commit` must also forget the saved plan, in the same database change as the import.
 */
export async function transfer(target: string, sources: { from: string; to: string; size: number }[], method: Method | "staged",
  commit: (files: Imported[]) => string | void, save: (plan?: Plan) => void = () => {}, originals = sources.map(f => f.from)) {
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
  const plan: Plan = {
    copies: method !== "link", originals: originals.map(file => [file, identity(file)]),
    files: planned.map(f => ({ name: f.to, size: f.size, source: f.source })),
  };
  const occupied = () => lstatSync(marker, { throwIfNoEntry: false })
    ? new Detailed("Unfinished copy in the library", `Check ${target} before trying again`) : new Detailed("This book's folder already exists in the library", `Check ${target}`);
  // Look first, so a saved plan is never about a folder that was already there.
  if (lstatSync(target, { throwIfNoEntry: false })) throw occupied();
  save(plan);
  try {
    mkdirSync(target);
  } catch (e: any) {
    save();
    throw e.code === "EEXIST" ? occupied() : e;
  }
  let marked = false;
  try {
    plan.created = createdAt(target);
    save(plan);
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
          if (method !== "fallback" && method !== "staged") throw new Error("Hard links need a shared disk and mount with hard link support. If that isn't possible here, choose Copy or Hard link, or copy if unsupported in Settings > Media Management > Importing");
          copy = true;
        }
      }
      if (copy) {
        if (!checked) {
          const space = await fs.statfs(target, { bigint: true });
          const bytes = planned.slice(made.length).reduce((sum, f) => sum + BigInt(f.size), 0n);
          if (space.bavail * space.bsize < bytes) throw noSpace(bytes, space.bavail * space.bsize);
          checked = true;
        }
        await fs.copyFile(from, dest, constants.COPYFILE_EXCL);
      }
      const destination = identity(dest);
      made.push({ from, source, name: to, destination });
      if (!copy && method !== "staged") nodes.set(dest, nodeId(dest));
      if (copy || method === "staged") await flush(dest);
      if (lstatSync(dest).size !== size || (!copy && method !== "staged" && nodes.get(from) !== nodes.get(dest))) throw new Detailed("The imported file didn't match the download", `Check ${from}, and the library's disk`);
      plan.files[made.length - 1]!.made = destination;
      save(plan);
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
    try { save(); } catch { /* The folder is gone, so the next start forgets the plan. */ }
    throw e;
  }
  // A failed unlink must never roll back the only remaining copy.
  if (method === "move") for (const f of made) {
    if (!same(f.from, f.from, f.source) || !same(path.join(final, f.name), path.join(target, f.name), f.destination))
      throw new Detailed("A file changed after the import, so Fablarr kept it", `Check ${f.from}`);
    unlinkSync(f.from);
  }
}
