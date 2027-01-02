import { staged } from "./zip.ts";
import { clientJoin, clientRelative, reportedPath } from "./client-path.ts";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { identity, incomplete, transfer, unchanged, type Imported } from "./transfer.ts";
import { fileNames, render, safeName, type Named } from "./naming.ts";
import type { Store } from "./store.ts";
import path from "node:path";
import { folders, realFolder, type Folders } from "./media.ts";
import { FORMATS, formatOrder, norm, withoutZeros } from "./match.ts";
import type { TorrentFile } from "./download.ts";
import { Detailed } from "./errors.ts";
import type { Item, Kind } from "./types.ts";

/** Something a person has to decide. */
export class NeedsAttention extends Error {}
export { safeName };

const EXTRAS: Record<Kind, RegExp> = {
  audiobook: /\.(jpe?g|png|cue|nfo|opf|pdf)$/i,
  ebook: /\.(jpe?g|png|opf)$/i,
};
const DISC = /^(disc|disk|cd|part|pt)[ ._-]*\d+$/i;

const ext = (n: string) => path.posix.extname(n).slice(1).toLowerCase();
const withoutExt = (n: string) => path.posix.basename(n).replace(/\.[^.]+$/, "");
export const isBook = (kind: Kind, n: string) => FORMATS[kind].includes(ext(n));
const groupBy = <T>(list: T[], key: (x: T) => string): T[][] => [...Map.groupBy(list, key).values()];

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

export function targetDir(cfg: Folders, item: Named): string {
  const { library, naming } = folders(cfg, item.kind);
  if (naming === "custom") return render(folders(cfg, item.kind).pattern, item)
    .reduce((dir, part) => path.join(dir, existingSpelling(dir, part)), library);
  let dir = library;
  const author = existingSpelling(dir, safeName(item.authors[0] ?? "Unknown Author"));
  dir = path.join(dir, author);
  const parts = [];
  if (naming === "series" && item.series) parts.push(item.series);
  const no = item.series && item.seriesNo ? item.seriesNo.replace(/^\d+/, (n) => n.padStart(2, "0")) : null;
  parts.push(naming === "author-title" ? `${author} - ${item.title}` : naming === "series" && no ? `${no} - ${item.title}` : item.title);
  for (const part of parts) dir = path.join(dir, existingSpelling(dir, safeName(part)));
  return dir;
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

const ANY_PART = /\b(part|pt|disc|disk|cd)[ ._-]*\d+(\s*of\s*\d+)?|\b\d+\s*of\s*\d+/gi;
/** A file's name without its format or part number: "Low Tide Part 2 (PDF).pdf" is "low tide". */
const stem = (n: string) => {
  const words = norm(withoutExt(n).replace(ANY_PART, " ")).split(" ");
  return words.filter((w) => !FORMATS.audiobook.includes(w) && !FORMATS.ebook.includes(w)).join(" ");
};
/** The part numbers in a file's name, so part 1 is never taken for part 2. */
const partOf = (n: string) => (withoutExt(n).match(ANY_PART) ?? []).map((p) => p.replace(/\D+/g, " ").trim()).join();
const bookNo = (n: string) => /\b(?:book|bk|volume|vol)[ ._#-]*(\d+)/i.exec(withoutExt(n))?.[1]?.replace(/^0+/, "") ?? "";

/** Splits the book files of one folder into sets that plainly belong together, so each could be a book. */
function sets(kind: Kind, names: string[], order: string[]): string[][] {
  // A format is only left out when a better one has every one of its files.
  const id = (n: string) => `${path.posix.dirname(place(kind, n).to)}|${stem(n)}|${partOf(n)}`;
  const kept: string[][] = [];
  const known: Set<string>[] = [];
  for (const format of order) {
    const same = names.filter((n) => ext(n) === format);
    const ids = new Set(same.map(id));
    if (!same.length || known.some((better) => ids.isSubsetOf(better))) continue;
    kept.push(same);
    known.push(ids);
  }
  // "Book 1 - Low Tide" and "Book 2 - High Tide" are different books, however they're numbered inside.
  return kept.flatMap((same) => groupBy(same, bookNo)).flatMap((same) => {
    // Numbered tracks are chapters of one audiobook. A whole book is usually one M4B, so those need "Part 1" and so on.
    const numbered = same.filter((n) => /\d/.test(withoutExt(n))).length * 2 >= same.length;
    if (kind === "audiobook" && ext(same[0]!) !== "m4b" && numbered) return [same];
    return groupBy(same, stem).flatMap((parts) => (parts.every(partOf) ? [parts] : parts.map((n) => [n])));
  });
}
/** The sets in each folder of a download. */
const setsByFolder = (kind: Kind, names: string[], order: string[]) => groupBy(names, (n) => place(kind, n).key).map((here) => sets(kind, here, order));

export interface Group {
  name: string;
  format: string;
  files: string[];
  size: number;
}

/** Splits a download into what look like separate books, for a person to pick from. */
export function groupFiles(kind: Kind, files: TorrentFile[], order = FORMATS[kind]): Group[] {
  const names = files.filter((f) => f.wanted && isBook(kind, f.name)).map((f) => f.name);
  const sizes = new Map(files.map((f) => [f.name, f.size]));
  return setsByFolder(kind, names, order).flat().map((set) => {
    const first = set[0]!;
    const { root } = place(kind, first);
    return {
      name: path.posix.basename(set.length === 1 || root === "." ? first : root),
      format: ext(first),
      files: set,
      size: set.reduce((sum, n) => sum + sizes.get(n)!, 0),
    };
  });
}

/** Keeps the chosen book files, and a folder's covers and notes only if all its book files were chosen. */
export function onlyChosen(kind: Kind, files: TorrentFile[], chosen: string[]): TorrentFile[] {
  if (!chosen.length || !chosen.every((c) => files.some((f) => f.name === c && f.wanted && isBook(kind, c))))
    throw new NeedsAttention("Those files aren't in this download");
  const root = (n: string) => place(kind, n).root;
  const stems = new Set(chosen.map(stem)); // the same book in another format doesn't count as left out
  const leftOut = files.filter((f) => isBook(kind, f.name) && !chosen.includes(f.name) && !stems.has(stem(f.name)));
  const roots = new Set(chosen.map(root)).difference(new Set(leftOut.map((f) => root(f.name))));
  return files.filter((f) => (isBook(kind, f.name) ? chosen.includes(f.name) : roots.has(root(f.name))));
}

/**
 * The format of a book folder and the size of its book files, so a cover or metadata file added later doesn't change it.
 * `all` counts every file, as versions up to 1.2.1 did.
 */
export function bookFacts(dir: string, kind: Kind): { format: string | null; size: number | null; all: number | null } {
  try {
    const files = bookFiles(dir);
    const format = FORMATS[kind].find((x) => files.some((f) => ext(f) === x)) ?? null;
    const total = (list: string[]) => list.reduce((sum, f) => sum + statSync(f).size, 0);
    return { format, size: total(files.filter((f) => isBook(kind, f))), all: total(files) };
  } catch {
    return { format: null, size: null, all: null }; // the disk may be away
  }
}

const visible = (dir: string) => readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith("."));

/** The files of one book folder, including its disc folders but no other folders. */
export function bookFiles(dir: string): string[] {
  if (lstatSync(path.join(dir, incomplete), { throwIfNoEntry: false })) return [];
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

/** Whether the book files of a folder look like one book. */
export function looksLikeOne(dir: string, kind: Kind): boolean {
  const files = bookFiles(dir).map((f) => ({ name: path.relative(dir, f), size: 0, wanted: true }));
  return groupFiles(kind, files).length === 1;
}

/** Whether there are more books in folders inside this one, other than its discs. */
export function holdsOthers(dir: string, kind: Kind): boolean {
  return visible(dir).some((e) => e.isDirectory() && !DISC.test(e.name) && holdsBook(path.join(dir, e.name), kind));
}

/** Path inside the torrent, and path inside the new book folder. */
interface Link {
  from: string;
  to: string;
}

/** Chooses which files of a torrent make up the book. */
export function planFiles(kind: Kind, files: TorrentFile[], confirmed = false, order = FORMATS[kind]): Link[] {
  const names = files.filter((f) => f.wanted).map((f) => f.name);
  for (const n of names)
    if (n.startsWith("/") || n.split("/").includes("..")) throw new NeedsAttention("The torrent has an unsafe file path");
  const books = names.filter((n) => isBook(kind, n));
  if (!books.length) throw new NeedsAttention(`No ${kind} files in this download`);

  // Every book file counts here, whatever its format, so a second book is never quietly left out.
  const folders = setsByFolder(kind, books, order);
  const found = folders.flat();
  // A person can say that several files are one book, but only in one format. Otherwise some would be left out.
  const oneFormat = new Set(found.map((set) => ext(set[0]!))).size === 1;
  if (found.length > 1 && !(confirmed && oneFormat))
    throw new NeedsAttention(`This download could be ${found.length} books. Choose the files for this one`);

  const main = found.flat();
  const dir = path.posix.dirname;
  // Several folders confirmed as one book become its discs, in order.
  const several = folders.length > 1;
  const discs = [...new Set(main.map(dir))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const links = main.map((from) => ({
    from,
    to: several ? `Disc ${discs.indexOf(dir(from)) + 1}/${path.posix.basename(from)}` : place(kind, from).to,
  }));

  // Each folder may have its own cover. The first is enough.
  const roots = new Set(main.map((n) => place(kind, n).root));
  const taken = new Set(links.map((l) => l.to.toLowerCase()));
  for (const from of names) {
    if (!EXTRAS[kind].test(from) || isBook(kind, from) || !roots.has(place(kind, from).root)) continue;
    const to = several ? path.posix.basename(from) : place(kind, from).to;
    if (!taken.has(to.toLowerCase())) links.push({ from, to });
    taken.add(to.toLowerCase());
  }
  return links;
}

/** Finds a download's file on this app's side, from the path the client gives. */
export function source(kind: Kind, savePath: string, name: string, cfg: Folders, size: number, strict = false): string {
  const { downloads: root, remote } = folders(cfg, kind);
  const rel = clientRelative(remote, clientJoin(reportedPath(savePath, remote), name));
  if (!rel)
    throw new NeedsAttention(`The download isn't in the media folder. The client saved it in ${savePath}, and Fablarr expected it in ${remote}. Check Remote Path Mappings in Settings > Media Management`);
  const file = path.join(root, rel);
  try {
    realFolder(cfg.mediaDir, root);
    lstatSync(file);
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
    throw new NeedsAttention(`Fablarr can't find this download at ${file}. The client says it saved it in ${savePath}. ` +
      "Check Download folder and Remote Path Mappings in Settings > Media Management, and that compose.yml gives Fablarr the same files");
  }
  if (strict) realFolder(cfg.mediaDir, path.dirname(file));
  const downloads = realpathSync(root);
  if (!lstatSync(file).isFile() || !realpathSync(file).startsWith(downloads + path.sep))
    throw new NeedsAttention(`${file} isn't a normal file inside Downloads. Fablarr doesn't follow links`);
  const actual = statSync(file).size;
  if (!Number.isSafeInteger(size) || size < 0) throw new NeedsAttention(`The download client didn't give a size for ${name}`);
  if (actual !== size)
    throw new NeedsAttention(`The file size differs from the download client. ${file} is ${actual} bytes, and the client says ${size}. It may still be moving. If not, check Remote Path Mappings`);
  return file;
}

/** Check both hard links and saved copies that still exist. */
export function alreadyLinked(kind: Kind, savePath: string, files: TorrentFile[], cfg: Folders, store?: Store): boolean {
  const main = files.filter((f) => f.wanted && isBook(kind, f.name));
  try {
    return main.length > 0 && main.every(f => {
      const file = source(kind, savePath, f.name, cfg, f.size);
      if (statSync(file).nlink > 1) return true;
      const saved = store?.importedFile(file, identity(file));
      return saved && unchanged(path.join(saved.path, saved.name), saved.destination);
    });
  } catch {
    return false;
  }
}

/** Imports the files into a new folder. Undoes only its own files if anything fails. */
export async function importBook(item: Named, savePath: string, files: TorrentFile[], cfg: Folders, confirmed = false,
  protocol: "torrent" | "usenet" = "torrent", commit: (target: string, made: Imported[]) => string | void = () => {}, beside?: string, store?: Store, archived = false) {
  const byName = new Map(files.map(f => [f.name, f]));
  const plan = planFiles(item.kind, files, confirmed, formatOrder(item.kind, store?.settings() ?? {}));
  const main = plan.filter(f => isBook(item.kind, f.to));
  const settings = folders(cfg, item.kind);
  item = { ...item, format: ext(main[0]!.to) };
  if (settings.rename) fileNames(main, item, settings.filePattern);
  const method = archived && cfg.layout?.[protocol] === "move" ? "copy" : cfg.layout?.[protocol] ?? "link";
  const inputs = plan.map(l => byName.get(l.from)!);
  const entries = inputs.flatMap(f => f.entry ?? []);
  // Zip entry names are never client paths. Keep the original for Review and sanitize only the library filename.
  if (entries.length) for (const link of plan)
    link.to = link.to.replace(/\s*:\s*/g, " - ");
  const sources = entries.length ? [] : inputs.map(f => source(item.kind, savePath, f.name, cfg, f.size, method !== "link" || !!beside));
  const { library } = folders(cfg, item.kind);
  const targetStat = realFolder(cfg.mediaDir, library);
  for (const kind of ["audiobook", "ebook"] as const) {
    const download = lstatSync(folders(cfg, kind).downloads, { throwIfNoEntry: false });
    if (download && download.dev === targetStat.dev && download.ino === targetStat.ino)
      throw new NeedsAttention("Use separate library and downloads folders");
  }
  const target = beside ? path.join(path.dirname(beside), ".fablarr-" + randomUUID()) : targetDir(cfg, item);
  let parent = path.dirname(target);
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
  if (!`${realpathSync(parent)}${path.sep}`.startsWith(`${realpathSync(library)}${path.sep}`))
    throw new NeedsAttention("The book folder would be outside the library");
  if ((method !== "link" || beside) && parent !== library) realFolder(library, parent);
  if (settings.naming === "custom") checkDestination(library, target, item.kind, store, item.id);
  mkdirSync(path.dirname(target), { recursive: true });
  if (method !== "link" || beside) realFolder(cfg.mediaDir, path.dirname(target));
  const put = (paths: string[]) => transfer(target, plan.map(({ to }, i) => ({ from: paths[i]!, to, size: inputs[i]!.size })),
    entries.length ? "staged" : method, made => commit(target, made),
    plan => store?.saveUnfinished(target, plan && { ...plan, target, library, downloads: settings.downloads, itemId: item.id }),
    entries.length ? [...new Set(entries.map(e => e.archive))] : paths);
  if (entries.length) await staged(library, entries, put);
  else await put(sources);
  return target;
}

export function folderId(dir: string) {
  try {
    const { dev, ino } = statSync(dir, { bigint: true });
    return dev + "/" + ino;
  } catch {
    return dir; // gone, or not ours to read
  }
}

/**
 * Makes sure no other book uses this folder. A custom pattern mustn't put it inside another book either (`apart`). The
 * usual styles may: "Author/Sand" is a book, and "Author/Sand/02 - Sand Again" is the next one in the series Sand.
 */
export function checkDestination(library: string, target: string, kind: Kind, store?: Store, except?: number, apart = true) {
  const others = (store?.items() ?? []).filter(i => i.id !== except && i.path);
  const ids = new Map(others.map(i => [folderId(i.path!), i]));
  const used = (dir: string, by?: Item) => new Detailed("Another book uses this folder", `${by ? `${by.title} is in ${by.path}` : `There's already a book in ${dir}`}. Move or rename one of them first`);
  const within = others.find(i => i.path!.startsWith(target + "/"));
  if (within) throw used(target, within);
  for (let dir = target; dir.startsWith(library + "/"); dir = path.dirname(dir)) {
    if (dir !== target && !apart) return;
    const by = ids.get(folderId(dir));
    if (by || (dir !== target && holdsBook(dir, kind))) throw used(dir, by);
  }
}

/** A book found in the library, going by its folders. */
interface Found {
  author: string;
  series: string | null;
  seriesNo: string | null;
  title: string;
  path: string;
}

/** Reads the books already in the library from its folders. */
export function scanLibrary(cfg: Folders, kind: Kind, known = new Set<string>()): Found[] {
  const foldersIn = (dir: string) => {
    try {
      return visible(dir).filter((e) => e.isDirectory() && !lstatSync(path.join(dir, e.name, incomplete), { throwIfNoEntry: false })).map((e) => ({ name: e.name, dir: path.join(dir, e.name) }));
    } catch {
      return [];
    }
  };
  const found: Found[] = [];
  const { library, naming } = folders(cfg, kind);
  try { realFolder(cfg.mediaDir, library); } catch { return []; }
  // A custom book can be one level deep or many. Its saved path owns its disc folders too.
  const knownIds = new Set([...known].map(folderId));
  const parents = new Set<string>();
  if (naming === "custom") for (const file of known) {
    for (let dir = path.dirname(file); dir.startsWith(library + "/"); dir = path.dirname(dir)) parents.add(folderId(dir));
  }
  for (const author of foldersIn(library).filter(a => !knownIds.has(folderId(a.dir))))
    for (const entry of foldersIn(author.dir)) {
      if (knownIds.has(folderId(entry.dir))) continue;
      if (!parents.has(folderId(entry.dir)) && holdsBook(entry.dir, kind)) {
        found.push({ author: author.name, series: null, seriesNo: null, title: naming === "author-title" && entry.name.startsWith(author.name + " - ") ? entry.name.slice(author.name.length + 3) : entry.name, path: entry.dir });
        continue;
      }
      for (const book of foldersIn(entry.dir).filter(b => !knownIds.has(folderId(b.dir)) && !parents.has(folderId(b.dir)) && holdsBook(b.dir, kind))) {
        const [, no, title] = /^(\d+(?:\.\d+)?) - (.+)$/.exec(book.name) ?? [];
        found.push({ author: author.name, series: entry.name, seriesNo: no ? withoutZeros(no) : null, title: title ?? book.name, path: book.dir });
      }
    }
  return found;
}
