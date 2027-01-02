import { recoverArchives } from "./zip.ts";
import { recoverImports } from "./unfinished.ts";
import { finishOpf, saveOpf } from "./opf.ts";
import { downloadFiles } from "./archives.ts";
import { clientJoin, clientKey, reportedPath, windows } from "./client-path.ts";
import { attempt, blocked, blockedNote, retryLimit } from "./failures.ts";
import { improvement, upgradable } from "./upgrades.ts";
import { binFolder, expire, missingEntry, ownBook, recoverMoves, recycle, restore } from "./recycle.ts";
import { cleanup, separate } from "./cleanup.ts";
import { randomUUID } from "node:crypto";
import { forever, rules, type Sent } from "./seeding.ts";
import { recoverRename, renameBook } from "./rename.ts";
import { Connections, type Service } from "./connections.ts";
import { Discord } from "./discord.ts";
import { Password } from "./password.ts";
// What the app does: add books, search, download, follow and import.
import path from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { folders, layout, folderProblem, kinds as KINDS, type Layout } from "./media.ts";
import { Locked, type Config } from "./config.ts";
import { AlreadyOwned, ownerMessage as message, publicMessage } from "./errors.ts";
import { alreadyLinked, bookFacts, folderId, groupFiles, holdsBook, isBook, importBook, NeedsAttention, onlyChosen, planFiles, scanLibrary, targetDir, type Group } from "./importer.ts";
import { bookKey, Lookup } from "./lookup.ts";
import { formatOrder, BOX_SET_REASON, clearMatches, judge, rank } from "./match.ts";
import { Indexers, type Direct } from "./indexers.ts";
import { Prowlarr, searchTerms, type Site } from "./prowlarr.ts";
import { checkNzb, finishedFiles, usenet } from "./usenet.ts";
import { client, type Client } from "./clients.ts";
import type { Torrent } from "./download.ts";
import { Store, type StoredRelease } from "./store.ts";
import { infoHash, magnetHash } from "./torrent.ts";
import type { Book, Download, Item, Kind, Release } from "./types.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const INTERRUPTED = "Fablarr couldn't finish recovering an interrupted import, move or rename. Check that Downloads, the library and the recycle bin are there, then restart Fablarr";
const GONE = "It's no longer in the download client";
const missing = (d: Download) => d.status === "attention" && (d.note === GONE || d.note === "It's no longer in qBittorrent");

/** The download belongs to another book, or was ignored. */
class UsedBefore extends Error {}
/** The indexer didn't hand over the torrent or NZB, so nothing was sent to the download client. */
class NoFile extends Error {}

/** Just what describes the book, without where the app is up to with it. */
function bookOf(item: Item): Book {
  const { id: _i, kind: _k, status: _s, path: _p, note: _n, addedAt: _a, lastSearch: _l, wantNarrator: _w, format: _f, size: _z, ...book } = item;
  return book;
}

function checkStillNeeded(item: Item): void {
  if (item.status === "have") throw new Error("This book is already in the library");
  if (item.status === "downloading") throw new Error("This book is already downloading");
}

export class App {
  readonly password: Password;
  readonly cfg: Config;
  readonly store: Store;
  readonly connections: Connections;
  readonly discord: Discord;
  lookup: Lookup;
  prowlarr: Prowlarr;
  indexers = new Indexers();
  downloader: Client;
  folders: string | null = null;
  categories: string | null = null;
  /** Last problem with each service, or null when it's fine. */
  readonly problems: { bin?: string | null; details?: string | null; cleanup?: string | null; usenet?: string | null; qbittorrent: string | null; prowlarr: string | null } = { qbittorrent: null, prowlarr: null };
  #queue: Promise<unknown> = Promise.resolve();
  #searchAfter = 0;
  #timers = new Map<string, { elapsed: number; activeAt?: number }>();
  #unmatched = new Map<string, { signature: string; until: number; revision: number }>();
  /** When to look up a book's details again after it failed. */
  #detailsAfter = new Map<number, number>();
  /** Books whose details couldn't be saved, and why. */
  #unsaved = new Map<number, string>();
  /** How saving every book's details is going, or went. `left` lists some of those left alone. */
  details: { running: boolean; total: number; done: number; saved: number; failed: number; alone: number; left: { title: string; reason: string }[] } | null = null;
  #seriesAfter = new Map<string, number>();

  constructor(cfg: Config) {
    this.cfg = cfg;
    this.store = new Store(cfg.dataDir);
    this.connections = new Connections(cfg, this.store);
    if (!this.connections.layoutProblem) {
      try { finishOpf(cfg, this.store); } catch { /* Perhaps the disk is away. The next save tries again. */ }
      recoverArchives(cfg);
      try { recoverMoves(cfg, this.store); recoverRename(cfg, this.store); recoverImports(cfg, this.store); }
      catch { this.connections.layoutProblem = INTERRUPTED; }
    }
    this.password = new Password(cfg, this.store);
    this.discord = new Discord(cfg.discordUrl, this.store);
    this.lookup = new Lookup(cfg);
    this.prowlarr = new Prowlarr(cfg.prowlarr, cfg.locked);
    this.downloader = client(cfg);
  }

  #ready() {
    if (this.connections.layoutProblem || this.store.moves().length) throw new Error(this.connections.layoutProblem ?? INTERRUPTED);
  }

  deleteBook(id: number, token?: string, wanted?: boolean) {
    return this.#oneAtATime(async () => {
      this.#ready();
      if (!this.cfg.layout?.deleteBooks) throw new Error("Deleting book files is off");
      const item = this.store.item(id);
      if (this.store.downloads().some(d => d.itemId === id && d.status === "downloading")) throw new Error("A download is in progress");
      if (token === undefined) return ownBook(this.cfg, this.store, item);
      if (typeof wanted !== "boolean") throw new Error("Choose whether to keep this book on Wanted");
      recycle(this.cfg, this.store, item, token, () => {
        if (wanted) this.store.updateItem(id, { status: "wanted", path: null, format: null, size: null, lastSearch: -1,
          note: "Automatic search paused. Find versions to resume" });
        else this.store.removeItem(id);
        this.store.log("Moved " + item.title + " to the recycle bin", id);
      });
    });
  }

  restore(id: string) {
    return this.#oneAtATime(async () => {
      this.#ready();
      restore(this.cfg, this.store, id);
    });
  }

  emptyBin(now = Date.now()) {
    return this.#oneAtATime(async () => {
      this.#ready();
      try {
        if (this.cfg.layout?.deleteBooks || KINDS.some(k => this.cfg.layout?.[k].upgrade)) expire(this.cfg, this.store, now);
        this.problems.bin = null;
      } catch (e) {
        this.problems.bin = "Could not safely empty the recycle bin. " + message(e);
        throw e;
      }
    });
  }

  rename(books: { id: number; token?: string }[]) {
    return this.#oneAtATime(async () => {
      this.#ready();
      if (!Array.isArray(books) || !books.length || books.length > 100) throw new Error("Choose 1 to 100 books");
      return books.map(({ id, token }) => {
        try { return renameBook(this.cfg, this.store, id, token); }
        catch (e) {
          if (this.store.pendingRename()) this.folders = this.connections.layoutProblem = INTERRUPTED;
          return { id, error: message(e) };
        }
      });
    });
  }

  saveRules(data: Parameters<typeof rules>[0]) {
    return this.#oneAtATime(async () => this.store.saveRules(rules(data, this.cfg.client)));
  }

  saveLayout(data: Layout) {
    return this.#oneAtATime(async () => {
      if (this.store.moves().length) throw new Error(INTERRUPTED);
      const next = { ...this.cfg, layout: layout(this.cfg, data) };
      for (const entry of this.store.bin()) {
        if (path.dirname(entry.file) === folders(next, entry.item.kind).bin) continue;
        if (missingEntry(this.cfg, entry)) this.store.forgetEntry(entry.id);
        else throw new Error("Restore or expire " + entry.item.title + " before changing that bin");
      }
      for (const kind of KINDS) {
        if (data[kind]?.bin && (data[kind].upgrade || data[kind].bin !== this.cfg.layout?.[kind].bin)) {
          binFolder(next, kind);
        }
      }
      if (this.store.pendingRename()) throw new Error("Restore the library and restart to finish undoing a rename");
      this.connections.saveLayout(this.cfg, data);
      if (!this.cfg.layout?.saveDetails) this.#showUnsaved(true);
      this.#unmatched.clear();
      recoverImports(this.cfg, this.store); // skipped at startup if the paths had changed
      this.scan();
    });
  }

  saveConnection(service: Service, data: Record<string, string>) {
    return this.#oneAtATime(async () => {
      this.connections.save(this.cfg, service, data);
      if (service === "hardcover") this.lookup = new Lookup(this.cfg);
      if (service === "prowlarr") {
        this.prowlarr = new Prowlarr(this.cfg.prowlarr, this.cfg.locked);
        this.problems.prowlarr = null;
      }
      if (service === "usenet") this.problems.usenet = null;
      if (service === "qbit") {
        this.#unmatched.clear();
        this.downloader = client(this.cfg);
        this.problems.qbittorrent = this.categories = null;
      }
    });
  }

  // Details for other apps

  #showUnsaved(forget = false) {
    for (const id of this.#unsaved.keys()) if (forget || this.store.itemIfThere(id)?.status !== "have") this.#unsaved.delete(id);
    const [first, ...others] = this.#unsaved.values();
    this.problems.details = first ? first + (others.length ? ` (and ${others.length} more)` : "") +
      ". Once that's fixed, press Save details for all books in Settings > Media Management" : null;
  }

  /** Saves one book's metadata.opf if that's on. Never throws, as the book itself is fine. Run it in the queue. */
  async #saveDetails(id: number) {
    const item = this.store.itemIfThere(id);
    if (!this.cfg.layout?.saveDetails || item?.status !== "have") return null;
    try {
      this.#ready();
      const result = await saveOpf(this.cfg, this.store, item);
      this.#unsaved.delete(id);
      return result;
    } catch (e) {
      this.#unsaved.set(id, `Couldn't save ${item.title}. ${message(e)}`);
      return "failed";
    } finally {
      this.#showUnsaved();
    }
  }

  /** Saves every library book's details in the background. Each waits its turn, so other work can go in between. */
  saveAllDetails() {
    if (!this.cfg.layout?.saveDetails) throw new Error("Turn on saving book details and save Media Management first");
    if (this.details?.running) return;
    const ids = this.store.items("have").map(i => i.id);
    const now: NonNullable<App["details"]> = this.details = { running: true, total: ids.length, done: 0, saved: 0, failed: 0, alone: 0, left: [] };
    this.#showUnsaved(true);
    void (async () => {
      for (const id of ids) {
        const result = await this.#oneAtATime(() => this.#saveDetails(id));
        if (!this.cfg.layout?.saveDetails) break;
        now.done++;
        if (result === "saved" || result === "failed") now[result]++;
        else if (result && result !== "same") {
          now.alone++;
          if (now.left.length < 100) now.left.push({ title: this.store.itemIfThere(id)?.title ?? "", reason: result.left });
        }
        await new Promise(setImmediate); // lets the page be answered too
      }
    })().catch(e => console.error(publicMessage(e))).finally(() => { now.running = false; });
  }

  /** Runs jobs one at a time, so a click and the background check can't both grab or import a book. */
  #oneAtATime<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(job);
    this.#queue = run.catch(() => {});
    return run;
  }

  // Books

  add(kind: Kind, book: Book): Item {
    const known = this.store.findItem(kind, book);
    if (known) return known;
    const dir = targetDir(this.cfg, { ...book, kind });
    const have = !this.connections.layoutProblem && folders(this.cfg, kind).naming !== "custom" && holdsBook(dir, kind);
    const same = have && this.store.items().find((i) => i.path === dir);
    if (same && same.matchedFolder?.path === dir) throw new Error("Another book uses this folder. Rename it before adding this book");
    if (same) {
      this.store.joinWaiting(kind, book, same.id); // the same folder under a slightly different title
      return same;
    }
    const item = this.store.addItem(kind, book, have ? "have" : "wanted", have ? dir : null);
    this.store.log(have ? `${book.title} was already in the library` : `Added ${book.title} (${kind}) to the wanted list`, item.id);
    if (have) this.store.updateItem(item.id, bookFacts(dir, kind));
    return item;
  }

  /** Brings the list in line with the library folders. */
  scan(): void {
    if (this.store.moves().length) this.connections.layoutProblem = INTERRUPTED;
    this.folders = this.connections.layoutProblem ?? folderProblem(this.cfg);
    if (this.connections.layoutProblem || !KINDS.some(k => existsSync(folders(this.cfg, k).library))) return;
    this.store.together(() => this.#scan());
  }

  #scan(): void {
    const paths = new Set<string>();
    // A moved folder can still have its old name after a catalogue correction.
    const moved = new Map<string, Item>();
    const remember = (item: Item) => {
      const folder = item.matchedFolder;
      if (folder && (!item.path || item.path === folder.path)) moved.set(item.kind + folder.node, item);
    };
    for (const item of this.store.items("attention")) {
      const dir = item.note === "Its library folder is gone" ? item.path
        : item.note === "Outside the current library folder" ? item.matchedFolder?.path : null;
      if (!dir) continue;
      if (dir.startsWith(folders(this.cfg, item.kind).library + "/") && holdsBook(dir, item.kind))
        this.store.updateItem(item.id, { status: "have", path: dir, note: null });
      else remember(item);
    }
    for (const item of this.store.items("have")) {
      if (!item.path) continue;
      if (item.matchedFolder && !existsSync(item.path)) remember(item);
      if (item.path.startsWith(folders(this.cfg, item.kind).library + "/")) paths.add(item.path);
      else this.store.updateItem(item.id, { status: "attention", path: null, format: null, size: null, note: "Outside the current library folder" });
    }
    for (const kind of KINDS)
      for (const f of scanLibrary(this.cfg, kind, paths)) {
        if (paths.has(f.path)) continue;
        const previous = moved.size ? moved.get(kind + folderId(f.path)) : null;
        // A folder number can be used again, so a new name needs the same files too.
        const facts = previous?.size && previous.matchedFolder?.title !== f.title ? bookFacts(f.path, kind) : null;
        if (previous?.matchedFolder && (previous.matchedFolder.title === f.title || (facts && [facts.size, facts.all].includes(previous.size) && facts.format === previous.format))) {
          const book = { ...bookOf(previous), matchedFolder: { ...previous.matchedFolder, title: f.title, path: f.path } };
          this.store.updateBook(previous.id, book);
          this.store.updateItem(previous.id, { status: "have", path: f.path, note: null });
          continue;
        }
        const known = this.store.exactItem(kind, { title: f.title, authors: [f.author] });
        if (known) {
          if (known.status !== "have" || !known.path || !existsSync(known.path)) this.store.updateItem(known.id, { status: "have", path: f.path, note: null });
          continue;
        }
        const book = {
          title: f.title, subtitle: null, authors: [f.author], narrators: [], series: f.series, seriesNo: f.seriesNo,
          seriesId: null, year: null, cover: null, sourceId: "library", description: null, runtimeMin: null, publisher: null, language: null,
        };
        this.store.addItem(kind, book, "have", f.path);
      }
    // Without its disk, a library is missing or an empty mount point. Its books aren't gone.
    const here = new Set(KINDS.filter(k => {
      const { library, downloads } = folders(this.cfg, k);
      try { return existsSync(downloads) && readdirSync(library).length > 0; } catch { return false; }
    }));
    for (const item of this.store.items("have"))
      if (item.path && !existsSync(item.path) && here.has(item.kind))
        this.store.updateItem(item.id, { status: "attention", note: "Its library folder is gone" });
      else if (item.path && !item.format) this.store.updateItem(item.id, bookFacts(item.path, item.kind));
  }

  /** Looks up one book that has no details yet, or that's still missing its cover or description. */
  async fillDetails(now = Date.now()): Promise<void> {
    const next = this.store.missingDetails().find(({ id }) => (this.#detailsAfter.get(id) ?? 0) <= now);
    if (!next) return;
    const { bare } = next;
    const item = this.store.item(next.id);
    this.#detailsAfter.set(item.id, now + (bare ? HOUR : DAY));
    const book = bare ? await this.#findDetails(item) : await this.lookup.fillBlanks(bookOf(item));
    // It may have been changed or removed meanwhile.
    const current = this.store.itemIfThere(item.id);
    if (!current || JSON.stringify(bookOf(current)) !== JSON.stringify(bookOf(item))) return;
    this.store.updateBook(item.id, book);
    if (bare) this.#detailsAfter.delete(item.id); // so its blanks can be filled next
    if (JSON.stringify(book) !== JSON.stringify(bookOf(item))) await this.#oneAtATime(() => this.#saveDetails(item.id));
  }

  /** Counts the books in one series, and again each month as new ones come out. */
  async countSeries(now = Date.now()): Promise<void> {
    const known = this.store.series();
    const id = this.store.seriesIds().find((s) =>
      s && (known.get(s)?.checkedAt ?? 0) < now - 30 * DAY && (this.#seriesAfter.get(s) ?? 0) <= now);
    if (id) await this.#countOne(id, now);
  }

  async #countOne(id: string, now: number): Promise<void> {
    this.#seriesAfter.set(id, now + HOUR);
    // The highest whole number, so novellas such as 2.5 don't count and gaps don't matter.
    const numbers = (await this.lookup.series(id)).map((b) => Number(b.seriesNo)).filter(Number.isInteger);
    this.store.saveSeries(id, Math.max(0, ...numbers), now);
  }

  /** Adds how many books each result's series has. Counts a few new ones, but waits no longer than `wait` for them. */
  async withSeriesTotals<T extends Book>(books: T[], wait: number): Promise<(T & { seriesTotal: number | null })[]> {
    const now = Date.now();
    const known = this.store.series();
    const ids = new Set(books.filter((b) => b.seriesNo && b.seriesId).map((b) => b.seriesId!));
    const uncounted = [...ids].filter((id) => !known.has(id) && (this.#seriesAfter.get(id) ?? 0) <= now).slice(0, 8);
    if (uncounted.length && wait > 0) {
      const counted = Promise.allSettled(uncounted.map((id) => this.#countOne(id, now)));
      await Promise.race([counted, new Promise((r) => setTimeout(r, wait).unref())]);
    }
    const totals = this.store.series();
    return books.map((b) => ({ ...b, seriesTotal: totals.get(b.seriesId ?? "")?.total ?? null }));
  }

  async #findDetails(item: Item): Promise<Book> {
    const match = (await this.lookup.byId(item.sourceId).catch(() => null)) ??
      (await this.lookup.find(`${item.title} ${item.authors[0]}`)).find((b) => bookKey(b) === bookKey(item));
    if (!match) return bookOf(item);
    // Folder names, and anything corrected by hand, stay in charge of the title, author and series.
    const { title, authors, series, seriesNo, seriesId, matchedFolder, was } = item;
    // A series or number changed by hand stays as it is, blanks included.
    const byHand = was && (was.series !== series || was.seriesNo !== seriesNo);
    const place = byHand ? { series, seriesNo, seriesId: seriesId ?? (series && [was.series, match.series].includes(series) ? match.seriesId : null) }
      : { series: series ?? match.series, seriesNo: seriesNo ?? match.seriesNo, seriesId: seriesId ?? match.seriesId };
    return { ...match, title, authors, ...place, ...(matchedFolder && { matchedFolder }),
      ...(was && { was: { title: match.title, subtitle: match.subtitle, authors: match.authors, series: match.series, seriesNo: match.seriesNo, seriesId: match.seriesId } }) };
  }

  // Searching

  async sites() {
    const server = this.prowlarr;
    const list = await server.sites();
    if (server !== this.prowlarr) throw new Error("Prowlarr changed. Reload Settings");
    const saved = this.store.settings();
    if (saved.siteIds.length && saved.identities === undefined) {
      // Older installs kept only the numbers. Bind them once, on the first successful read.
      const selected = list.filter(s => s.enabled && saved.siteIds.includes(s.id));
      this.store.saveSettings({ ...saved, siteIds: selected.map(s => s.id),
        identities: Object.fromEntries(selected.map(s => [s.id, s.identity])) });
    }
    return list;
  }

  async #approvedSites() {
    if (!this.store.settings().siteIds.length) return [];
    const current = await this.sites();
    const { siteIds, identities } = this.store.settings();
    if (siteIds.some(id => !current.some(site => site.id === id && site.enabled && site.identity === identities?.[id]))) {
      this.store.saveSettings({ ...this.store.settings(), siteIds: [], identities: {}, autoSearch: false });
      this.problems.prowlarr = "An indexer changed. Reload Settings and select indexers again";
      throw new Error(this.problems.prowlarr);
    }
    return current.filter(s => siteIds.includes(s.id));
  }

  search(itemId: number): Promise<StoredRelease[]> {
    return this.#oneAtATime(() => this.#search(this.store.item(itemId)));
  }

  checkDirect(d: Direct, testing = false) {
    if (this.cfg.locked) throw new Locked();
    if (!this.store.direct().some(x => x.id === d.id && x.version === d.version && (testing || x.enabled)))
      throw new Error("This indexer changed or was switched off");
  }

  async #search(item: Item, allowed = () => true): Promise<StoredRelease[]> {
    if (this.cfg.locked) throw new Locked();
    const { siteIds } = this.store.settings();
    const direct = this.store.direct().filter(d => d.enabled);
    const check = () => {
      if (!allowed()) throw new Error("Searching was switched off");
    };
    const jobs = direct.map(d => this.indexers.run(d.id, async warn => {
      const ready = () => { check(); this.checkDirect(d); };
      const results = await searchTerms(item, query => this.indexers.query(d, this.cfg.locked, ready, { kind: item.kind, query }), allowed, warn);
      ready();
      return results;
    }));
    // First searches start together and share one look at Prowlarr's list. Every later one looks again.
    let shared: Promise<Site[]> | undefined;
    const identities = new Map<number, string>();
    for (const id of siteIds) jobs.push(this.indexers.run(id, async warn => {
      let source: Site | undefined, first = true;
      const results = await this.prowlarr.search(item, async () => {
        check();
        const sites = await (first ? (shared ??= this.#approvedSites()) : this.#approvedSites());
        first = false;
        check();
        const saved = this.store.settings();
        source = sites.find(x => x.id === id && saved.siteIds.includes(id) && x.identity === saved.identities?.[id]);
        if (!source) throw new Error("No indexers are switched on in Settings");
        identities.set(id, source.identity);
        return [id];
      }, allowed, warn);
      return results.filter(r => r.protocol === source?.protocol)
        .map(r => ({ ...r, priority: source?.priority, minimum: source?.minimum }));
    }));
    if (!jobs.length) throw new Error("No indexers are switched on in Settings");
    const answers = await Promise.allSettled(jobs);
    const found = answers.flatMap(a => a.status === "fulfilled" ? a.value : []);
    const failure = answers.find(a => a.status === "rejected");
    if (failure && answers.every(a => a.status === "rejected")) throw failure.reason;
    item = this.store.item(item.id); // it may have been changed or removed meanwhile
    this.store.updateItem(item.id, { lastSearch: Date.now() });
    const current = this.store.settings();
    const enabled = this.store.direct().filter(d => d.enabled && direct.some(old => old.version === d.version));
    const unique = new Map<string, Release>();
    const blocks = this.store.blocks();
    for (const r of found) {
      if (r.siteId < 0 ? !enabled.some(d => d.id === r.siteId) :
          !current.siteIds.includes(r.siteId) || identities.get(r.siteId) !== current.identities?.[r.siteId]) continue;
      // Each indexer's copy is kept, as another's may have no seeders or fail to download.
      const key = JSON.stringify([r.siteId, r.protocol ?? "torrent", r.title.toLowerCase(), r.size, blocked(r, blocks)]);
      const old = unique.get(key);
      if (!old || (r.seeders ?? 0) > (old.seeders ?? 0)) unique.set(key, r);
    }
    return this.#saveJudged(item, [...unique.values()]);
  }

  marked(releases: StoredRelease[]): StoredRelease[] {
    const blocks = this.store.blocks();
    return releases.map(r => blocked(r, blocks) ? { ...r, verdict: "no", reasons: [blockedNote] } : r);
  }

  #saveJudged(item: Item, releases: Release[]): StoredRelease[] {
    const saved = this.store.setReleases(item.id, this.#judged(item, releases));
    return rank(this.marked(saved), item, this.store.settings());
  }
  #judged<T extends Release>(item: Item, releases: T[]) {
    const settings = this.store.settings();
    return rank(releases.map((r) => ({ ...r, ...judge(r.title, item, { ...settings, ...r }) })), item, settings);
  }
  /** The saved results, judged by today's settings. */
  results(itemId: number): StoredRelease[] {
    const item = this.store.item(itemId);
    return rank(this.marked(this.#judged(item, this.store.releases(itemId))), item, this.store.settings());
  }

  // Changing what a book is

  #changeable(itemId: number): Item {
    const item = this.store.item(itemId);
    if (item.status === "have" || item.status === "downloading") throw new Error("This can't be changed once a book is downloading or in the library");
    return item;
  }

  /** Judges the saved results again after the book's details change. */
  #judgeAgain(itemId: number): void {
    this.#letGoOfMissing(itemId);
    this.#judgeSaved(itemId);
  }
  #judgeSaved(itemId: number): void {
    this.#saveJudged(this.store.item(itemId), this.store.releases(itemId).map(({ id: _i, itemId: _t, ...release }) => release));
  }

  /** A missing download was for the book as it was. If it comes back, it has to match like any other. */
  #letGoOfMissing(itemId: number): void {
    for (const d of this.store.downloads())
      if (d.itemId === itemId && missing(d)) {
        this.store.saveDownload({ ...d, itemId: null, status: "unmatched", note: null });
        this.#updateBookOf(d, { status: "wanted", note: null });
      }
  }

  matchBook(id: number, book: Book) {
    return this.#oneAtATime(async () => {
      this.store.matchBook(id, book);
      await this.#saveDetails(id);
    });
  }

  setNarrator(itemId: number, narrator: string | null): void {
    this.#changeable(itemId);
    this.store.updateItem(itemId, { wantNarrator: narrator });
    this.#judgeAgain(itemId);
  }

  async setDetails(itemId: number, change: Pick<Book, "title" | "authors" | "series" | "seriesNo">): Promise<void> {
    if (this.store.item(itemId).status === "have") return this.#oneAtATime(async () => {
      this.store.editBook(itemId, change);
      await this.#saveDetails(itemId);
    });
    const book = bookOf(this.#changeable(itemId));
    this.store.updateBook(itemId, {
      ...book, ...change,
      seriesId: change.series === book.series ? book.seriesId : change.series && this.store.seriesIdOf(change.series, this.store.item(itemId).kind),
      // A subtitle such as "Tides, Book 3" may be what was just corrected.
      subtitle: change.series === book.series && change.seriesNo === book.seriesNo ? book.subtitle : null,
    });
    this.#judgeAgain(itemId);
  }

  /** Moves a whole series, Wanted included, or its old name would come back with the next import. */
  mergeSeries(from: string, into: string): Promise<{ moved: number }> {
    if (from === into) throw new Error("Choose a different series");
    return this.#oneAtATime(async () => {
      const moved = this.store.mergeSeries(from, into);
      for (const { id, status } of moved)
        // It's the same book, so a missing download is still its own.
        if (status === "wanted" || status === "attention") this.#judgeSaved(id);
      for (const { id } of moved) await this.#saveDetails(id);
      return { moved: moved.length };
    });
  }

  /** Picks one recording. For an audiobook, its narrator then has to be named in a release. */
  setEdition(itemId: number, edition: Book): void {
    const item = this.#changeable(itemId);
    if (bookKey(edition) !== bookKey(item)) throw new Error("That's a different book");
    this.store.updateBook(itemId, { ...edition, series: item.series ?? edition.series, seriesNo: item.seriesNo ?? edition.seriesNo, seriesId: item.seriesId ?? edition.seriesId,
      ...(item.was && { was: { ...item.was, subtitle: edition.subtitle } }) } as Book);
    if (item.kind === "audiobook") this.store.updateItem(itemId, { wantNarrator: edition.narrators[0] ?? null });
    this.#judgeAgain(itemId);
  }

  grab(releaseId: number): Promise<void> {
    return this.#oneAtATime(() => this.#grab(this.store.release(releaseId)));
  }

  unavailable(r: Omit<Release, "url">) {
    if (r.protocol === "usenet") {
      if (r.password) return "Password-protected Usenet release";
      if (!this.cfg.usenet) return "Set up a Usenet client in Settings";
      const { retention, minimumAge } = this.store.settings();
      if (!r.published && (retention || minimumAge)) return "Unknown age. Check your Usenet limits";
      const age = Date.now() - (r.published ?? 0);
      if (retention && age > retention * DAY) return "Older than your Usenet retention";
      if (minimumAge && age < minimumAge * 60_000) return "Too new for your minimum age";
      return null;
    }
    return this.#torrentConfigured() ? null : "Set up a torrent client in Settings";
  }

  #torrentConfigured() {
    const { apiKey, username, password } = this.cfg.qbit;
    return Boolean(apiKey || username || (password && this.cfg.client === "Deluge"));
  }

  /** `allowed` is only given when the app chose the release itself. */
  async #grab(release: StoredRelease, allowed?: () => boolean, upgrade?: Sent["upgrade"]): Promise<void> {
    if (this.cfg.locked) throw new Locked();
    if (blocked(release, this.store.blocks())) throw new UsedBefore(blockedNote);
    const problem = this.unavailable(release);
    if (problem) throw new Error(problem);
    const item = this.store.item(release.itemId);
    if (!upgrade) checkStillNeeded(item);
    if (this.connections.layoutProblem) throw new Error(this.connections.layoutProblem);
    const retries = this.store.settings();
    const tracking = retries.retryTorrent || retries.retryUsenet || retries.stalledHours;
    if (tracking && this.store.tries(item.id) >= 3) throw new Error(retryLimit);
    const direct = this.store.direct().find(d => d.id === release.siteId);
    if (allowed && !allowed()) throw new Error("Searching was switched off");
    if (allowed && !this.#stillClear(release, !!upgrade)) throw new UsedBefore("It no longer matches your settings");
    // Claimed first, so the book can't be changed while the torrent is on its way.
    const settings = this.store.rules();
    if (release.protocol !== "usenet") rules(settings, this.cfg.client);
    if (!upgrade) this.store.updateItem(item.id, { status: "downloading", note: null });
    let sent: Sent | undefined;
    let hash = "";
    const newsKey = direct?.key ?? this.cfg.prowlarr.apiKey;
    try {
      const check = () => {
        if (this.cfg.locked) throw new Locked();
        this.#stillClaimed(item.id, !!upgrade);
        const reason = this.unavailable(release);
        if (reason) throw new Error(reason);
        if (direct) this.checkDirect(direct);
        this.store.release(release.id);
        if ((allowed && !allowed()) || (!direct && !this.store.settings().siteIds.includes(release.siteId))) throw new Error("Searching was switched off");
        if (allowed && !this.#stillClear(release, !!upgrade)) throw new UsedBefore("It no longer matches your settings");
      };
      const recheck = async () => {
        check();
        if (direct) return;
        if (!(await this.#approvedSites()).some(s => s.id === release.siteId))
          throw new Error("That indexer is switched off in Settings");
        check();
      };
      const data = await this.indexers.run(release.siteId, async () => {
        check();
        const data = await (direct ? this.indexers.request(direct, release.url, check, true) : this.prowlarr.fetchTorrent(release.url, recheck, release.site));
        // An indexer can answer with a login page instead of the file.
        if (release.protocol !== "usenet") hash = "file" in data ? infoHash(data.file) : magnetHash(data.magnet);
        else if ("file" in data) checkNzb(data.file, newsKey);
        else throw new Error("The indexer sent a magnet link, but this is a Usenet release");
        return data;
      }).catch((e) => {
        if (e instanceof UsedBefore) throw e;
        try {
          check();
        } catch {
          throw e; // the book or settings changed meanwhile, so no other release should be tried
        }
        throw new NoFile(message(e));
      });
      const { category, remote } = folders(this.cfg, item.kind);
      if (release.protocol === "usenet") {
        if (!("file" in data)) throw new Error("Expected an NZB file");
        hash = await usenet(this.cfg).add(data.file, category, release.title, recheck, newsKey);
        this.store.tried(item.id);
        sent = { client: this.cfg.usenet!.client, url: this.cfg.usenet!.url, tag: "", rules: settings };
      } else {
        if (this.store.blocks().some(b => b.key === hash)) throw new UsedBefore(blockedNote);
        const there = await this.#job(item.kind, hash);
        const used = this.store.download(hash);
        if (upgrade && (used || there)) throw new UsedBefore("Already in the client or used before");
        if (used && used.itemId !== item.id && (used.itemId || used.status === "imported")) {
          const title = used.itemId ? this.store.item(used.itemId).title : "another book";
          throw new UsedBefore(`That download is already used for ${title}. If it holds both books, choose this one's files in Activity`);
        }
        this.#stillClaimed(item.id, !!upgrade);
        if (allowed && used?.status === "ignored" && used.note !== blockedNote) throw new UsedBefore("You ignored that download");
        if (there) await recheck();
        else {
          const tag = settings.mode === "forever" ? "" : "fab-" + randomUUID();
          if (tag && this.downloader.all && (await this.downloader.all()).some(t => t.hashV1 === hash || t.hash === hash))
            throw new UsedBefore("That torrent is already in the client");
          await this.downloader.add(data, category, remote, recheck, settings === forever ? undefined : settings, tag);
          this.store.tried(item.id);
          if (!used) sent = { client: this.cfg.client!, url: this.cfg.qbit.url, tag, rules: settings };
        }
      }
      this.#stillClaimed(item.id, !!upgrade);
    } catch (e) {
      if (this.store.itemIfThere(item.id)?.status === "downloading") {
        if (release.protocol === "usenet" && allowed && !(e instanceof NoFile || e instanceof AlreadyOwned)) this.store.updateItem(item.id, { status: "attention", note: message(e) });
        else this.store.updateItem(item.id, { status: item.status, note: item.note });
      }
      throw e;
    }
    if (sent) sent.attempt = attempt(release, item.id, hash);
    if (sent && upgrade) sent.upgrade = upgrade;
    this.store.saveSent(hash, sent);
    this.store.saveDownload({ hash, kind: item.kind, itemId: item.id, name: release.title, status: "downloading", progress: 0, note: null });
    this.store.log(`Downloading ${item.title} from ${release.site}`, item.id);
  }

  /** Settings can change while a release is on its way, so one the app chose is judged again before it's sent. */
  #stillClear(release: StoredRelease, upgrade: boolean): boolean {
    const item = this.store.item(release.itemId);
    const settings = this.store.settings();
    const match = upgrade ? improvement(item, release.title, settings, release) : judge(release.title, item, { ...settings, ...release });
    return !!match && clearMatches([{ ...release, ...match }], item, settings).length > 0;
  }

  /** Stops if the book was removed or turned up in the library while waiting. */
  #stillClaimed(itemId: number, upgrade: boolean): void {
    if (this.store.item(itemId).status !== (upgrade ? "have" : "downloading")) throw new Error("This book changed while its download was being fetched");
  }

  /**
   * Downloads the first of these that works, best first, trying three at most. Once an indexer fails to hand over a
   * file, only other indexers are tried, as asking it again can get it paused for longer. If none works, it throws the
   * first failure.
   */
  async #grabFirst(picks: StoredRelease[], allowed: () => boolean, upgrade?: (pick: StoredRelease) => Sent["upgrade"]): Promise<boolean> {
    const failed = new Map<number, NoFile>();
    let tries = 0;
    for (const pick of picks) {
      if (failed.has(pick.siteId)) continue;
      if (!allowed()) return false;
      if (++tries > 3) break;
      try {
        await this.#grab(pick, allowed, upgrade?.(pick));
        return true;
      } catch (e) {
        if (e instanceof NoFile) failed.set(pick.siteId, e);
        else if (!(e instanceof UsedBefore)) throw e;
      }
    }
    for (const e of failed.values()) throw e;
    return false;
  }

  /**
   * Searches for one wanted book and downloads the best clear match. It never picks a download that was ignored or
   * used before, and tries the next one instead. `automaticAt` is the time of an automatic search, which has to still
   * be wanted when its turn comes.
   */
  searchAndGrab(itemId: number, automaticAt?: number): Promise<boolean> {
    return this.#oneAtATime(async () => {
      const enabled = () => automaticAt === undefined || this.store.settings().autoSearch;
      const item = this.store.item(itemId);
      const allowed = () => {
        if (automaticAt !== undefined) {
          const current = this.store.item(itemId);
          if (!current.seriesId || !current.seriesNo) return enabled();
          const owned = this.store.findItem(current.kind, current);
          if (owned?.status === "have" && owned.id !== itemId)
            throw new AlreadyOwned("You already have this as " + owned.title);
        }
        return enabled();
      };
      if (automaticAt !== undefined) {
        if (item.status !== "wanted" || item.lastSearch === -1 || (item.lastSearch ?? 0) >= automaticAt - DAY || !allowed()) return false;
      } else checkStillNeeded(item);

      const releases = await this.#search(item, enabled);
      const ignored = new Set(this.store.downloads().filter((d) => d.status === "ignored" && d.note !== blockedNote).map((d) => d.name));
      const matches = clearMatches(releases, item, this.store.settings()).filter(r => !this.unavailable(r));
      if (await this.#grabFirst(matches.filter((r) => !ignored.has(r.title)), allowed)) return true;
      if (!allowed()) return false;
      const maybe = releases.filter((r) => r.verdict !== "no").length;
      const choice = `${maybe} possible ${maybe === 1 ? "match needs" : "matches need"} your choice`;
      this.store.updateItem(itemId, { note: !maybe ? "Nothing found yet" : matches.length ? `The clear matches were ignored or used before. ${choice}` : choice });
      return false;
    }).catch(e => {
      if (!(e instanceof AlreadyOwned)) throw e;
      this.store.updateItem(itemId, { note: e.message, lastSearch: Date.now() });
      return false;
    });
  }

  upgrade(id: number, automaticAt?: number) {
    return this.#oneAtATime(async () => {
      this.#ready();
      const item = this.store.item(id);
      const allowed = () => automaticAt === undefined || this.store.settings().autoSearch;
      if (!allowed() || !upgradable(this.cfg, item, this.store)) throw new Error("This book isn't eligible for an upgrade");
      if (this.store.downloads().some(d => d.itemId === id && d.status === "downloading")) return false;
      if (automaticAt !== undefined && (item.lastSearch ?? 0) >= automaticAt - 7 * DAY) return false;
      const { token, known } = ownBook(this.cfg, this.store, item);
      if (!known) throw new Error("Fablarr can't tell which edition you have, so it won't replace it. It only knows for books it downloaded itself");
      if (bookFacts(item.path!, item.kind).format !== item.format) throw new Error("This book's files have changed since Fablarr added it, so it won't replace them");
      const releases = await this.#search(item, allowed);
      const blocks = this.store.blocks();
      const choices = releases.flatMap(r => {
        const match = improvement(item, r.title, this.store.settings(), r);
        return match && !blocked(r, blocks) && !this.unavailable(r) ? [{ ...r, ...match }] : [];
      });
      const order = formatOrder(item.kind, this.store.settings());
      const picks = clearMatches(choices, item, this.store.settings())
        .sort((a, b) => order.indexOf(a.format!) - order.indexOf(b.format!));
      return this.#grabFirst(picks, allowed, (pick) => ({ token, format: pick.format!, itemId: id }));
    });
  }

  /** Recheck the queue between books. Upgrades stay at one per tick. */
  async autoSearch(now = Date.now()): Promise<void> {
    const tried = new Set<number>();
    for (;;) {
      const { autoSearch, siteIds } = this.store.settings();
      if (this.connections.layoutProblem || this.cfg.locked || !autoSearch || now < this.#searchAfter) return;
      const sites = [...siteIds, ...this.store.direct().filter(d => d.enabled).map(d => d.id)];
      if (!sites.length) return;
      // Keep the old pace during partial outages so a paused site misses fewer books.
      if (tried.size && sites.some(id => this.indexers.problems[id])) return;
      const id = this.store.nextWanted(now - DAY, tried);
      if (id === undefined) break;
      tried.add(id);
      try {
        await this.searchAndGrab(id, now);
      } catch (e) {
        if (!this.store.itemIfThere(id)) continue;
        if (this.store.settings().autoSearch) this.#pauseSearch(e);
        return;
      }
      now = Math.max(now, Date.now());
    }
    if (tried.size || !KINDS.some(k => this.cfg.layout?.[k].upgrade)) return;
    const active = new Set(this.store.downloads().filter(d => d.status === "downloading").map(d => d.itemId));
    const upgrade = this.store.items("have")
      .filter(i => !active.has(i.id) && upgradable(this.cfg, i, this.store) && (i.lastSearch ?? 0) < now - 7 * DAY)
      .sort((a, b) => (a.lastSearch ?? 0) - (b.lastSearch ?? 0))[0];
    if (!upgrade) return;
    try {
      await this.upgrade(upgrade.id, now);
    } catch (e) {
      if (!this.store.itemIfThere(upgrade.id)) return;
      this.store.updateItem(upgrade.id, { lastSearch: now });
      this.#pauseSearch(e);
    }
  }

  #pauseSearch(e: unknown): void {
    this.#searchAfter = Date.now() + HOUR;
    this.store.log(`Automatic search paused for an hour: ${message(e)}`);
  }

  // Downloads

  async #job(kind: Kind, hash: string): Promise<Torrent | undefined> {
    if (this.connections.layoutProblem) throw new Error(this.connections.layoutProblem);
    if (hash.startsWith("u")) return this.cfg.usenet ? (await usenet(this.cfg).jobs()).get(hash) : undefined;
    return (await this.downloader.list(folders(this.cfg, kind).category)).find((t) => t.hashV1 === hash);
  }

  async #torrentFiles(kind: Kind, t: Torrent) {
    const files = await this.downloader.files(t.hash);
    return windows(reportedPath(t.savePath, folders(this.cfg, kind).remote)) ? files.map(f => ({ ...f, name: f.name.replaceAll("\\", "/") })) : files;
  }

  async #files(kind: Kind, t: Torrent, chosen = false) {
    const files = t.hash.startsWith("u") ? finishedFiles(this.cfg, kind, t, chosen) : await this.#torrentFiles(kind, t);
    return downloadFiles(this.cfg, kind, this.downloader, t, files, this.store);
  }

  blockAndRetry(hash: string) {
    return this.#oneAtATime(async () => {
      const d = this.store.download(hash);
      if (!d || !["attention", "downloading"].includes(d.status)) throw new Error("Choose an active or failed download");
      await this.#block(d, true);
    });
  }

  async #block(d: Download, manual: boolean) {
    const sent = this.store.sent(d.hash);
    const settings = this.store.settings();
    const enabled = d.hash.startsWith("u") ? settings.retryUsenet : settings.retryTorrent || settings.stalledHours;
    if (!enabled || !d.itemId || sent?.attempt?.itemId !== d.itemId)
      throw new Error("Fablarr can only block a download it sent for this book. That also has to be turned on under Settings > Searching");
    const id = d.itemId;
    const item = this.store.item(id);
    const upgrading = !!sent.upgrade;
    const allowed = () => {
      const s = this.store.settings();
      return (manual || s.autoSearch) && !!(d.hash.startsWith("u") ? s.retryUsenet : s.retryTorrent || s.stalledHours);
    };
    const limit = this.store.tries(id) >= 3;
    const other = this.store.downloads().some(x => x.itemId === id && x.hash !== d.hash && x.status === "downloading");
    const note = limit ? retryLimit : "Download blocked. Choose another version";
    this.store.together(() => {
      this.store.block(sent.attempt!);
      this.store.saveDownload({ ...d, status: limit || (!manual && !settings.autoSearch) ? "attention" : "ignored", note: limit ? retryLimit : blockedNote });
      if (!other && item.status !== "have") this.store.updateItem(id, { status: "attention", note });
      this.store.log(d.name + " · " + note, id);
    });
    if ((upgrading && !manual) || limit || this.cfg.locked || !allowed() || this.connections.layoutProblem) return;
    if (upgrading ? !upgradable(this.cfg, item, this.store) : item.status === "have") return;
    if (other) return;
    const ignored = new Set(this.store.downloads().filter(x => x.status === "ignored" && x.note !== blockedNote).map(x => x.name));
    const tried = new Set<string>();
    const failed = new Map<number, NoFile>(); // as in #grabFirst, across the saved results and a new search
    const tryMatches = async (results: StoredRelease[]) => {
      const settings = this.store.settings();
      const blocks = this.store.blocks();
      const matches = results.flatMap(r => {
        if (blocked(r, blocks) || this.unavailable(r) || ignored.has(r.title) || tried.has(r.url)) return [];
        const match = upgrading ? improvement(item, r.title, settings, r) : judge(r.title, item, { ...settings, ...r });
        return match ? [{ ...r, ...match }] : [];
      });
      for (const pick of clearMatches(matches, item, settings)) {
        if (!allowed() || tried.size >= 3) break;
        if (failed.has(pick.siteId)) continue;
        tried.add(pick.url);
        try {
          const upgrade = upgrading ? { itemId: id, token: ownBook(this.cfg, this.store, item).token, format: pick.format! } : undefined;
          await this.#grab(pick, allowed, upgrade);
          return true;
        } catch (e) {
          if (e instanceof NoFile) failed.set(pick.siteId, e);
          else if (!(e instanceof UsedBefore)) throw e;
        }
      }
      return false;
    };
    try {
      if (await tryMatches(this.store.releases(id)) || !allowed()) return;
      if (tried.size < 3 && await tryMatches(await this.#search(item, allowed))) return;
      for (const e of failed.values()) throw e;
    } catch (e) {
      // What stopped it, then any files that couldn't be fetched before that.
      this.store.log("Retry stopped: " + [...new Set([e, ...failed.values()].map(message))].join(" · "), id);
    }
  }

  async #checkUsenet() {
    const active = this.store.downloads().filter(d => d.hash.startsWith("u") && d.status === "downloading");
    if (!active.length) return;
    if (!this.cfg.usenet) throw new Error("Reconnect the Usenet client to follow active downloads");
    const jobs = await usenet(this.cfg).jobs();
    for (const d of active) {
      const current = this.store.download(d.hash);
      if (current?.status !== "downloading" || current.itemId !== d.itemId) continue;
      const job = jobs.get(d.hash);
      if (job?.failed && this.store.settings().retryUsenet && this.store.sent(d.hash)?.attempt?.itemId === d.itemId) {
        await this.#block(d, false);
        if (!this.cfg.locked && this.cfg.usenet.client === "SABnzbd" && this.store.rules().usenet && job.history && !job.shared) {
          const api = usenet(this.cfg);
          let complete = false;
          const fresh = (await api.jobs((_, ok) => complete = ok)).get(d.hash);
          if (complete && fresh?.history && fresh.failed && !fresh.shared && fresh.jobId && !this.cfg.locked)
            await api.remove(fresh.jobId); // History only. Failed files were never verified.
        }
      } else if (!job || job.problem) this.#needsAttention(d.hash, job?.problem ?? "Job missing or renamed. Restore its original name and history in the Usenet client, then choose Match files in Review");
      else await this.#follow(d.kind, job);
    }
  }

  /** Reads the client, matches new torrents to wanted books and imports finished ones. */
  async checkDownloads(): Promise<void> {
    if (this.store.moves().length) this.connections.layoutProblem = INTERRUPTED;
    this.folders = this.connections.layoutProblem ?? folderProblem(this.cfg);
    if (this.connections.layoutProblem) return;
    return this.#oneAtATime(async () => {
      try {
        await this.#checkUsenet();
        this.problems.usenet = null;
      } catch (e) {
        this.problems.usenet = message(e);
      }
      try {
        await cleanup(this.cfg, this.store, this.downloader);
        this.problems.cleanup = null;
      } catch (e) {
        this.problems.cleanup = message(e);
      }
      if (!this.#torrentConfigured()) return;
      try {
        for (const [hash, entry] of this.#unmatched) if (entry.until <= Date.now()) this.#unmatched.delete(hash);
        const inventory = await this.downloader.inventory?.();
        const groups = [];
        for (const kind of KINDS) {
          const category = folders(this.cfg, kind).category;
          const torrents = inventory ? inventory(category) : await this.downloader.list(category);
          groups.push({ kind, torrents });
        }
        const before = this.store.downloads();
        const active = new Set(before.filter(d => d.status === "downloading").map(d => d.hash));
        for (const hash of this.#timers.keys()) if (!active.has(hash)) this.#timers.delete(hash);
        if (!this.store.settings().stalledHours) this.#timers.clear();
        const errors = groups.flatMap(g => g.torrents).filter(t => this.store.settings().retryTorrent && t.failed && active.has(t.hashV1) && this.store.sent(t.hashV1));
        const unsafe = errors.length > 1 || !!this.folders;
        for (const { kind, torrents } of groups) {
          for (const t of torrents) await this.#follow(kind, t, unsafe);
          const present = new Set(torrents.map((t) => t.hashV1));
          for (const d of before)
            if (d.kind === kind && d.status === "downloading" && !d.hash.startsWith("u") && !present.has(d.hash) && this.store.download(d.hash)?.status === "downloading")
              this.#needsAttention(d.hash, GONE);
        }
        this.problems.qbittorrent = unsafe && errors.length ? "Check the download disk and folders before retrying errored torrents" : null;
        const missing = await this.downloader.missingCategories(KINDS.map(k => folders(this.cfg, k).category));
        this.categories = missing.length ? "Add these categories in qBittorrent: " + missing.join(", ") : null;
      } catch (e) {
        this.#timers.clear();
        this.problems.qbittorrent = message(e);
      }
    });
  }

  async #follow(kind: Kind, t: Torrent, unsafe = false): Promise<void> {
    let d = this.store.download(t.hashV1);
    if (!d || d.status === "unmatched") {
      // Added by hand in the client, or from before this app. Retry after library changes or five minutes.
      const signature = JSON.stringify([kind, t.name, t.savePath, t.done]);
      const previous = this.#unmatched.get(t.hashV1);
      if (d && t.done && previous?.signature === signature && previous.until > Date.now()
          && previous.revision === this.store.matchRevision) return;
      const files = t.done ? await this.#torrentFiles(kind, t) : [];
      if (this.store.download(t.hashV1)?.status !== d?.status) return; // ignored or assigned while waiting
      const old = t.done && alreadyLinked(kind, t.savePath, files, this.cfg, this.store);
      const { ignoreWords, preferWords } = this.store.settings();
      const fits = this.store
        .items("wanted")
        .filter((i) => i.lastSearch !== -1 && i.kind === kind && judge(t.name, i, { ignoreWords, preferWords, anyFormat: true }).verdict === "match");
      const item = !old && fits.length === 1 && !this.store.blocks().some(b => b.key === t.hashV1) ? fits[0]! : null;
      const before = d;
      d = {
        hash: t.hashV1, kind, itemId: item?.id ?? null, name: t.name, progress: t.progress, note: null,
        status: old ? "imported" : item ? "downloading" : "unmatched",
      };
      if (!before || before.status !== d.status || before.kind !== kind || before.name !== t.name || before.progress !== t.progress)
        this.store.saveDownload(d);
      if (d.status === "unmatched" && t.done)
        this.#unmatched.set(t.hashV1, { signature, until: Date.now() + 300_000, revision: this.store.matchRevision });
      if (item) this.store.updateItem(item.id, { status: "downloading", note: null });
    }
    if (missing(d) && d.itemId && this.#decides(d.itemId, d.hash)) {
      d = { ...d, status: "downloading", note: null }; // it's back
      this.store.saveDownload(d);
      this.store.updateItem(d.itemId!, { status: "downloading", note: null });
    }
    if (d.status !== "downloading" && d.status !== "unmatched") return;
    if (d.status === "downloading" && !d.hash.startsWith("u") && !t.done) {
      const { retryTorrent, stalledHours } = this.store.settings();
      const sent = (retryTorrent || stalledHours) ? this.store.sent(d.hash) : undefined;
      if (sent?.attempt && sent.attempt.itemId === d.itemId && sent.url === this.cfg.qbit.url && sent.client === this.cfg.client) {
        const now = Date.now();
        const timer = this.#timers.get(d.hash);
        let elapsed = timer && d.progress === t.progress ? timer.elapsed : 0;
        if (t.active && timer?.activeAt !== undefined && d.progress === t.progress) elapsed += Math.max(0, now - timer.activeAt);
        if (unsafe || !stalledHours) this.#timers.delete(d.hash);
        else this.#timers.set(d.hash, { elapsed, activeAt: t.active ? now : undefined });
        if (!unsafe && ((retryTorrent && t.failed) || (stalledHours && t.active && elapsed >= stalledHours * HOUR)))
          return this.#block(d, false);
      }
    }
    if (d.progress !== t.progress || d.note !== t.problem) {
      d = { ...d, progress: t.progress, note: t.problem };
      this.store.saveDownload(d);
    }
    if (d.status === "downloading" && d.itemId && t.done) await this.#import(d.hash, t);
  }

  async #import(hash: string, t: Torrent, picked?: { files?: string[] }): Promise<string | null> {
    const initial = this.store.download(hash)!;
    const owner = initial.itemId;
    // It may be ignored or given to another book while waiting for the file list.
    const current = () => {
      const d = this.store.download(hash);
      return d?.status === "downloading" && d.itemId && d.itemId === owner ? { ...d, itemId: d.itemId } : null;
    };
    try {
      const { files: all, archived } = await this.#files(initial.kind, t, !!picked?.files);
      const savePath = hash.startsWith("u") ? folders(this.cfg, initial.kind).remote : t.savePath;
      const d = current();
      if (!d) return null;
      const item = this.store.item(d.itemId);
      const upgrade = this.store.sent(hash)?.upgrade;
      if (upgrade && (picked || !upgradable(this.cfg, item, this.store) || upgrade.itemId !== item.id ||
          improvement(item, d.name, this.store.settings())?.format !== upgrade.format)) throw new Error("Upgrade settings or edition changed");
      if (!upgrade && item.status === "have") {
        this.store.saveDownload({ ...d, itemId: null, status: "ignored", progress: 1, note: null });
        this.store.log(`${item.title} was already in the library, so its download was left alone`, item.id);
        return null;
      }
      const books = all.filter((f) => f.wanted && isBook(item.kind, f.name));
      if (!picked && books.length > 1 && judge(d.name, item).reasons.includes(BOX_SET_REASON))
        throw new NeedsAttention("This looks like a box set. Choose the files for this book");
      if (!picked && alreadyLinked(item.kind, savePath, all, this.cfg, this.store))
        throw new NeedsAttention("These files are already in the library, maybe as another book");
      const files = picked?.files ? onlyChosen(item.kind, all, picked.files) : all;
      const protocol = hash.startsWith("u") ? "usenet" : "torrent";
      if (!archived && protocol === "usenet" && this.cfg.layout?.usenet === "move") {
        const paths = files.map(f => clientJoin(savePath, f.name));
        if (t.shared || t.uncertain || paths.some(p => t.mayAlias?.(clientKey(p))) ||
            (this.#torrentConfigured() && !await separate(this.downloader, paths)))
          throw new NeedsAttention("Other jobs may share these files. Choose Copy before importing");
      }
      await importBook(item, savePath, files, this.cfg, !!picked, protocol, (target, made) => {
        if (!current()) throw new Error("The download changed during import");
        const latest = this.store.item(item.id);
        const recordImport = () => {
          this.store.saveDownload({ ...d, status: "imported", progress: 1, note: null });
          this.store.rememberFiles(item.id, made, d.name);
          this.store.saveUnfinished(target);
          const sent = this.store.sent(hash);
          if (!archived && sent && !sent.receipt && !picked && !t.shared && all.length === made.length)
            this.store.saveSent(hash, { ...sent, receipt: { itemId: item.id, path: t.savePath, files: made } });
          else if (sent?.receipt) this.store.saveSent(hash, { ...sent, receipt: undefined });
        };
        if (upgrade) {
          if (bookFacts(target, item.kind).format !== upgrade.format || improvement(latest, d.name, this.store.settings())?.format !== upgrade.format ||
              bookFacts(item.path!, item.kind).format !== item.format)
            throw new Error("The actual format or edition doesn't match this upgrade");
          recycle(this.cfg, this.store, latest, upgrade.token, () => {
            this.store.updateItem(item.id, { ...bookFacts(item.path!, item.kind), lastSearch: Date.now(), note: null });
            this.store.clearReleases(item.id);
            for (const d of this.store.downloads()) if (d.itemId === item.id && d.status === "imported") {
              const older = this.store.sent(d.hash);
              if (older?.receipt) this.store.saveSent(d.hash, { ...older, receipt: undefined });
            }
            recordImport();
            this.store.log("Upgraded " + item.title + " to " + upgrade.format.toUpperCase(), item.id);
          }, target);
          return item.path!;
        }
        if (latest.status === "have") throw new Error("The book changed during import");
        this.store.together(() => {
          this.store.updateItem(item.id, { status: "have", path: target, note: null, ...bookFacts(target, item.kind) });
          recordImport();
          this.store.log(`${item.title} is in the library`, item.id);
        });
      }, upgrade ? item.path! : undefined, this.store, archived);
      await this.#saveDetails(item.id);
      return null;
    } catch (e) {
      const problem = e instanceof NeedsAttention ? e.message : `Couldn't import it. ${message(e)}`;
      if (current()) this.#needsAttention(hash, problem);
      else if (this.store.download(hash)?.status === "imported") {
        this.store.log(`Imported, but couldn't remove every original from Downloads. ${message(e)}`, owner);
        await this.#saveDetails(owner!);
      }
      return problem;
    }
  }

  /** Whether a download still decides its book's status, rather than a copy that arrived another way. */
  #decides(itemId: number, hash: string): boolean {
    const other = this.store.downloads().some((d) => d.itemId === itemId && d.hash !== hash && d.status === "downloading");
    return !other && this.store.item(itemId).status !== "have";
  }

  #updateBookOf(d: Download, change: Pick<Item, "status" | "note">): void {
    if (d.itemId && this.#decides(d.itemId, d.hash)) this.store.updateItem(d.itemId, change);
  }

  #needsAttention(hash: string, note: string): void {
    const d = this.store.download(hash)!;
    this.store.saveDownload({ ...d, status: "attention", note });
    this.#updateBookOf(d, { status: "attention", note });
    this.store.log(`${d.name}: ${note}`, d.itemId);
  }

  /** What a download holds, as separate books. */
  async contents(hash: string): Promise<{ groups: Group[] }> {
    const d = this.store.download(hash);
    const t = d && (await this.#job(d.kind, hash));
    if (!t) throw new Error("That download isn't in the download client");
    return { groups: groupFiles(d.kind, (await this.#files(d.kind, t, true)).files, formatOrder(d.kind, this.store.settings())) };
  }

  /** A person says which book a download is, and which of its files if it holds several. */
  assign(hash: string, itemId: number, files?: string[]): Promise<void> {
    return this.#oneAtATime(async () => {
      const d = this.store.download(hash);
      // A box set can be used again for its other books.
      if (!d || (d.status === "imported" && !files)) throw new Error("That download can't be changed");
      const t = await this.#job(d.kind, hash);
      if (hash.startsWith("u") && (!t || t.problem)) throw new Error("Check this job in the Usenet client");
      if (files && !t?.done) throw new Error("Wait until the download finishes, then choose its files");
      if (t?.done) {
        const { files: all } = await this.#files(d.kind, t, !!files);
        planFiles(d.kind, files ? onlyChosen(d.kind, all, files) : all, true, formatOrder(d.kind, this.store.settings()));
      }
      // Everything is checked before anything changes.
      const item = this.store.item(itemId);
      if (item.kind !== d.kind) throw new Error(`That's an ${item.kind}, and the download is an ${d.kind}`);
      if (item.status === "have") throw new Error("This book is already in the library");
      const now = this.store.download(hash);
      if (now?.status !== d.status || now.itemId !== d.itemId) throw new Error("That download just changed. Try again");
      if (item.status === "downloading" && d.itemId !== itemId) throw new Error("This book is already downloading");
      if (d.status !== "imported" && d.itemId !== itemId) this.#updateBookOf(d, { status: "wanted", note: null });
      this.store.saveDownload({ ...d, itemId, status: "downloading", note: null });
      this.store.updateItem(itemId, { status: "downloading", note: null });
      const problem = t?.done ? await this.#import(hash, t, { files }) : null;
      if (problem) throw new Error(problem);
    });
  }

  /** Stops following a download. It stays in the client. */
  ignore(hash: string): void {
    const d = this.store.download(hash);
    if (!d || d.status === "imported") throw new Error("That download can't be changed");
    this.store.saveDownload({ ...d, status: "ignored", itemId: null, note: null });
    this.#updateBookOf(d, { status: "wanted", note: null });
  }
}
