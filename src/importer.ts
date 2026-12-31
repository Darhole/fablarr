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

/**
 * Where a book file belongs. Disc folders ("CD1", "Low Tide CD1", "Disc 1 - Dawn") and folders named after a format
 * ("EPUB") are looked past. Files with the same key are in the same book's folder.
 */
function place(kind: Kind, n: string): { root: string; key: string; to: string } {
  const dir = path.posix.dirname(n);
  const folder = path.posix.basename(dir);
  const file = path.posix.basename(n);
  const root = path.posix.dirname(dir);
  const disc = kind === "audiobook" ? /^(?:(.*)[^a-z0-9])?(?:disc|disk|cd|part|pt)[ ._-]*(\d+)(?!\d)/i.exec(folder) : null;
  // Silo only knows a disc folder by a plain name, so others are given one.
  if (disc) return { root, key: `${root}|${norm(disc[1] ?? "")}`, to: `${DISC.test(folder) ? folder : `Disc ${Number(disc[2])}`}/${file}` };
  if (FORMATS[kind].includes(folder.toLowerCase())) return { root, key: `${root}|`, to: file };
  return { root: dir, key: `${dir}|`, to: file };
}
const isBook = (kind: Kind, n: string) => FORMATS[kind].includes(ext(n));
const ANY_PART = /\b(part|pt|disc|disk|cd)[ ._-]*\d+(\s*of\s*\d+)?|\b\d+\s*of\s*\d+/gi;
/** A file's name without its format or part number: "Low Tide Part 2 (PDF).pdf" is "low tide". */
const stem = (n: string) => {
  const words = norm(path.posix.basename(n).replace(/\.[^.]+$/, "").replace(ANY_PART, " ")).split(" ");
  return words.filter((w) => !FORMATS.audiobook.includes(w) && !FORMATS.ebook.includes(w)).join(" ");
};
const bestFormat = (kind: Kind, names: string[]) => FORMATS[kind].find((x) => names.some((n) => ext(n) === x));

/** The part numbers in a file's name, so part 1 is never taken for part 2. */
const partOf = (n: string) => (path.posix.basename(n).match(ANY_PART) ?? []).map((p) => p.replace(/\D+/g, " ").trim()).join();

/**
 * Splits the book files of one folder into sets that could each be a book. Files are only grouped when they
 * plainly belong together, and a format is only left out when a better one has every one of its files.
 */
function sets(kind: Kind, names: string[]): string[][] {
  const disc = (n: string) => path.posix.dirname(place(kind, n).to);
  const id = (n: string) => `${disc(n)}|${stem(n)}|${partOf(n)}`;
  const byFormat = FORMATS[kind].map((x) => names.filter((n) => ext(n) === x)).filter((same) => same.length);
  const kept: string[][] = [];
  for (const same of byFormat) {
    const covered = kept.some((better) => same.every((n) => better.some((k) => id(k) === id(n))));
    if (!covered) kept.push(same);
  }
  // "Book 1 - Low Tide" and "Book 2 - High Tide" are different books, however they're numbered inside.
  const bookNo = (n: string) => /\b(?:book|bk|volume|vol)[ ._#-]*(\d+)/i.exec(path.posix.basename(n))?.[1]?.replace(/^0+/, "") ?? "";
  return kept.flatMap((format) => [...Map.groupBy(format, bookNo).values()]).flatMap((same) => {
    // Numbered tracks are chapters of one audiobook. A whole book is usually one M4B, so those need "Part 1" and so on.
    const numbered = same.filter((n) => /\d/.test(path.posix.basename(n).replace(/\.[^.]+$/, ""))).length * 2 >= same.length;
    if (kind === "audiobook" && ext(same[0]!) !== "m4b" && numbered) return [same];
    return [...Map.groupBy(same, stem).values()].flatMap((parts) => (parts.every((n) => partOf(n)) ? [parts] : parts.map((n) => [n])));
  });
}

/** Splits a download into what look like separate books, for a person to pick from. */
export function groupFiles(kind: Kind, files: TorrentFile[]): Group[] {
  const names = files.filter((f) => f.wanted && isBook(kind, f.name)).map((f) => f.name);
  return [...Map.groupBy(names, (n) => place(kind, n).key).values()].flatMap((here) =>
    sets(kind, here).map((set) => ({
      name: path.posix.basename(set.length === 1 || place(kind, set[0]!).root === "." ? set[0]! : place(kind, set[0]!).root),
      format: ext(set[0]!),
      files: set,
      size: files.filter((f) => set.includes(f.name)).reduce((sum, f) => sum + f.size, 0),
    })));
}

/** Keeps the chosen book files, and a folder's covers and notes only if all its book files were chosen. */
export function onlyChosen(kind: Kind, files: TorrentFile[], chosen: string[]): TorrentFile[] {
  if (!chosen.length || !chosen.every((c) => files.some((f) => f.name === c && f.wanted && isBook(kind, c))))
    throw new NeedsAttention("Those files aren't in this download");
  const stems = new Set(chosen.map(stem));
  const shared = new Set(files.filter((f) => isBook(kind, f.name) && !chosen.includes(f.name) && !stems.has(stem(f.name))).map((f) => place(kind, f.name).root));
  const roots = new Set(chosen.map((c) => place(kind, c).root));
  return files.filter((f) => (isBook(kind, f.name) ? chosen.includes(f.name) : roots.has(place(kind, f.name).root) && !shared.has(place(kind, f.name).root)));
}

/** The format and total size of a book folder. */
export function bookFacts(dir: string, kind: Kind): { format: string | null; size: number | null } {
  try {
    const files = bookFiles(dir);
    return { format: bestFormat(kind, files) ?? null, size: files.reduce((sum, f) => sum + statSync(f).size, 0) };
  } catch {
    return { format: null, size: null }; // the disk may be away
  }
}

const visible = (dir: string) => readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith("."));

/** The files of one book folder, including its disc folders but no other folders. */
function bookFiles(dir: string): string[] {
  return visible(dir).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isFile() ? [full] : e.isDirectory() && DISC.test(e.name) ? bookFiles(full) : [];
  });
}

/** Whether a folder is a book itself, rather than a series that holds some. */
export function holdsBook(dir: string, kind: Kind): boolean {
  try {
    return bookFiles(dir).some((f) => isBook(kind, f));
  } catch {
    return false;
  }
}

/** Chooses which files of a torrent make up the book. */
export function planFiles(kind: Kind, files: TorrentFile[], confirmed = false): Plan {
  const names = files.filter((f) => f.wanted).map((f) => f.name);
  for (const n of names)
    if (n.startsWith("/") || n.split("/").includes("..")) throw new NeedsAttention("The torrent has an unsafe file path");
  const books = names.filter((n) => isBook(kind, n));
  const format = bestFormat(kind, books);
  if (!format) throw new NeedsAttention(`No ${kind} files in this download`);

  // Every book file counts here, whatever its format, so a second book is never quietly left out.
  const folders = [...Map.groupBy(books, (n) => place(kind, n).key).values()].map((here) => sets(kind, here));
  const found = folders.flat();
  // A person can say that several files are one book, but only in one format. Otherwise some would be left out.
  if (found.length > 1 && (!confirmed || found.some((set) => ext(set[0]!) !== format)))
    throw new NeedsAttention(`This download could be ${found.length} books. Choose the files for this one`);

  // Several folders confirmed as one book become its discs, in order.
  const inOrder = [...new Set(found.flat().map((n) => path.posix.dirname(n)))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const main = found.flat().map((from) => ({
    from,
    to: folders.length > 1 ? `Disc ${inOrder.indexOf(path.posix.dirname(from)) + 1}/${path.posix.basename(from)}` : place(kind, from).to,
  }));
  const roots = new Set(main.map((l) => place(kind, l.from).root));
  const taken = new Set(main.map((l) => l.to.toLowerCase()));
  // Each folder may have its own cover. The first is enough.
  const extras = names
    .filter((n) => EXTRAS[kind].test(n) && !isBook(kind, n) && roots.has(place(kind, n).root))
    .map((from) => ({ from, to: folders.length > 1 ? path.posix.basename(from) : place(kind, from).to }))
    .filter((l) => !taken.has(l.to.toLowerCase()) && taken.add(l.to.toLowerCase()));
  return { links: [...main, ...extras] };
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
  let parent = path.dirname(target);
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
  if (!`${realpathSync(parent)}${path.sep}`.startsWith(`${realpathSync(library)}${path.sep}`))
    throw new NeedsAttention("The book folder would be outside the library");
  mkdirSync(path.dirname(target), { recursive: true });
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
      return visible(dir);
    } catch {
      return [];
    }
  };
  const found: Found[] = [];
  for (const author of list(root).filter((e) => e.isDirectory())) {
    const authorDir = path.join(root, author.name);
    for (const entry of list(authorDir).filter((e) => e.isDirectory())) {
      const dir = path.join(authorDir, entry.name);
      if (holdsBook(dir, kind)) {
        found.push({ kind, author: author.name, series: null, seriesNo: null, title: entry.name, path: dir });
        continue;
      }
      for (const book of list(dir).filter((e) => e.isDirectory())) {
        const bookDir = path.join(dir, book.name);
        if (!holdsBook(bookDir, kind)) continue;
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
