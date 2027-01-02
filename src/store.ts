import { orRenamed, preferOwned, sameSeriesBook } from "../public/ownership.js";
import type { Block } from "./failures.ts";
import type { Entry, Move } from "./recycle.ts";
import type { Unfinished } from "./unfinished.ts";
import type { OpfPlan } from "./opf.ts";
import { forever, type Rules, type Sent } from "./seeding.ts";
import { DISCORD_DEFAULTS, type DiscordSettings } from "./discord.ts";
import type { Direct } from "./indexers.ts";
// The app's own records, in one SQLite file.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { folderId } from "./importer.ts";
import { bookKey, NOTHING_KNOWN } from "./lookup.ts";
import { DEFAULT_QUALITY } from "./match.ts";
import type { Book, Choosing, Download, Item, ItemStatus, Judgement, Kind, Release } from "./types.ts";

export interface Settings extends Choosing {
  retryTorrent?: boolean;
  retryUsenet?: boolean;
  stalledHours?: number;
  retention?: number;
  minimumAge?: number;
  /** Search for wanted books and download clear matches without asking. */
  autoSearch: boolean;
  /** Prowlarr sites this app may search. Starts empty. */
  siteIds: number[];
  identities?: Record<number, string>;
  ignoreWords: string[];
}
const DEFAULTS: Settings = { preference: "torrent", quality: DEFAULT_QUALITY, preferWords: [], avoidWords: [], retention: 0, minimumAge: 0, autoSearch: false, siteIds: [], ignoreWords: ["freeleech", "internal", "retail"] };

/** Kept apart from the others, so saving those in an older version can't undo these. */
export interface AskSettings {
  /** Whether people who haven't asked for a book before may. */
  newPeople: boolean;
  /** Requests wait for a yes. */
  askFirst: boolean;
  /** How many books each person may ask for in so many days. */
  maxAsks: number;
  askDays: number;
}
const ASK_DEFAULTS: AskSettings = { newPeople: true, askFirst: false, maxAsks: 10, askDays: 7 };

/** Someone who uses another app to ask for books. */
export interface Person {
  id: string;
  name: string;
  admin: boolean;
  allowed: boolean;
  /** Their own limit, or null for the usual one. */
  max: number | null;
}

export type AskStatus = "waiting" | "approved" | "declined";
/** One person's request for one book. */
export interface StoredAsk {
  id: number;
  person: string;
  /** The person's name. */
  name: string;
  kind: Kind;
  key: string;
  book: Book;
  itemId: number | null;
  itemStatus: Item["status"] | null;
  status: AskStatus;
  reason: string | null;
  /** The book is on the list because of this request, or will be once it's approved. */
  added: boolean;
  /** It uses one of the person's places, as joining a book already there doesn't. */
  counts: boolean;
  /** The book being ready has been noted, so it's only announced once. */
  told: boolean;
  askedAt: number;
}

export type StoredRelease = Release & Judgement & { id: number; itemId: number };

export class Store {
  #db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 }); // saved links can hold the Prowlarr key
    this.#db = new DatabaseSync(path.join(dataDir, "fablarr.db"));
    const fresh = !this.#db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'items'").get();
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS items (
        id INTEGER PRIMARY KEY, kind TEXT NOT NULL, key TEXT NOT NULL, book TEXT NOT NULL,
        wantNarrator TEXT, status TEXT NOT NULL, path TEXT, note TEXT, addedAt INTEGER NOT NULL, lastSearch INTEGER,
        format TEXT, size INTEGER,
        UNIQUE (kind, key));
      CREATE INDEX IF NOT EXISTS bySeries ON items(kind, json_extract(book, '$.seriesId'), json_extract(book, '$.seriesNo'));
      CREATE TABLE IF NOT EXISTS blocked (key TEXT PRIMARY KEY, link TEXT, title TEXT, site TEXT);
      CREATE TABLE IF NOT EXISTS tries (itemId INTEGER, at INTEGER);
      CREATE INDEX IF NOT EXISTS triesByBook ON tries(itemId, at);
      CREATE TABLE IF NOT EXISTS bin (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sent (hash TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS editions (itemId INTEGER PRIMARY KEY, title TEXT);
      CREATE TABLE IF NOT EXISTS imports (source TEXT PRIMARY KEY, itemId INTEGER, name TEXT, destination TEXT);
      CREATE INDEX IF NOT EXISTS importsByBook ON imports(itemId);
      CREATE TABLE IF NOT EXISTS unfinished (target TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS downloads (
        hash TEXT PRIMARY KEY, kind TEXT NOT NULL, itemId INTEGER, name TEXT NOT NULL,
        status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0, note TEXT);
      CREATE TABLE IF NOT EXISTS releases (id INTEGER PRIMARY KEY AUTOINCREMENT, itemId INTEGER NOT NULL, data TEXT NOT NULL);
      -- Counting each book's results, and finding one book's, without reading every saved result.
      CREATE INDEX IF NOT EXISTS releasesByItem ON releases (itemId, json_extract(data, '$.verdict'));
      CREATE TABLE IF NOT EXISTS series (id TEXT PRIMARY KEY, total INTEGER NOT NULL, checkedAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS indexers (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, text TEXT NOT NULL, itemId INTEGER);
      CREATE TABLE IF NOT EXISTS people (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, admin INTEGER NOT NULL, allowed INTEGER NOT NULL, max INTEGER);
      CREATE TABLE IF NOT EXISTS asks (
        id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, book TEXT NOT NULL,
        itemId INTEGER, status TEXT NOT NULL, reason TEXT, added INTEGER NOT NULL, counts INTEGER NOT NULL, askedAt INTEGER NOT NULL,
        UNIQUE (person, kind, key));
      CREATE INDEX IF NOT EXISTS waitingSeries ON asks(kind, json_extract(book, '$.seriesId'), json_extract(book, '$.seriesNo'))
        WHERE status = 'waiting';
      CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, body TEXT NOT NULL);
    `);
    // Old Transmission installs inherited their client's limits until the owner saves this setting.
    if (fresh) this.saveRules(forever);
    this.#addColumn("items", "format", "TEXT");
    this.#addColumn("items", "size", "INTEGER");
    this.#addColumn("history", "itemId", "INTEGER");
    // Books that were ready before Fablarr could post about them aren't news.
    if (this.#addColumn("asks", "told", "INTEGER NOT NULL DEFAULT 0"))
      this.#db.exec("UPDATE asks SET told = 1 WHERE itemId IN (SELECT id FROM items WHERE status = 'have')");
    this.together(() => this.#upgrade());
    // A grab that was cut off leaves a book with no download behind it.
    this.#db.exec(`UPDATE items SET status = 'wanted', note = NULL WHERE status = 'downloading'
      AND id NOT IN (SELECT itemId FROM downloads WHERE status = 'downloading' AND itemId IS NOT NULL)`);
  }

  /**
   * Saves many changes at once, which is much faster than one by one. It's all or nothing, so a problem can't leave the
   * records half changed. Don't use it inside itself.
   */
  together<T>(job: () => T): T {
    this.#db.exec("BEGIN");
    try {
      const result = job();
      this.#db.exec("COMMIT");
      return result;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  #upgrade(): void {
    // Keys are worked out afresh. If two books would now share one, both stay and the later one gets its own.
    const used = new Set<string>();
    const keys = this.items().map((item) => {
      const key = bookKey(item);
      const own = used.has(`${item.kind} ${key}`) ? `${key}|${item.id}` : key;
      used.add(`${item.kind} ${own}`);
      return [own, item.id] as const;
    });
    this.#db.exec("UPDATE items SET key = 'upgrading ' || id");
    for (const [key, id] of keys) this.#db.prepare("UPDATE items SET key = ? WHERE id = ?").run(key, id);
    // The highest ID ever used, from every place that remembers one.
    this.#db.exec(`INSERT OR REPLACE INTO settings VALUES ('lastItemId', (SELECT COALESCE(MAX(id), 0) FROM (
      SELECT id FROM items UNION ALL SELECT itemId FROM history UNION ALL SELECT itemId FROM downloads UNION ALL SELECT itemId FROM releases
      UNION ALL SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'lastItemId')))`);
  }

  /** Brings a file made by an earlier version up to date. */
  #addColumn(table: string, column: string, type: string): boolean {
    const has = this.#db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
    if (!has) this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    return !has;
  }

  /** Goes up with every change to the records, so it's the same only if nothing changed. */
  revision(): number {
    return (this.#db.prepare("SELECT total_changes() AS n").get() as any).n;
  }

  #item(row: any): Item {
    const { book, key: _key, ...rest } = row;
    return { ...NOTHING_KNOWN, ...JSON.parse(book), ...rest };
  }
  nextWanted(before: number, tried: Set<number>): number | undefined {
    const due = this.#db.prepare(`SELECT id FROM items WHERE status = 'wanted'
      AND coalesce(lastSearch, 0) >= 0 AND coalesce(lastSearch, 0) < ? ORDER BY coalesce(lastSearch, 0), id`);
    for (const row of due.iterate(before)) {
      const id = Number(row.id);
      if (!tried.has(id)) return id;
    }
  }

  items(status: ItemStatus | null = null): Item[] {
    return this.#db.prepare("SELECT * FROM items WHERE ?1 IS NULL OR status = ?1 ORDER BY id").all(status).map((r) => this.#item(r));
  }
  itemIfThere(id: number): Item | null {
    const row = this.#db.prepare("SELECT * FROM items WHERE id = ?").get(id);
    return row ? this.#item(row) : null;
  }
  item(id: number): Item {
    const item = this.itemIfThere(id);
    if (!item) throw new Error("That book isn't on the list any more");
    return item;
  }
  exactItem(kind: Kind, book: Pick<Book, "title" | "authors">): Item | null {
    const row = this.#db.prepare("SELECT * FROM items WHERE kind = ? AND key = ?").get(kind, bookKey(book));
    return row ? this.#item(row) : null;
  }
  /** Finds a book under any name it's known by. `except` is for moving one to another entry, where only current names count. */
  findItem(kind: Kind, book: Pick<Book, "title" | "authors"> & Partial<Book>, except?: number): Item | null {
    const found = this.exactItem(kind, book);
    const exact = found?.id === except ? null : found;
    if (exact?.status === "have") return exact;
    const candidates = !book.seriesId || !book.seriesNo ? [] : this.#db.prepare(`SELECT * FROM items WHERE kind = ?
      AND json_extract(book, '$.seriesId') = ? AND json_extract(book, '$.seriesNo') = ?`)
      .all(kind, book.seriesId, book.seriesNo);
    const match = preferOwned(book, exact, candidates.filter(r => r.id !== except).map(r => this.#item(r)));
    if (except !== undefined) return match;
    const key = bookKey(book);
    const renamed = this.#db.prepare("SELECT * FROM items WHERE kind = ? AND json_extract(book, '$.was') IS NOT NULL ORDER BY id")
      .all(kind).map(r => this.#item(r)).filter(({ was }) => bookKey(was!) === key || sameSeriesBook(was!, book));
    return orRenamed(match, renamed) ?? null;
  }
  /** Books never looked up come before those missing just a cover or description. */
  missingDetails() {
    return this.#db.prepare(`SELECT id, json_extract(book, '$.genres') IS NULL AS bare FROM items
      WHERE bare OR coalesce(json_extract(book, '$.cover'), '') = '' OR coalesce(json_extract(book, '$.description'), '') = ''
      ORDER BY bare DESC, id`).all() as { id: number; bare: number }[];
  }
  seriesIds(): string[] {
    return this.#db.prepare("SELECT json_extract(book, '$.seriesId') AS seriesId FROM items WHERE seriesId IS NOT NULL ORDER BY id")
      .all().map((row) => String(row.seriesId));
  }
  // Download progress, history and other unrelated writes don't affect matching.
  matchRevision = 0;

  addItem(kind: Kind, book: Omit<Book, "genres"> & Partial<Book>, status: "wanted" | "have", filePath: string | null, now = Date.now()): Item {
    // IDs are never used twice, so work on a removed book can't land on a new one.
    const last: any = this.#db.prepare("SELECT value FROM settings WHERE key = 'lastItemId'").get();
    const id = Number(last.value) + 1;
    this.#db
      .prepare("INSERT INTO items (id, kind, key, book, status, path, addedAt) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, kind, bookKey(book), JSON.stringify(book), status, filePath, now);
    this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('lastItemId', ?)").run(String(id));
    this.matchRevision++;
    this.joinWaiting(kind, book, id);
    return this.item(id);
  }
  /** Whoever is waiting for this book now follows the one on the list, for free. */
  joinWaiting(kind: Kind, book: Pick<Book, "title" | "authors"> & Partial<Book>, itemId: number): void {
    const approve = this.#db.prepare("UPDATE asks SET status = 'approved', itemId = ?, added = 0, counts = 0 WHERE status = 'waiting' AND kind = ? AND key = ?");
    approve.run(itemId, kind, bookKey(book));
    if (!book.seriesId || !book.seriesNo) return;
    const waiting = this.#db.prepare(`SELECT id, book FROM asks WHERE status = 'waiting' AND kind = ?
      AND json_extract(book, '$.seriesId') = ? AND json_extract(book, '$.seriesNo') = ?`)
      .all(kind, book.seriesId, book.seriesNo);
    for (const ask of waiting) {
      if (sameSeriesBook(JSON.parse(String(ask.book)), book))
        this.#db.prepare("UPDATE asks SET status = 'approved', itemId = ?, added = 0, counts = 0 WHERE id = ?").run(itemId, ask.id!);
    }
  }
  updateItem(id: number, change: Partial<Pick<Item, "status" | "path" | "note" | "lastSearch" | "wantNarrator" | "format" | "size">>): void {
    const before = this.item(id);
    const i = { ...before, ...change };
    if (before.status !== i.status || before.wantNarrator !== i.wantNarrator || before.path !== i.path) this.matchRevision++;
    // A rename or a fresh import ends the association with the old folder.
    if (i.path && before.matchedFolder && before.matchedFolder.path !== i.path)
      this.#db.prepare("UPDATE items SET book = json_remove(book, '$.matchedFolder') WHERE id = ?").run(id);
    if (change.status === "have") i.lastSearch = null; // its results go below, so it would have to be searched for afresh
    this.#db
      .prepare("UPDATE items SET status = ?, path = ?, note = ?, lastSearch = ?, wantNarrator = ?, format = ?, size = ? WHERE id = ?")
      .run(i.status, i.path, i.note, i.lastSearch, i.wantNarrator, i.format, i.size, id);
    // Nobody chooses a version of a book that's here, and a big library's old results would take hundreds of megabytes.
    if (change.status === "have") this.clearReleases(id);
  }
  matchBook(id: number, book: Book) {
    this.together(() => {
      const item = this.item(id);
      if (item.status !== "have" || !item.path) throw new Error("Choose a book in the library");
      this.#notArriving(id);
      const other = this.findItem(item.kind, book, id);
      if (other) throw new Error(other.status === "have" ? "That book is already in the library" :
        other.status === "wanted" ? "That book is already on Wanted" : "That book is already on the list");

      const matched = { ...book, matchedFolder: this.#folderOf(item) };
      // Keep each request linked, even if the same reader also requested the corrected title.
      this.#db.prepare("UPDATE asks SET key = 'matched:' || id, book = ? WHERE itemId = ? AND status = 'approved'")
        .run(JSON.stringify(book), id);
      this.updateBook(id, matched);
      this.updateItem(id, { wantNarrator: item.kind === "audiobook" ? book.narrators[0] ?? null : null, lastSearch: null });
      // The old release no longer proves which edition is on disk.
      this.#db.prepare("DELETE FROM editions WHERE itemId = ?").run(id);
      this.clearReleases(id);
      this.matchRevision++;
      this.log("Matched " + item.title + " to " + book.title, id);
    });
  }

  /** Corrects a library book by hand. It's still the same recording, so everything else known about it stays. */
  editBook(id: number, change: Pick<Book, "title" | "authors" | "series" | "seriesNo">) {
    this.together(() => {
      const item = this.item(id);
      if (item.status !== "have" || !item.path) throw new Error("Choose a book in the library");
      this.#notArriving(id);
      const renamed = change.title !== item.title || JSON.stringify(change.authors) !== JSON.stringify(item.authors);
      const book: Book & Pick<Item, "matchedFolder" | "was"> = {
        ...this.#savedBook(id), ...change, was: this.#wasOf(item),
        seriesId: change.series === item.series ? item.seriesId : change.series && this.seriesIdOf(change.series, item.kind),
      };
      // The first lookup fills in blanks, but one left when changing the series or number is meant to be there.
      if ((!change.series || !change.seriesNo) && (change.series !== item.series || change.seriesNo !== item.seriesNo)) book.genres ??= [];
      // Its folder still has the old name. Requests keep the title they were made with, so they're still found by it.
      if (renamed) book.matchedFolder = this.#folderOf(item);
      this.updateBook(id, book);
      this.matchRevision++;
      this.log("Edited the details of " + change.title, id);
    });
  }
  /** Moves every book in one series to another, or to a new name. Gives the books it moved. */
  mergeSeries(from: string, into: string): Item[] {
    return this.together(() => {
      const moved = this.items().filter((i) => i.series === from);
      if (!moved.length) throw new Error("That series has no books any more");
      const ids = new Map([...new Set(moved.map((i) => i.kind))].map((kind) => [kind, this.seriesIdOf(into, kind)]));
      for (const item of moved) {
        const { id, kind, seriesId } = item;
        this.updateBook(id, { ...this.#savedBook(id), series: into, seriesId: ids.get(kind) ?? seriesId, was: this.#wasOf(item) } as Book);
        this.log(`Moved from the series ${from} to ${into}`, id);
      }
      this.matchRevision++;
      return moved;
    });
  }
  /** The catalogue's ID for a series, from a book that has it. The same kind comes first. */
  seriesIdOf(series: string, kind: Kind): string | null {
    const row = this.#db.prepare(`SELECT json_extract(book, '$.seriesId') AS seriesId FROM items
      WHERE json_extract(book, '$.series') = ? AND seriesId IS NOT NULL ORDER BY kind = ? DESC, id LIMIT 1`).get(series, kind);
    return row ? String(row.seriesId) : null;
  }
  /** As it was saved, so a book that was never looked up can still be told apart. */
  #savedBook(id: number): Book {
    return JSON.parse(String(this.#db.prepare("SELECT book FROM items WHERE id = ?").get(id)!.book));
  }
  /** The first name counts, as that's the catalogue's. */
  #wasOf({ was, title, subtitle, authors, series, seriesNo, seriesId }: Item): Item["was"] {
    return was ?? { title, subtitle, authors, series, seriesNo, seriesId };
  }
  #folderOf(item: Item) {
    return item.matchedFolder?.path === item.path ? item.matchedFolder : { path: item.path!, title: item.title, node: folderId(item.path!) };
  }
  /** Its files would be imported under the new title if the library copy went missing. */
  #notArriving(id: number) {
    if (this.downloads().some(d => d.itemId === id && d.status === "downloading" && !this.sent(d.hash)?.upgrade))
      throw new Error("This book is downloading. Wait for it to finish, or ignore the download in Activity");
  }

  updateBook(id: number, book: Book & Pick<Item, "was">): void {
    const same: any = this.#db.prepare("SELECT id FROM items WHERE key = ? AND kind = (SELECT kind FROM items WHERE id = ?) AND id != ?").get(bookKey(book), id, id);
    if (same) throw new Error("That book is already on the list");
    const item = this.item(id);
    this.#db.prepare("UPDATE items SET book = ?, key = ? WHERE id = ?").run(JSON.stringify(book), bookKey(book), id);
    const matching = (b: Book) => JSON.stringify([b.title, b.subtitle, b.authors, b.narrators, b.series, b.seriesNo]);
    if (item.status === "wanted" && matching(item) !== matching(book)) this.matchRevision++;
    this.joinWaiting(item.kind, book, id);
    if (book.was) this.joinWaiting(item.kind, book.was, id);
  }
  /** Takes a book off the list. Files and downloads aren't touched. */
  removeItem(id: number): void {
    this.matchRevision++;
    this.#db.prepare("DELETE FROM releases WHERE itemId = ?").run(id);
    // A finished import stays known. One still under way has no book now, and matches again if the book comes back.
    this.#db.prepare("UPDATE downloads SET itemId = NULL, note = NULL, status = CASE status WHEN 'imported' THEN status ELSE 'unmatched' END WHERE itemId = ?").run(id);
    this.#db.prepare("DELETE FROM items WHERE id = ?").run(id);
  }

  rules(): Rules {
    const row = this.#db.prepare("SELECT value FROM settings WHERE key = 'seeding'").get();
    return row ? JSON.parse(String(row.value)) : forever;
  }
  saveRules(settings: Rules) {
    this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('seeding', ?)").run(JSON.stringify(settings));
  }
  pendingRemoval() {
    return this.#db.prepare(`SELECT downloads.* FROM sent JOIN downloads USING (hash)
      WHERE status = 'imported' AND json_type(data, '$.receipt') = 'object'`).all() as unknown as Download[];
  }
  sent(hash: string): Sent | undefined {
    const row = this.#db.prepare("SELECT data FROM sent WHERE hash = ?").get(hash);
    return row && JSON.parse(String(row.data));
  }
  saveSent(hash: string, sent?: Sent) {
    if (sent) this.#db.prepare("INSERT OR REPLACE INTO sent VALUES (?, ?)").run(hash, JSON.stringify(sent));
    else this.#db.prepare("DELETE FROM sent WHERE hash = ?").run(hash);
  }

  edition(itemId: number) {
    return this.#db.prepare("SELECT title FROM editions WHERE itemId = ?").get(itemId)?.title as string | undefined;
  }
  rememberFiles(itemId: number, files: { from: string; source: string; name: string; destination: string }[], title: string) {
    this.#db.prepare("INSERT OR REPLACE INTO editions VALUES (?, ?)").run(itemId, title);
    this.#db.prepare("DELETE FROM imports WHERE itemId = ? AND source NOT LIKE 'opf %'").run(itemId);
    const save = this.#db.prepare("INSERT OR REPLACE INTO imports VALUES (?, ?, ?, ?)");
    for (const f of files) save.run(JSON.stringify([f.from, f.source]), itemId, f.name, f.destination);
  }
  blocks(): Block[] {
    return this.#db.prepare("SELECT * FROM blocked ORDER BY rowid DESC").all() as unknown as Block[];
  }
  block(b: Block) {
    this.#db.prepare("INSERT OR REPLACE INTO blocked VALUES (?, ?, ?, ?)").run(b.key, b.link, b.title, b.site);
  }
  unblock(key: string) {
    this.#db.prepare("DELETE FROM blocked WHERE key = ?").run(key);
  }
  tries(id: number) {
    return Number(this.#db.prepare("SELECT COUNT(*) AS n FROM tries WHERE itemId = ? AND at > ?").get(id, Date.now() - 86400000)!.n);
  }
  tried(id: number) {
    this.#db.prepare("DELETE FROM tries WHERE at <= ?").run(Date.now() - 86400000);
    this.#db.prepare("INSERT INTO tries VALUES (?, ?)").run(id, Date.now());
  }

  bin(): Entry[] {
    return this.#db.prepare("SELECT data FROM bin ORDER BY rowid DESC").all().map(r => JSON.parse(String(r.data)));
  }
  restoreBook(item: Item) {
    const { id, kind, path, status, format, size, note, wantNarrator, addedAt, lastSearch, ...book } = item;
    this.#db.prepare("INSERT INTO items (id, kind, key, book, status, path, wantNarrator, addedAt) VALUES (?, ?, ?, ?, 'have', ?, ?, ?)")
      .run(id, kind, bookKey(book), JSON.stringify(book), path, wantNarrator, addedAt);
    this.matchRevision++;
    return item;
  }
  recycle(entry: Entry) {
    this.#db.prepare("INSERT OR REPLACE INTO bin VALUES (?, ?)").run(entry.id, JSON.stringify(entry));
  }
  forgetEntry(id: string) {
    this.#db.prepare("DELETE FROM bin WHERE id = ?").run(id);
  }
  moves(): Move[] {
    const row = this.#db.prepare("SELECT value FROM settings WHERE key = 'moves'").get();
    return row ? JSON.parse(String(row.value)) : [];
  }
  saveMoves(moves?: Move[]) {
    if (moves) this.#db.prepare("INSERT INTO settings VALUES ('moves', ?)").run(JSON.stringify(moves));
    else this.#db.exec("DELETE FROM settings WHERE key = 'moves'");
  }
  /** Imports that haven't been recorded yet, by folder. */
  unfinished(): Unfinished[] {
    return this.#db.prepare("SELECT data FROM unfinished").all().map(r => JSON.parse(String(r.data)));
  }
  saveUnfinished(target: string, plan?: Unfinished) {
    if (plan) this.#db.prepare("INSERT OR REPLACE INTO unfinished VALUES (?, ?)").run(target, JSON.stringify(plan));
    else this.#db.prepare("DELETE FROM unfinished WHERE target = ?").run(target);
  }
  knownFile(itemId: number, name: string, destination: string) {
    return !!this.#db.prepare("SELECT 1 FROM imports WHERE itemId = ? AND name = ? AND destination = ?").get(itemId, name, destination);
  }
  /**
   * Notes a metadata.opf that Fablarr wrote, beside the files it imported. It's known wherever its folder goes. Two books'
   * files can have the same size and times on a disk that only keeps whole seconds, so each book has its own row.
   */
  rememberOpf(itemId: number, stamp: string, before: string | null) {
    this.#db.prepare("DELETE FROM imports WHERE source = ?").run(`opf ${before} ${itemId}`);
    this.#db.prepare("INSERT OR REPLACE INTO imports VALUES (?, ?, 'metadata.opf', ?)").run(`opf ${stamp} ${itemId}`, itemId, stamp);
  }
  wroteOpf(stamp: string) {
    return !!this.#db.prepare("SELECT 1 FROM imports WHERE source > ? AND source < ?").get(`opf ${stamp} `, `opf ${stamp}!`); // "!" comes after a space
  }
  opfPlan(): OpfPlan | undefined {
    const row = this.#db.prepare("SELECT value FROM settings WHERE key = 'opf'").get();
    return row && JSON.parse(String(row.value));
  }
  saveOpfPlan(plan?: OpfPlan) {
    if (plan) this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('opf', ?)").run(JSON.stringify(plan));
    else this.#db.exec("DELETE FROM settings WHERE key = 'opf'");
  }
  /** Whether another book has this folder, or one inside it. */
  sharesFolder(itemId: number, dir: string) {
    return !!this.#db.prepare("SELECT 1 FROM items WHERE id != ?1 AND (path = ?2 COLLATE NOCASE OR substr(path, 1, length(?2) + 1) COLLATE NOCASE = ?2 || '/') LIMIT 1")
      .get(itemId, dir);
  }
  pendingRename(): import("./rename.ts").Rename | undefined {
    const row = this.#db.prepare("SELECT value FROM settings WHERE key = 'rename'").get();
    return row && JSON.parse(String(row.value));
  }
  saveRename(plan?: import("./rename.ts").Rename) {
    if (plan) this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('rename', ?)").run(JSON.stringify(plan));
    else this.#db.exec("DELETE FROM settings WHERE key = 'rename'");
  }
  renameFiles(itemId: number, changes: { from: string; identity: string; to: string }[]) {
    const find = this.#db.prepare("SELECT source FROM imports WHERE itemId = ? AND destination = ? AND name = ?");
    const update = this.#db.prepare("UPDATE imports SET name = ? WHERE source = ?");
    const rows = changes.map(f => find.all(itemId, f.identity, f.from));
    rows.forEach((matches, i) => {
      for (const row of matches) update.run(changes[i]!.to, row.source!);
    });
  }
  importedFile(from: string, source: string) {
    return this.#db.prepare("SELECT path, name, destination FROM imports JOIN items ON items.id = imports.itemId WHERE source = ? AND status = 'have'")
      .get(JSON.stringify([from, source])) as { path: string; name: string; destination: string } | undefined;
  }

  downloads(): Download[] {
    return this.#db.prepare("SELECT * FROM downloads").all() as unknown as Download[];
  }
  download(hash: string): Download | null {
    return (this.#db.prepare("SELECT * FROM downloads WHERE hash = ?").get(hash) as unknown as Download) ?? null;
  }
  saveDownload(d: Download): void {
    this.#db
      .prepare(
        `INSERT INTO downloads (hash, kind, itemId, name, status, progress, note) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (hash) DO UPDATE SET kind = excluded.kind, itemId = excluded.itemId, name = excluded.name,
           status = excluded.status, progress = excluded.progress, note = excluded.note`,
      )
      .run(d.hash, d.kind, d.itemId, d.name, d.status, d.progress, d.note);
  }

  clearReleases(itemId: number) {
    this.#db.prepare("DELETE FROM releases WHERE itemId = ?").run(itemId);
  }
  setReleases(itemId: number, releases: (Release & Judgement)[]): StoredRelease[] {
    return this.together(() => {
      this.#db.prepare("DELETE FROM releases WHERE itemId = ?").run(itemId);
      const add = this.#db.prepare("INSERT INTO releases (itemId, data) VALUES (?, ?)");
      return releases.map((r) => ({ ...r, itemId, id: Number(add.run(itemId, JSON.stringify(r)).lastInsertRowid) }));
    });
  }
  /** Results from over 30 days ago go, and their books count as not searched yet. */
  forgetOldReleases(now = Date.now()): void {
    this.#db.prepare("UPDATE items SET lastSearch = NULL, note = CASE status WHEN 'wanted' THEN NULL ELSE note END WHERE lastSearch != -1 AND lastSearch < ?").run(now - 30 * 24 * 60 * 60 * 1000);
    this.#db.exec("DELETE FROM releases WHERE itemId IN (SELECT id FROM items WHERE lastSearch IS NULL)");
    // Series counts for books in the library are looked up again each month, so older ones came from past searches.
    this.#db.prepare("DELETE FROM series WHERE checkedAt < ?").run(now - 60 * 24 * 60 * 60 * 1000);
  }
  #release({ data, id, itemId }: any): StoredRelease {
    return { ...JSON.parse(data), id, itemId };
  }
  releases(itemId: number): StoredRelease[] {
    return this.#db.prepare("SELECT * FROM releases WHERE itemId = ? ORDER BY id").all(itemId).map((r) => this.#release(r));
  }
  /** How many saved results each book has to choose from. */
  choices(): Map<number, number> {
    const rows: any[] = this.#db.prepare("SELECT itemId, COUNT(*) AS n FROM releases WHERE json_extract(data, '$.verdict') != 'no' GROUP BY itemId").all();
    return new Map(rows.map((r) => [r.itemId, r.n]));
  }
  release(id: number): StoredRelease {
    const row = this.#db.prepare("SELECT * FROM releases WHERE id = ?").get(id);
    if (!row) throw new Error("Those search results are out of date. Search again");
    return this.#release(row);
  }

  #person(row: any): Person {
    return { ...row, admin: !!row.admin, allowed: !!row.allowed };
  }
  people(): Person[] {
    return this.#db.prepare("SELECT * FROM people ORDER BY name").all().map((r) => this.#person(r));
  }
  /** Notes who is asking, with their latest name and role. */
  seePerson(id: string, name: string, admin: boolean): Person {
    // Their page checks in every minute. Saving nothing new would make the owner's page fetch the whole list again.
    const known = this.#db.prepare("SELECT * FROM people WHERE id = ? AND name = ? AND admin = ?").get(id, name, Number(admin));
    if (known) return this.#person(known);
    const row = this.#db
      .prepare(`INSERT INTO people (id, name, admin, allowed) VALUES (?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, admin = excluded.admin RETURNING *`)
      .get(id, name, Number(admin), Number(this.askSettings().newPeople));
    return this.#person(row);
  }
  savePerson(id: string, allowed: boolean, max: number | null): void {
    this.#db.prepare("UPDATE people SET allowed = ?, max = ? WHERE id = ?").run(Number(allowed), max, id);
  }

  /** Everyone's requests or one person's, newest first. */
  asks(person: string | null = null, status: AskStatus | null = null): StoredAsk[] {
    const rows: any[] = this.#db
      .prepare(`SELECT asks.*, people.name, items.status AS itemStatus FROM asks
        JOIN people ON people.id = asks.person LEFT JOIN items ON items.id = asks.itemId
        WHERE (?1 IS NULL OR person = ?1) AND (?2 IS NULL OR asks.status = ?2) ORDER BY asks.id DESC`)
      .all(person, status);
    return rows.map((r) => {
      const book = JSON.parse(r.book);
      const key = r.key.startsWith("matched:") ? bookKey(book) : r.key;
      return { ...r, key, book, added: !!r.added, counts: !!r.counts, told: !!r.told };
    });
  }
  addAsk(a: Omit<StoredAsk, "id" | "name" | "reason" | "askedAt" | "itemStatus" | "told">): number {
    const result = this.#db
      .prepare("INSERT INTO asks (person, kind, key, book, itemId, status, added, counts, askedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(a.person, a.kind, a.key, JSON.stringify(a.book), a.itemId, a.status, Number(a.added), Number(a.counts), Date.now());
    return Number(result.lastInsertRowid);
  }
  updateAsk(ask: StoredAsk, change: Partial<Pick<StoredAsk, "status" | "itemId" | "reason" | "added" | "counts" | "told">>): void {
    const a = { ...ask, ...change };
    this.#db.prepare("UPDATE asks SET status = ?, itemId = ?, reason = ?, added = ?, counts = ?, told = ? WHERE id = ?")
      .run(a.status, a.itemId, a.reason, Number(a.added), Number(a.counts), Number(a.told), a.id);
  }
  removeAsk(id: number): void {
    this.#db.prepare("DELETE FROM asks WHERE id = ?").run(id);
  }

  /** Requests whose books have turned up since the last call, together for each book. */
  newlyReady(): StoredAsk[][] {
    const ready = "status = 'approved' AND told = 0 AND itemId IN (SELECT id FROM items WHERE status = 'have')";
    if (!this.#db.prepare(`SELECT 1 FROM asks WHERE ${ready} LIMIT 1`).get()) return [];
    const asks = this.asks(null, "approved").filter((a) => !a.told && a.itemStatus === "have").reverse();
    this.#db.exec(`UPDATE asks SET told = 1 WHERE ${ready}`);
    return [...Map.groupBy(asks, (a) => a.itemId).values()];
  }

  /** Discord posts that haven't been sent yet. */
  addPost(body: string): void {
    this.#db.prepare("INSERT INTO posts (at, body) VALUES (?, ?)").run(Date.now(), body);
  }
  nextPost(): { id: number; body: string } | undefined {
    return this.#db.prepare("SELECT id, body FROM posts ORDER BY id LIMIT 1").get() as any;
  }
  removePost(id: number): void {
    this.#db.prepare("DELETE FROM posts WHERE id = ?").run(id);
  }
  forgetPosts(before = Infinity): void {
    this.#db.prepare("DELETE FROM posts WHERE at < ?").run(before);
  }

  /** How many books each series has, and when that was looked up. */
  series(): Map<string, { total: number; checkedAt: number }> {
    const rows: any[] = this.#db.prepare("SELECT * FROM series").all();
    return new Map(rows.map((r) => [r.id, r]));
  }
  saveSeries(id: string, total: number, now = Date.now()): void {
    this.#db.prepare("INSERT OR REPLACE INTO series VALUES (?, ?, ?)").run(id, total, now);
  }

  // Direct indexers have negative IDs so they can never be confused with Prowlarr's.
  direct(): Direct[] {
    return this.#db.prepare("SELECT * FROM indexers ORDER BY id").all().map(row => ({ ...JSON.parse(String(row.data)), id: -Number(row.id) }));
  }
  saveDirect(d: Direct, remove = false) {
    return this.together(() => {
      if (!d.id) return -Number(this.#db.prepare("INSERT INTO indexers (data) VALUES (?)").run(JSON.stringify(d)).lastInsertRowid);
      if (remove) this.#db.prepare("DELETE FROM indexers WHERE id = ?").run(-d.id);
      else this.#db.prepare("UPDATE indexers SET data = ? WHERE id = ?").run(JSON.stringify(d), -d.id);
      this.#db.prepare("DELETE FROM releases WHERE json_extract(data, '$.siteId') = ?").run(d.id);
      return d.id;
    });
  }

  connections(): Record<string, string> {
    const row = this.#db.prepare("SELECT value FROM settings WHERE key = 'connections'").get();
    return row ? JSON.parse(String(row.value)) : {};
  }
  #clearProwlarr() {
    this.#db.exec(`DELETE FROM releases WHERE json_extract(data, '$.siteId') > 0;
      UPDATE items SET lastSearch = NULL WHERE lastSearch != -1 AND NOT EXISTS
        (SELECT 1 FROM releases WHERE itemId = items.id)`);
  }
  /** Site numbers only have meaning on the Prowlarr server where they were chosen. */
  checkProwlarr(address: string): void {
    const last = this.#db.prepare("SELECT value FROM settings WHERE key = 'prowlarrAddress'").get();
    if (last?.value === address) return;
    if (last) {
      const saved = this.settings();
      this.saveSettings({ ...saved, siteIds: [], identities: {}, autoSearch: false });
      if (!saved.siteIds.length) this.#clearProwlarr();
    }
    this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('prowlarrAddress', ?)").run(address);
  }
  saveConnections(values: Record<string, string>, address: string): void {
    this.together(() => {
      this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('connections', ?)").run(JSON.stringify(values));
      this.checkProwlarr(address);
    });
  }

  passwordHash(): string {
    return String(this.#db.prepare("SELECT value FROM settings WHERE key = 'passwordHash'").get()?.value ?? "");
  }
  savePasswordHash(hash: string, first: boolean): void {
    const insert = first ? "INSERT" : "INSERT OR REPLACE";
    this.#db.prepare(`${insert} INTO settings VALUES ('passwordHash', ?)`).run(hash);
  }

  settings(): Settings {
    const row: any = this.#db.prepare("SELECT value FROM settings WHERE key = 'settings'").get();
    return { ...DEFAULTS, ...(row ? JSON.parse(row.value) : {}) };
  }
  /** Both starting a save and changing settings invalidate older attempts. */
  settingsSaves = 0;
  saveSettings(s: Settings): void {
    this.settingsSaves++;
    const previous = this.settings();
    const known = (x: Settings) => JSON.stringify([x.ignoreWords, x.preferWords]);
    if (known(previous) !== known(s)) this.matchRevision++;
    if (previous.siteIds.some(id => !s.siteIds.includes(id) || previous.identities && previous.identities[id] !== s.identities?.[id]))
      this.#clearProwlarr();
    this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('settings', ?)").run(JSON.stringify(s));
  }

  askSettings(): AskSettings {
    const row: any = this.#db.prepare("SELECT value FROM settings WHERE key = 'asks'").get();
    return { ...ASK_DEFAULTS, ...(row ? JSON.parse(row.value) : {}) };
  }
  saveAskSettings(s: AskSettings): void {
    this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('asks', ?)").run(JSON.stringify(s));
  }

  discord(): DiscordSettings {
    const row = this.#db.prepare("SELECT value FROM settings WHERE key = 'discord'").get();
    return row ? JSON.parse(String(row.value)) : DISCORD_DEFAULTS;
  }
  saveDiscord(s: DiscordSettings | null): void {
    if (s) this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('discord', ?)").run(JSON.stringify(s));
    else this.#db.exec("DELETE FROM settings WHERE key = 'discord'; DELETE FROM posts");
  }

  /** What other apps send to ask for books. Null until the owner makes one, and then none can. */
  requestKey(): string | null {
    const row: any = this.#db.prepare("SELECT value FROM settings WHERE key = 'requestKey'").get();
    return row?.value ?? null;
  }
  saveRequestKey(key: string | null): void {
    if (key) this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('requestKey', ?)").run(key);
    else this.#db.prepare("DELETE FROM settings WHERE key = 'requestKey'").run();
  }

  log(text: string, itemId?: number | null): void {
    this.#db.prepare("INSERT INTO history (at, text, itemId) VALUES (?, ?, ?)").run(Date.now(), text, itemId ?? null);
    this.#db.exec("DELETE FROM history WHERE id <= (SELECT MAX(id) FROM history) - 5000");
  }
  history(itemId?: number): { at: number; text: string }[] {
    return this.#db.prepare("SELECT at, text FROM history WHERE ?1 IS NULL OR itemId = ?1 ORDER BY id DESC LIMIT 50").all(itemId ?? null) as any;
  }
  close(): void {
    this.#db.close();
  }
}
