// Puts finished books in the library with hard links.
// Safety rules: never writes to, moves or deletes a download; never reuses or
// overwrites an existing book folder; stops when it isn't sure.
import { linkSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { LIBRARY } from "./config.ts";
import { FORMATS, norm } from "./match.ts";
import type { TorrentFile } from "./qbit.ts";
import type { Item, Kind } from "./types.ts";

/** Something a person has to decide. */
export class NeedsAttention extends Error {}

const EXTRAS: Record<Kind, RegExp> = {
  audiobook: /\.(jpe?g|png|cue|nfo|opf|pdf)$/i,
  ebook: /\.(jpe?g|png|opf)$/i,
};
const DISC = /^(disc|disk|cd|part|pt)[ ._-]*\d+$/i;
const PART = /\b(part|pt|disc|disk|cd)[ ._-]*\d+|\d+ ?of ?\d+/i;
const ext = (f: string) => path.posix.extname(f).slice(1).toLowerCase();

export function safeName(name: string): string {
  const clean = name
    .replace(/\s*[:/\\]\s*/g, " - ")
    .replace(/[\u0000-\u001f\u007f<>"|?*]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  if (!clean) throw new NeedsAttention("The book has no usable name for its folder");
  return clean.slice(0, 150).trim();
}

/** Uses the folder that's already there when only the spelling differs, such as "J. K." and "J.K.", or a leading "The". */
function existingSpelling(parent: string, name: string): string {
  const plain = (s: string) => norm(s).replace(/^(the|a|an) /, "");
  try {
    const folders = readdirSync(parent, { withFileTypes: true }).filter((e) => e.isDirectory());
    const same = folders.find((e) => norm(e.name) === norm(name)) ?? folders.find((e) => plain(e.name) === plain(name));
    return same?.name ?? name;
  } catch {
    return name;
  }
}

export function targetDir(mediaDir: string, item: Pick<Item, "kind" | "title" | "authors" | "series" | "seriesNo">): string {
  let dir = path.join(mediaDir, LIBRARY[item.kind]);
  const parts = [item.authors[0] ?? "Unknown Author"];
  if (item.series) parts.push(item.series);
  const no = item.series && item.seriesNo ? item.seriesNo.replace(/^\d+/, (n) => n.padStart(2, "0")) : null;
  parts.push(no ? `${no} - ${item.title}` : item.title);
  for (const part of parts) dir = path.join(dir, existingSpelling(dir, safeName(part)));
  return dir;
}

export interface Plan {
  /** Path inside the torrent, and path inside the new book folder. */
  links: { from: string; to: string }[];
}

export interface Group {
  name: string;
  format: string;
  files: string[];
  size: number;
}

const bookDir = (kind: Kind, n: string) => {
  const dir = path.posix.dirname(n);
  return kind === "audiobook" && DISC.test(path.posix.basename(dir)) ? path.posix.dirname(dir) : dir;
};

/** Splits a download into what look like separate books, for a person to pick from. */
export function groupFiles(kind: Kind, files: TorrentFile[]): Group[] {
  const wanted = files.filter((f) => f.wanted && FORMATS[kind].includes(ext(f.name)));
  const groups: Group[] = [];
  for (const dir of new Set(wanted.map((f) => bookDir(kind, f.name)))) {
    const here = wanted.filter((f) => bookDir(kind, f.name) === dir);
    const format = FORMATS[kind].find((x) => here.some((f) => ext(f.name) === x))!;
    const main = here.filter((f) => ext(f.name) === format);
    const separate = (kind === "ebook" || format === "m4b") && main.length > 1 && !main.every((f) => PART.test(f.name));
    for (const set of separate ? main.map((f) => [f]) : [main])
      groups.push({
        name: separate ? path.posix.basename(set[0]!.name) : path.posix.basename(dir === "." ? set[0]!.name : dir),
        format,
        files: set.map((f) => f.name),
        size: set.reduce((sum, f) => sum + f.size, 0),
      });
  }
  return groups;
}

/** Keeps the chosen book files, and a folder's covers and notes only if all its book files were chosen. */
export function onlyChosen(kind: Kind, files: TorrentFile[], chosen: string[]): TorrentFile[] {
  const isBook = (f: TorrentFile) => FORMATS[kind].includes(ext(f.name));
  if (!chosen.length || !chosen.every((c) => files.some((f) => f.name === c && f.wanted && isBook(f))))
    throw new NeedsAttention("Those files aren't in this download");
  const format = ext(chosen[0]!);
  const shared = new Set(files.filter((f) => ext(f.name) === format && !chosen.includes(f.name)).map((f) => bookDir(kind, f.name)));
  const dirs = new Set(chosen.map((c) => bookDir(kind, c)));
  return files.filter((f) => (isBook(f) ? chosen.includes(f.name) : dirs.has(bookDir(kind, f.name)) && !shared.has(bookDir(kind, f.name))));
}

/** The format and total size of a book folder. */
export function bookFacts(dir: string, kind: Kind): { format: string | null; size: number } {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith("."));
  const format = FORMATS[kind].find((x) => files.some((f) => ext(f.name) === x)) ?? null;
  return { format, size: files.reduce((sum, f) => sum + statSync(path.join(f.parentPath, f.name)).size, 0) };
}

/** Chooses which files of a torrent make up the book. */
export function planFiles(kind: Kind, files: TorrentFile[], confirmed = false): Plan {
  const names = files.filter((f) => f.wanted).map((f) => f.name);
  for (const n of names)
    if (n.startsWith("/") || n.split("/").includes("..")) throw new NeedsAttention("The torrent has an unsafe file path");
  const format = FORMATS[kind].find((f) => names.some((n) => ext(n) === f));
  if (!format) throw new NeedsAttention(`No ${kind} files in this download`);
  const main = names.filter((n) => ext(n) === format);

  const dirs = [...new Set(main.map((n) => bookDir(kind, n)))];
  if (dirs.length > 1) throw new NeedsAttention("This download holds several books");
  const single = kind === "ebook" || format === "m4b";
  if (single && main.length > 1 && !main.every((n) => PART.test(n)) && !confirmed)
    throw new NeedsAttention(`This download has ${main.length} ${format.toUpperCase()} files, so it may be several books`);

  const root = dirs[0]!;
  const extras = names.filter((n) => EXTRAS[kind].test(n) && ext(n) !== format && bookDir(kind, n) === root);
  return { links: [...main, ...extras].map((from) => ({ from, to: path.posix.relative(root, from) })) };
}

/** Turns a path as qBittorrent sees it into the same file as this app sees it. */
export function localPath(qbitPath: string, cfg: { mediaDir: string; qbitMediaDir: string }): string {
  const rel = path.posix.relative(cfg.qbitMediaDir, qbitPath);
  if (rel.startsWith("..") || path.posix.isAbsolute(rel)) throw new NeedsAttention("The download isn't in the media folder");
  return path.join(cfg.mediaDir, rel);
}

function source(savePath: string, name: string, cfg: { mediaDir: string; qbitMediaDir: string }): string {
  const file = localPath(path.posix.join(savePath, name), cfg);
  const downloads = realpathSync(path.join(cfg.mediaDir, "Downloads"));
  if (!lstatSync(file).isFile() || !realpathSync(file).startsWith(downloads + path.sep))
    throw new NeedsAttention("A file isn't a normal file inside Downloads");
  return file;
}

/** True when every book file already has a second link, so it was imported before. */
export function alreadyLinked(
  kind: Kind,
  savePath: string,
  files: TorrentFile[],
  cfg: { mediaDir: string; qbitMediaDir: string },
): boolean {
  const main = files.filter((f) => f.wanted && FORMATS[kind].includes(ext(f.name)));
  try {
    return main.length > 0 && main.every((f) => statSync(source(savePath, f.name, cfg)).nlink > 1);
  } catch {
    return false;
  }
}

/** Links the files into a new folder. Undoes only its own links if anything fails. */
export function linkBook(
  item: Pick<Item, "kind" | "title" | "authors" | "series" | "seriesNo">,
  savePath: string,
  files: TorrentFile[],
  cfg: { mediaDir: string; qbitMediaDir: string },
  confirmed = false,
): string {
  const plan = planFiles(item.kind, files, confirmed);
  const sources = plan.links.map((l) => ({ from: source(savePath, l.from, cfg), to: l.to }));
  const library = path.join(cfg.mediaDir, LIBRARY[item.kind]);
  if (!statSync(library, { throwIfNoEntry: false })?.isDirectory())
    throw new NeedsAttention(`The ${LIBRARY[item.kind]} library folder doesn't exist`);

  const target = targetDir(cfg.mediaDir, item);
  mkdirSync(path.dirname(target), { recursive: true });
  if (!realpathSync(path.dirname(target)).startsWith(realpathSync(library)))
    throw new NeedsAttention("The book folder would be outside the library");
  try {
    mkdirSync(target);
  } catch (e: any) {
    if (e.code === "EEXIST") throw new NeedsAttention("This book's folder already exists in the library");
    throw e;
  }

  const madeFiles: string[] = [];
  const madeDirs = [target];
  try {
    for (const { from, to } of sources) {
      const dest = path.join(target, to);
      const dir = path.dirname(dest);
      if (!madeDirs.includes(dir)) {
        mkdirSync(dir);
        madeDirs.push(dir);
      }
      linkSync(from, dest); // fails rather than overwrite
      madeFiles.push(dest);
      if (statSync(from).ino !== statSync(dest).ino) throw new Error("The link doesn't point to the download");
    }
  } catch (e) {
    for (const f of madeFiles) unlinkSync(f);
    for (const d of madeDirs.reverse()) rmdirSync(d);
    throw e;
  }
  return target;
}

export interface Found {
  kind: Kind;
  author: string;
  series: string | null;
  seriesNo: string | null;
  title: string;
  path: string;
}

/** Reads the books already in the library from its folders. */
export function scanLibrary(mediaDir: string, kind: Kind): Found[] {
  const root = path.join(mediaDir, LIBRARY[kind]);
  const list = (dir: string) => {
    try {
      return readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith("."));
    } catch {
      return [];
    }
  };
  const hasBook = (dir: string): boolean =>
    list(dir).some((e) => (e.isFile() ? FORMATS[kind].includes(ext(e.name)) : DISC.test(e.name) && hasBook(path.join(dir, e.name))));
  const found: Found[] = [];
  for (const author of list(root).filter((e) => e.isDirectory())) {
    const authorDir = path.join(root, author.name);
    for (const entry of list(authorDir).filter((e) => e.isDirectory())) {
      const dir = path.join(authorDir, entry.name);
      if (hasBook(dir)) {
        found.push({ kind, author: author.name, series: null, seriesNo: null, title: entry.name, path: dir });
        continue;
      }
      for (const book of list(dir).filter((e) => e.isDirectory())) {
        const bookDir = path.join(dir, book.name);
        if (!hasBook(bookDir)) continue;
        const m = /^(\d+(?:\.\d+)?) - (.+)$/.exec(book.name);
        found.push({
          kind,
          author: author.name,
          series: entry.name,
          seriesNo: m ? m[1]!.replace(/^0+(?=\d)/, "") : null,
          title: m ? m[2]! : book.name,
          path: bookDir,
        });
      }
    }
  }
  return found;
}
