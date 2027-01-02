// Saves a book's details in its folder as metadata.opf, the file Calibre uses. Silo and Audiobookshelf read it too.
import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Detailed } from "./errors.ts";
import { bookFacts, bookFiles, holdsOthers, isBook, looksLikeOne } from "./importer.ts";
import { folders, inside, kinds, safeFolder, type Folders } from "./media.ts";
import type { Store } from "./store.ts";
import { flush, identity } from "./transfer.ts";
import type { Item } from "./types.ts";

export const opfFile = "metadata.opf";

/** Leaves out what XML can't hold, such as control characters and half an emoji. */
const clean = (s: unknown) => String(s ?? "").replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "").trim();
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ESCAPES[c]!);

/** The catalogue IDs, under the names Silo and Calibre's plugins use. */
function ids({ sourceId, kind }: Item): [scheme: string, id: string | undefined][] {
  return [
    // An ebook's details can come from its audiobook on Audible, but that isn't the ebook's own ID.
    ["ASIN", kind === "audiobook" ? /^audible:([A-Z0-9]{10})$/.exec(sourceId)?.[1] : undefined],
    ["OPENLIBRARY", /^openlibrary:(?:\/works\/)?(OL\d+W)$/.exec(sourceId)?.[1]],
    ["HARDCOVER-ID", /^hardcover:(\d+)$/.exec(sourceId)?.[1]],
    ["APPLE", /^apple:(\d+)$/.exec(sourceId)?.[1]],
  ];
}

/** OPF 2, as Calibre writes it. Anything unknown is left out. */
export function opf(item: Item): string {
  const lines: string[] = [];
  const add = (tag: string, value: unknown, attributes = "") => {
    const text = escape(clean(value));
    if (text) lines.push(`    <dc:${tag}${attributes}>${text}</dc:${tag}>`);
  };
  const meta = (name: string, value: unknown) => {
    const text = escape(clean(value).replace(/\s+/g, " "));
    if (text) lines.push(`    <meta name="${name}" content="${text}"/>`);
  };
  add("identifier", item.id, ' id="fablarr_id" opf:scheme="FABLARR"'); // OPF 2 needs one that's always there
  for (const [scheme, id] of ids(item)) add("identifier", id, ` opf:scheme="${scheme}"`);
  add("title", item.title);
  add("subtitle", item.subtitle); // not in the standard, but Audiobookshelf reads it
  for (const name of item.authors) add("creator", name, ' opf:role="aut"');
  // As creators, since that's the only place Audiobookshelf looks for narrators.
  if (item.kind === "audiobook") for (const name of item.narrators) add("creator", name, ' opf:role="nrt"');
  add("description", item.description);
  add("publisher", item.publisher);
  if (item.year && item.year > 0 && item.year < 10000) add("date", String(item.year).padStart(4, "0"));
  add("language", /^english$/i.test(item.language ?? "") ? "eng" : item.language);
  for (const genre of item.genres) add("subject", genre);
  if (clean(item.series)) {
    meta("calibre:series", item.series);
    meta("calibre:series_index", item.seriesNo); // apps expect it straight after its series
  }
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Saved by Fablarr, which leaves this file alone once you change it. -->
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="fablarr_id" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
${lines.join("\n")}
  </metadata>
</package>
`;
}

/** One write under way, saved before its temporary file is made. */
export interface OpfPlan {
  itemId: number;
  library: string;
  dir: string;
  temp: string;
  text: string;
  /** The file it replaces. */
  before: string | null;
}

/** Ends a write, whether it finished, failed or was cut off by a restart. Throws, and keeps the plan, if it can't yet. */
export function finishOpf(cfg: Folders, store: Store) {
  const plan = store.opfPlan();
  if (!plan) return;
  const { itemId, library, dir, temp, text, before } = plan;
  // Its disk may be away. Don't wait for a library that's no longer in Settings.
  if (!lstatSync(dir, { throwIfNoEntry: false }) && kinds.some((k) => folders(cfg, k).library === library) &&
      !(lstatSync(library, { throwIfNoEntry: false }) && readdirSync(library).length)) throw new Detailed("The library is missing or empty", `Check ${library} and its disk`);
  // The settings or the folder may have changed since. Then nothing in it is touched, and the write is forgotten.
  const ours = inside(library, dir) && path.dirname(temp) === dir && /^\.fablarr-[a-f0-9-]{36}$/.test(path.basename(temp)) &&
    kinds.some((k) => folders(cfg, k).library === library);
  try { if (ours) safeFolder(cfg, dir); } catch (e: any) { if (e.code && e.code !== "ENOENT") throw e; return store.saveOpfPlan(); }
  if (!ours) return store.saveOpfPlan();
  // The plan was saved first and the name is random, so this can only be ours.
  if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
  const file = path.join(dir, opfFile);
  const stamp = lstatSync(file, { throwIfNoEntry: false })?.isFile() && readFileSync(file, "utf8") === text ? identity(file) : null;
  store.together(() => {
    if (stamp) {
      store.rememberOpf(itemId, stamp, before);
      const item = store.itemIfThere(itemId);
      // Earlier versions counted covers too, which a rename by hand couldn't be told apart from this file.
      if (item?.path === dir) store.updateItem(itemId, { size: bookFacts(dir, item.kind).size });
    }
    store.saveOpfPlan();
  });
}

/**
 * Writes a book's file if it's new or out of date. It never opens an existing one for writing, as that could be a hard link
 * to a download, and only replaces one that Fablarr wrote and nobody has changed. Run it in the queue. Gives the reason
 * if it left the folder alone.
 */
export async function saveOpf(cfg: Folders, store: Store, item: Item): Promise<"saved" | "same" | { left: string }> {
  finishOpf(cfg, store);
  const { kind, path: dir } = item;
  const { library } = folders(cfg, kind);
  if (!dir || path.resolve(dir) !== dir || !dir.startsWith(library + "/")) return { left: "It isn't in the library folder" };
  safeFolder(cfg, dir);
  const books = bookFiles(dir).filter((f) => isBook(kind, f));
  if (!books.length) return { left: "Its folder has no book files" };
  // Someone may have said that files which look like several books are one, so an import is taken at its word.
  const imported = books.every((f) => store.knownFile(item.id, path.relative(dir, f), identity(f)));
  if (store.sharesFolder(item.id, dir) || holdsOthers(dir, kind) || !(imported || looksLikeOne(dir, kind)))
    return { left: "Its folder may hold more than one book" };

  const file = path.join(dir, opfFile);
  /** What's there now: our own file's identity, null for nothing, or undefined for something that isn't ours. */
  const current = () => {
    const names = readdirSync(dir).filter((n) => /^metadata\.(opf|json)$/i.test(n));
    if (!names.length) return null;
    if (names.length > 1 || names[0] !== opfFile || !lstatSync(file).isFile()) return undefined;
    const stamp = identity(file);
    return store.wroteOpf(stamp) ? stamp : undefined;
  };
  const before = current();
  if (before === undefined) return { left: "It has a metadata file that Fablarr didn't write, or that was changed" };
  const text = opf(item);
  if (before && readFileSync(file, "utf8") === text) return "same";

  const temp = path.join(dir, ".fablarr-" + randomUUID());
  store.saveOpfPlan({ itemId: item.id, library, dir, temp, text, before });
  try {
    const handle = await fs.open(temp, "wx");
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally { await handle.close(); }
    // Nothing else can run between this check and the swap.
    if (current() !== before || store.itemIfThere(item.id)?.path !== dir) throw new Error("Its folder changed meanwhile");
    renameSync(temp, file);
    await flush(dir).catch(() => {});
  } catch (e) {
    try { finishOpf(cfg, store); } catch { /* The plan stays, so the next write or start tries again. */ }
    throw e;
  }
  finishOpf(cfg, store);
  return "saved";
}
