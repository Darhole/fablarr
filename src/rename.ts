import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import path from "node:path";
import { bookFiles, isBook, targetDir } from "./importer.ts";
import { folders, realFolder, type Folders } from "./media.ts";
import { fileNames } from "./naming.ts";
import { identity } from "./transfer.ts";
import type { Store } from "./store.ts";

function free(file: string) {
  if (lstatSync(file, { throwIfNoEntry: false })) throw new Error("A file or folder with that name already exists");
}

/** Only the ID and preview fingerprint come from the page. Rebuild every path here. */
export function renameBook(cfg: Folders, store: Store, id: number, confirm?: string) {
  const item = store.item(id);
  const { library, rename, filePattern } = folders(cfg, item.kind);
  const old = item.path;
  if (item.status !== "have" || !old?.startsWith(library + "/")) throw new Error("Choose a book in the library");
  realFolder(cfg.mediaDir, old);
  const target = targetDir(cfg, item);
  if (target !== old) free(target);
  let parent = path.dirname(target);
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
  if (parent === old || parent.startsWith(old + "/")) throw new Error("A book can't go inside itself");
  if (parent !== library) realFolder(library, parent);
  const files = bookFiles(old).map(file => {
    const from = path.relative(old, file);
    return { from, to: from, identity: identity(file) };
  });
  const main = files.filter(f => isBook(item.kind, f.from));
  if (!main.length) throw new Error("No book files found");
  // Never carry another book, an unseen folder or a symlink along with this one.
  const allowed = new Set(files.map(f => f.from));
  function check(relative: string) {
    for (const entry of readdirSync(path.join(old!, relative), { withFileTypes: true })) {
      const name = path.join(relative, entry.name);
      if (entry.isFile() && (allowed.has(name) || entry.name === ".DS_Store")) continue;
      if (entry.isDirectory() && files.some(f => f.from.startsWith(name + "/"))) check(name);
      else throw new Error("Check for extra folders, hidden files or links in this book");
    }
  }
  check("");
  if (rename) fileNames(main, item, filePattern);
  const names = files.map(f => f.to.normalize().toLowerCase());
  if (new Set(names).size !== files.length) throw new Error("Two files would have the same name");
  const token = createHash("sha256").update(JSON.stringify([id, old, target, files])).digest("hex");
  if (confirm === undefined) return { id, old, target, files: files.map(({ from, to }) => ({ from, to })), token };
  if (token !== confirm) throw new Error("The book or settings changed. Preview again");

  const steps: [string, string][] = [];
  function move(from: string, to: string) {
    free(to);
    renameSync(from, to);
    steps.push([to, from]);
  }
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    const changes = files.filter(f => f.from !== f.to).map(f => ({ ...f, temp: path.join(old, "." + randomUUID()) }));
    for (const f of changes) move(path.join(old, f.from), f.temp);
    for (const f of changes) move(f.temp, path.join(old, f.to));
    if (old !== target) move(old, target);
    store.together(() => {
      store.updateItem(id, { path: target });
      store.renameFiles(id, changes);
      store.log("Renamed " + item.title, id);
    });
  } catch (e) {
    for (const [from, to] of steps.reverse()) {
      free(to);
      renameSync(from, to);
    }
    throw e;
  }
}
