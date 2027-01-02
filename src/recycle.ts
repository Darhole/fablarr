import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { norm } from "./match.ts";
import { checkDestination, isBook } from "./importer.ts";
import { folders, kinds, mountOf, safeFolder, type Folders } from "./media.ts";
import { identity, nodeId } from "./transfer.ts";
import { Detailed, ownerMessage } from "./errors.ts";
import { opfFile } from "./opf.ts";
import type { Store } from "./store.ts";
import type { Item, Kind } from "./types.ts";

export interface Entry {
  id: string;
  at: number;
  item: Item;
  problem?: string;
  expiring?: string[];
  file: string;
  stamp: string;
}
export interface Move {
  from: string;
  to: string;
  stamp: string;
  kind: Kind;
}

export function binFolder(cfg: Folders, kind: Kind) {
  const { library, bin } = folders(cfg, kind);
  if (!bin) throw new Error("Set up the recycle bin in Media Management first");
  const book = safeFolder(cfg, library);
  const trash = safeFolder(cfg, bin);
  if (book.dev !== trash.dev || book.ino === trash.ino || mountOf(library) !== mountOf(bin)) throw new Detailed("Use a separate recycle bin on the library disk", `${bin} has to be on the same disk and mount as ${library}, in a folder of its own`);
  for (const k of kinds) {
    const f = folders(cfg, k);
    for (const dir of [f.library, f.downloads, ...(k !== kind && f.bin ? [f.bin] : [])]) {
      const other = lstatSync(dir, { throwIfNoEntry: false });
      if (other?.dev === trash.dev && other.ino === trash.ino) throw new Error("Use separate folders for recycle bins");
    }
  }
  return bin;
}

const digest = (manifest: string[]) => createHash("sha256").update(JSON.stringify(manifest)).digest("hex");

/** Never follow a link, descend into another book, or guess about unrecognized files. */
function inspect(cfg: Folders, dir: string, kind: Kind) {
  const root = safeFolder(cfg, dir);
  const dirs = [dir];
  const files = [];
  let size = 0;
  const directories = [];
  const nodes = new Map<string, string>();
  for (const folder of dirs) {
    nodes.set(folder, nodeId(folder));
    directories.push([path.relative(dir, folder), lstatSync(folder).birthtimeMs]);
    for (const name of readdirSync(folder).sort()) {
      const file = path.join(folder, name);
      const s = lstatSync(file);
      if (s.dev !== root.dev) throw new Detailed("A book must be on one disk", `Check ${file}`);
      if (folder === dir && s.isDirectory() && /^(disc|disk|cd|part|pt)[ ._-]*\d+$/i.test(name)) dirs.push(file);
      else {
        if (!s.isFile() || !(isBook(kind, name) || /\.(jpg|jpeg|png|cue|nfo|opf|pdf)$/i.test(name) || name === ".DS_Store"))
          throw new Detailed("Extra folder, unrecognized file or symbolic link", `Fablarr doesn't know what ${file} is, so it left the book alone. Check it by hand`);
        nodes.set(file, nodeId(file));
        files.push({ name: path.relative(dir, file), identity: identity(file) });
        size += s.size;
      }
    }
  }
  // Finder adds and changes .DS_Store just by looking.
  const manifest = [...directories, ...files.filter(f => path.basename(f.name) !== ".DS_Store")].map(f => JSON.stringify(f));
  return { dirs, files, stamp: digest(manifest), size, manifest, nodes };
}

export function ownBook(cfg: Folders, store: Store, item: Item) {
  const { kind, path: dir } = item;
  const { library } = folders(cfg, kind);
  if (item.status !== "have" || !dir || path.resolve(dir) !== dir || !dir.startsWith(library + "/"))
    throw new Error("Choose one book inside the library");
  binFolder(cfg, kind);
  checkDestination(library, dir, kind, store, item.id);
  const { files, stamp, size, manifest } = inspect(cfg, dir, kind);
  const main = files.filter(f => isBook(kind, f.name));
  const known = files.every(f => path.basename(f.name) === ".DS_Store" || store.knownFile(item.id, f.name, f.identity));
  const folderTitle = item.matchedFolder?.path === dir ? item.matchedFolder.title : item.title;
  if (!main.length || (!known && (main.length !== 1 || path.dirname(dir) === library || !norm(path.basename(dir)).includes(norm(folderTitle)) ||
      files.some(f => !isBook(kind, f.name) && /\.pdf$/i.test(f.name)))))
    throw new Detailed("Fablarr can't be sure this folder holds only this book", `It won't delete or replace ${dir}. Check it by hand`);
  // Fablarr may write its own metadata.opf between a preview and a click, or while an upgrade downloads.
  const own = files.find(f => f.name === opfFile && store.wroteOpf(f.identity));
  const evidence: unknown[] = [item.id, dir, own ? digest(manifest.filter(f => f !== JSON.stringify(own))) : stamp, folders(cfg, kind).bin];
  if (item.matchedFolder) evidence.push(item.sourceId, item.title, item.authors);
  const token = createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
  return { dir, stamp, size, known, count: files.length, token };
}

function inside(cfg: Folders, move: Move) {
  const { library } = folders(cfg, move.kind);
  const bin = binFolder(cfg, move.kind);
  for (const file of [move.from, move.to]) {
    if (path.resolve(file) !== file || (!file.startsWith(library + "/") && path.dirname(file) !== bin))
      throw new Detailed("The library or recycle bin folder has changed", `Set them back in Settings > Media Management, so they include ${file}`);
    safeFolder(cfg, path.dirname(file));
  }
}

function moveFolder(cfg: Folders, move: Move) {
  inside(cfg, move);
  if (lstatSync(move.to, { throwIfNoEntry: false })) throw new Detailed("That folder already exists", `Check ${move.to}`);
  if (inspect(cfg, move.from, move.kind).stamp !== move.stamp) throw new Detailed("The book's files changed while Fablarr was working", `Check ${move.from}, then try again`);
  renameSync(move.from, move.to);
}

/** A committed database change clears the plan. Otherwise undo completed steps in reverse. */
export function recoverMoves(cfg: Folders, store: Store) {
  const moves = store.moves();
  if (!moves.length) return;
  // A failed database write can leave the plan after rollback and staging cleanup.
  if (moves.length === 2) {
    const [old, stage] = moves as [Move, Move];
    inside(cfg, old);
    inside(cfg, stage);
    if (stage.to === old.from && !lstatSync(stage.from, { throwIfNoEntry: false }) &&
        !lstatSync(old.to, { throwIfNoEntry: false }) && inspect(cfg, old.from, old.kind).stamp === old.stamp)
      return store.saveMoves();
  }
  for (const m of moves.reverse()) {
    inside(cfg, m);
    if (lstatSync(m.from, { throwIfNoEntry: false }) && inspect(cfg, m.from, m.kind).stamp === m.stamp) continue;
    moveFolder(cfg, { ...m, from: m.to, to: m.from });
  }
  store.saveMoves();
}

function run(cfg: Folders, store: Store, moves: Move[], finish: () => void) {
  store.saveMoves(moves);
  try {
    for (const m of moves) moveFolder(cfg, m);
    store.together(() => {
      finish();
      store.saveMoves();
    });
  } catch (e) {
    recoverMoves(cfg, store);
    throw e;
  }
}

export function recycle(cfg: Folders, store: Store, item: Item, token: string, finish: () => void, replacement?: string) {
  const { dir, stamp, token: current, known } = ownBook(cfg, store, item);
  if (replacement && !known) throw new Error("Fablarr can't tell which edition you have, so it won't replace it");
  if (current !== token) throw new Error("The book or settings changed since you opened this. Close it and try again");
  const { kind } = item;
  const id = new Date().toISOString().slice(0, 10) + "-" + randomUUID();
  const file = path.join(binFolder(cfg, kind), id);
  const moves = [{ from: dir, to: file, stamp, kind }];
  if (replacement) moves.push({ from: replacement, to: dir, stamp: inspect(cfg, replacement, kind).stamp, kind });
  run(cfg, store, moves, () => {
    store.recycle({ id, at: Date.now(), item, file, stamp });
    finish();
  });
}

function checkPath(cfg: Folders, entry: Entry) {
  const { item, file, id } = entry;
  if (!/^\d{4}-\d\d-\d\d-[a-f0-9-]{36}$/.test(id) || file !== path.join(binFolder(cfg, item.kind), id))
    throw new Detailed("The recycle bin folder has changed", `This book is in ${file}. Set the bin back to ${path.dirname(file)} in Settings > Media Management`);
}

function recorded(cfg: Folders, entry: Entry) {
  checkPath(cfg, entry);
  const { file, item, stamp } = entry;
  const tree = inspect(cfg, file, item.kind);
  if (tree.stamp !== stamp) throw new Detailed("This recycled book changed", `Check ${file} by hand`);
  return tree;
}

export function restore(cfg: Folders, store: Store, id: string) {
  const entry = store.bin().find(e => e.id === id);
  if (!entry) throw new Error("This book is no longer in the recycle bin");
  recorded(cfg, entry);
  const { item, file, stamp } = entry;
  const { kind, path: to } = item;
  const { library } = folders(cfg, kind);
  if (!to || path.resolve(to) !== to || !to.startsWith(library + "/")) throw new Detailed("The library folder has changed", `This book came from ${to}. Set the library back in Settings > Media Management to restore it`);
  checkDestination(library, to, kind, store, item.id);
  const existing = store.exactItem(kind, item) ?? store.itemIfThere(item.id);
  if (existing && (existing.id !== item.id || existing.status !== "wanted")) throw new Error("This book is already on the list");
  safeFolder(cfg, library);
  let parent = path.dirname(to);
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
  safeFolder(cfg, parent);
  mkdirSync(path.dirname(to), { recursive: true });
  run(cfg, store, [{ from: file, to, stamp, kind }], () => {
    const book = existing ?? store.restoreBook(item);
    store.updateItem(book.id, { status: "have", path: to, size: item.size, format: item.format, note: null });
    store.forgetEntry(id);
    store.log("Restored " + book.title, book.id);
  });
}

export function missingEntry(cfg: Folders, entry: Entry) {
  checkPath(cfg, entry);
  return !lstatSync(entry.file, { throwIfNoEntry: false });
}

export function expire(cfg: Folders, store: Store, now = Date.now()) {
  const problems = [];
  for (const entry of store.bin()) {
    try {
      if (missingEntry(cfg, entry)) {
        store.forgetEntry(entry.id);
        continue;
      }
      if (entry.problem && !entry.expiring) {
        recorded(cfg, entry);
        delete entry.problem;
        store.recycle(entry);
      }
      const { days, upgrade } = folders(cfg, entry.item.kind);
      if ((!cfg.layout?.deleteBooks && !upgrade) || !days || entry.at + days * 86400000 > now) continue;
      const tree = entry.expiring ? inspect(cfg, entry.file, entry.item.kind) : recorded(cfg, entry);
      if (entry.expiring) {
        const expected = new Set(entry.expiring);
        if (!tree.manifest.every(f => expected.has(f))) throw new Detailed("A recycled file changed, so Fablarr stopped deleting this book", `Check ${entry.file}`);
      } else {
        entry.expiring = tree.manifest;
        store.recycle(entry);
      }
      for (const f of tree.files) {
        const file = path.join(entry.file, f.name);
        safeFolder(cfg, path.dirname(file));
        if (identity(file) !== f.identity || nodeId(file) !== tree.nodes.get(file)) throw new Detailed("A recycled file changed, so Fablarr stopped deleting this book", `Check ${entry.file}`);
        unlinkSync(file);
      }
      for (const d of tree.dirs.reverse()) {
        safeFolder(cfg, d);
        if (nodeId(d) !== tree.nodes.get(d)) throw new Detailed("A recycled folder changed, so Fablarr stopped deleting this book", `Check ${d}`);
        rmdirSync(d);
      }
      store.forgetEntry(entry.id);
      store.log("Expired from recycle bin: " + entry.item.title);
    } catch (e) {
      const problem = ownerMessage(e);
      problems.push(entry.item.title + " — " + problem);
      if (entry.problem !== problem) store.recycle({ ...entry, problem });
    }
  }
  if (problems.length) throw new Detailed("Some books couldn't be deleted", problems.join(". "));
}
