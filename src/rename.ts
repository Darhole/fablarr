import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import path from "node:path";
import { bookFiles, checkDestination, isBook, targetDir } from "./importer.ts";
import { folders, realFolder, type Folders } from "./media.ts";
import { fileNames } from "./naming.ts";
import { Detailed } from "./errors.ts";
import { opfFile } from "./opf.ts";
import { identity } from "./transfer.ts";
import type { Store } from "./store.ts";

function free(file: string) {
  if (lstatSync(file, { throwIfNoEntry: false })) throw new Detailed("A file or folder with that name already exists", `Check ${file}`);
}

/** Only the ID and preview fingerprint come from the page. Rebuild every path here. */
export function renameBook(cfg: Folders, store: Store, id: number, confirm?: string) {
  const item = store.item(id);
  const { library, rename, filePattern, naming } = folders(cfg, item.kind);
  const old = item.path;
  if (item.status !== "have" || !old?.startsWith(library + "/")) throw new Error("Choose a book in the library");
  const root = realFolder(cfg.mediaDir, old);
  const target = targetDir(cfg, item);
  checkDestination(library, old, item.kind, store, id, naming === "custom");
  if (target !== old) free(target);
  let parent = path.dirname(target);
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
  if (parent === old || parent.startsWith(old + "/")) throw new Error("A book can't go inside itself");
  if (parent !== library) realFolder(library, parent);
  checkDestination(library, target, item.kind, store, id, naming === "custom");
  const files = bookFiles(old).map(file => {
    const from = path.relative(old, file);
    return { from, to: from, identity: identity(file) };
  });
  const main = files.filter(f => isBook(item.kind, f.from));
  if (!main.length) throw new Detailed("No book files found", `Check ${old}`);
  // Never carry another book, an unseen folder or a symlink along with this one.
  const allowed = new Set(files.map(f => f.from));
  function check(relative: string) {
    for (const entry of readdirSync(path.join(old!, relative), { withFileTypes: true })) {
      const name = path.join(relative, entry.name);
      if (entry.isFile() && (allowed.has(name) || entry.name === ".DS_Store")) continue;
      if (entry.isDirectory() && files.some(f => f.from.startsWith(name + "/"))) check(name);
      else throw new Detailed("This book has an extra folder, hidden file or link", `Check ${path.join(old!, name)}`);
    }
  }
  check("");
  if (rename) fileNames(main, item, filePattern);
  const names = files.map(f => f.to.normalize().toLowerCase());
  if (new Set(names).size !== files.length) throw new Error("Two files would have the same name");
  // Fablarr may write its own metadata.opf between the preview and the click.
  const shown = files.filter(f => f.from !== opfFile || !store.wroteOpf(f.identity));
  const token = createHash("sha256").update(JSON.stringify([id, old, target, shown])).digest("hex");
  if (confirm === undefined) return { id, old, target, files: files.map(({ from, to }) => ({ from, to })), token };
  if (token !== confirm) throw new Error("The book or settings changed. Preview again");

  if (store.pendingRename()) throw new Error("An earlier rename wasn't finished. Restart Fablarr so it can put the names back, then try again");
  mkdirSync(path.dirname(target), { recursive: true });
  const changes = files.filter(f => f.from !== f.to).map(f => ({ ...f, temp: "." + randomUUID() }));
  const plan = { id, old, target, changes, staged: false, created: root.birthtimeMs };
  store.saveRename(plan);
  try {
    for (const f of changes) move(path.join(old, f.from), path.join(old, f.temp));
    store.saveRename({ ...plan, staged: true });
    for (const f of changes) move(path.join(old, f.temp), path.join(old, f.to));
    if (old !== target) move(old, target);
    store.together(() => {
      store.updateItem(id, { path: target });
      store.renameFiles(id, changes);
      store.log("Renamed " + item.title, id);
      store.saveRename();
    });
  } catch (e) {
    recoverRename(cfg, store);
    throw e;
  }
}

export interface Rename {
  id: number;
  old: string;
  target: string;
  staged: boolean;
  created: number;
  changes: { from: string; to: string; temp: string; identity: string }[];
}

function move(from: string, to: string) {
  free(to);
  renameSync(from, to);
}

/** Restore one interrupted rename before a scan can see half the new names. */
export function recoverRename(cfg: Folders, store: Store) {
  const plan = store.pendingRename();
  if (!plan) return;
  const { old, target, changes } = plan;
  const item = store.item(plan.id);
  const { library } = folders(cfg, item.kind);
  if (item.path !== old || ![old, target].every(p => path.resolve(p) === p && p.startsWith(library + "/")))
    throw new Error("Restore the previous library paths");
  if (!lstatSync(old, { throwIfNoEntry: false }) && plan.staged) {
    const root = realFolder(cfg.mediaDir, target);
    if (root.birthtimeMs !== plan.created) throw new Detailed("The book's folder changed during the rename", `Check ${old}`);
    realFolder(cfg.mediaDir, path.dirname(old));
    move(target, old);
  }
  const root = realFolder(cfg.mediaDir, old);
  if (root.birthtimeMs !== plan.created) throw new Detailed("The book's folder changed during the rename", `Check ${old}`);
  function restore(from: string, to: string, expected: string) {
    const source = path.join(old, from), dest = path.join(old, to);
    for (const file of [source, dest]) {
      if (!file.startsWith(old + "/")) throw new Error("Invalid rename path");
      realFolder(cfg.mediaDir, path.dirname(file));
    }
    if (lstatSync(dest, { throwIfNoEntry: false }) && identity(dest) === expected) return;
    if (identity(source) !== expected) throw new Detailed("A file changed during the rename", `Check ${source}`);
    move(source, dest);
  }
  if (plan.staged) {
    for (const f of changes) restore(f.to, f.temp, f.identity);
    store.saveRename({ ...plan, staged: false });
  }
  for (const f of changes) restore(f.temp, f.from, f.identity);
  store.saveRename();
}
