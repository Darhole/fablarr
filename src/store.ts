// The app's own records, in one SQLite file.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bookKey } from "./lookup.ts";
import type { Book, Download, Item, Judgement, Kind, Release } from "./types.ts";

export interface Settings {
  /** Search for wanted books and download clear matches without asking. */
  autoSearch: boolean;
  /** Prowlarr sites this app may search. Starts empty. */
  siteIds: number[];
  /** Words in release titles that mean nothing, such as "freeleech". */
  ignoreWords: string[];
}
const DEFAULTS: Settings = { autoSearch: false, siteIds: [], ignoreWords: ["freeleech", "internal", "retail"] };

export type StoredRelease = Release & Judgement & { id: number; itemId: number };

export class Store {
  #db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.#db = new DatabaseSync(path.join(dataDir, "fablarr.db"));
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS items (
        id INTEGER PRIMARY KEY, kind TEXT NOT NULL, key TEXT NOT NULL, book TEXT NOT NULL,
        wantNarrator TEXT, status TEXT NOT NULL, path TEXT, note TEXT, addedAt INTEGER NOT NULL, lastSearch INTEGER,
        UNIQUE (kind, key));
      CREATE TABLE IF NOT EXISTS downloads (
        hash TEXT PRIMARY KEY, kind TEXT NOT NULL, itemId INTEGER, name TEXT NOT NULL,
        status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0, note TEXT);
      CREATE TABLE IF NOT EXISTS releases (id INTEGER PRIMARY KEY AUTOINCREMENT, itemId INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, text TEXT NOT NULL);
    `);
  }

  #item(row: any): Item {
    const { book, key: _key, ...rest } = row;
    return { ...JSON.parse(book), ...rest };
  }
  items(): Item[] {
    return this.#db.prepare("SELECT * FROM items ORDER BY id").all().map((r) => this.#item(r));
  }
  item(id: number): Item {
    const row = this.#db.prepare("SELECT * FROM items WHERE id = ?").get(id);
    if (!row) throw new Error("That book isn't on the list any more");
    return this.#item(row);
  }
  findItem(kind: Kind, book: { title: string; authors: string[] }): Item | null {
    const row = this.#db.prepare("SELECT * FROM items WHERE kind = ? AND key = ?").get(kind, bookKey(book));
    return row ? this.#item(row) : null;
  }
  addItem(kind: Kind, book: Book, status: "wanted" | "have", filePath: string | null, now = Date.now()): Item {
    const { lastInsertRowid } = this.#db
      .prepare("INSERT INTO items (kind, key, book, status, path, addedAt) VALUES (?, ?, ?, ?, ?, ?)")
      .run(kind, bookKey(book), JSON.stringify(book), status, filePath, now);
    return this.item(Number(lastInsertRowid));
  }
  updateItem(id: number, change: Partial<Pick<Item, "status" | "path" | "note" | "lastSearch" | "wantNarrator">>): void {
    const i = { ...this.item(id), ...change };
    this.#db
      .prepare("UPDATE items SET status = ?, path = ?, note = ?, lastSearch = ?, wantNarrator = ? WHERE id = ?")
      .run(i.status, i.path, i.note, i.lastSearch, i.wantNarrator, id);
  }
  updateBook(id: number, book: Book): void {
    this.#db.prepare("UPDATE items SET book = ? WHERE id = ?").run(JSON.stringify(book), id);
  }
  /** Takes a book off the list. Files and downloads aren't touched. */
  removeItem(id: number): void {
    this.#db.prepare("DELETE FROM releases WHERE itemId = ?").run(id);
    this.#db.prepare("UPDATE downloads SET itemId = NULL, status = 'ignored' WHERE itemId = ?").run(id);
    this.#db.prepare("DELETE FROM items WHERE id = ?").run(id);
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

  setReleases(itemId: number, releases: (Release & Judgement)[]): StoredRelease[] {
    this.#db.prepare("DELETE FROM releases WHERE itemId = ?").run(itemId);
    const add = this.#db.prepare("INSERT INTO releases (itemId, data) VALUES (?, ?)");
    return releases.map((r) => ({ ...r, itemId, id: Number(add.run(itemId, JSON.stringify(r)).lastInsertRowid) }));
  }
  release(id: number): StoredRelease {
    const row: any = this.#db.prepare("SELECT * FROM releases WHERE id = ?").get(id);
    if (!row) throw new Error("Those search results are out of date. Search again");
    return { ...JSON.parse(row.data), id: row.id, itemId: row.itemId };
  }

  settings(): Settings {
    const row: any = this.#db.prepare("SELECT value FROM settings WHERE key = 'settings'").get();
    return { ...DEFAULTS, ...(row ? JSON.parse(row.value) : {}) };
  }
  saveSettings(s: Settings): void {
    this.#db.prepare("INSERT OR REPLACE INTO settings VALUES ('settings', ?)").run(JSON.stringify(s));
  }

  log(text: string): void {
    this.#db.prepare("INSERT INTO history (at, text) VALUES (?, ?)").run(Date.now(), text);
    this.#db.exec("DELETE FROM history WHERE id <= (SELECT MAX(id) FROM history) - 500");
  }
  history(): { at: number; text: string }[] {
    return this.#db.prepare("SELECT at, text FROM history ORDER BY id DESC LIMIT 50").all() as any;
  }
  close(): void {
    this.#db.close();
  }
}
