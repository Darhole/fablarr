// What the app does: add books, search, download, follow and import.
import { existsSync } from "node:fs";
import path from "node:path";
import { CATEGORY, Locked, type Config } from "./config.ts";
import { alreadyLinked, linkBook, NeedsAttention, scanLibrary, targetDir } from "./importer.ts";
import { bookKey, Lookup } from "./lookup.ts";
import { best, judge, rank } from "./match.ts";
import { Prowlarr } from "./prowlarr.ts";
import { QBit, type Torrent } from "./qbit.ts";
import { Store, type StoredRelease } from "./store.ts";
import { infoHash, magnetHash } from "./torrent.ts";
import type { Book, Item, Kind } from "./types.ts";

const KINDS: Kind[] = ["audiobook", "ebook"];
const DAY = 24 * 60 * 60 * 1000;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class App {
  readonly cfg: Config;
  readonly store: Store;
  readonly lookup: Lookup;
  readonly prowlarr: Prowlarr;
  readonly qbit: QBit;
  /** Last problem with each service, or null when it's fine. */
  readonly problems: { qbittorrent: string | null; prowlarr: string | null } = { qbittorrent: null, prowlarr: null };
  #queue: Promise<unknown> = Promise.resolve();
  #searchAfter = 0;

  constructor(cfg: Config) {
    this.cfg = cfg;
    this.store = new Store(cfg.dataDir);
    this.lookup = new Lookup(cfg);
    this.prowlarr = new Prowlarr(cfg.prowlarr, cfg.locked);
    this.qbit = new QBit(cfg.qbit, cfg.locked);
  }

  /** Runs jobs one at a time, so a click and the background check can't both grab or import a book. */
  #oneAtATime<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(job, job);
    this.#queue = run.catch(() => {});
    return run;
  }

  // Books

  add(kind: Kind, book: Book): Item {
    const known = this.store.findItem(kind, book);
    if (known) return known;
    const dir = targetDir(this.cfg.mediaDir, { ...book, kind });
    const have = existsSync(dir);
    const item = this.store.addItem(kind, book, have ? "have" : "wanted", have ? dir : null);
    this.store.log(have ? `${book.title} was already in the library` : `Added ${book.title} (${kind}) to the wanted list`);
    return item;
  }

  /** Brings the list in line with the library folders. */
  scan(): void {
    for (const kind of KINDS)
      for (const f of scanLibrary(this.cfg.mediaDir, kind)) {
        const known = this.store.findItem(kind, { title: f.title, authors: [f.author] });
        if (known) {
          if (known.status !== "have") this.store.updateItem(known.id, { status: "have", path: f.path, note: null });
          continue;
        }
        const book: Book = {
          title: f.title, subtitle: null, authors: [f.author], narrators: [], series: f.series, seriesNo: f.seriesNo,
          seriesId: null, year: null, cover: null, sourceId: "library",
        };
        this.store.addItem(kind, book, "have", f.path);
      }
    for (const item of this.store.items())
      if (item.status === "have" && item.path && !existsSync(item.path) && existsSync(path.join(this.cfg.mediaDir, "Downloads")))
        this.store.updateItem(item.id, { status: "attention", note: "Its library folder is gone" });
  }

  /** Finds the cover and details for one book that was already in the library. */
  async fillDetails(): Promise<void> {
    const item = this.store.items().find((i) => i.sourceId === "library");
    if (!item) return;
    const { id, kind: _k, status: _s, path: _p, note: _n, addedAt: _a, lastSearch: _l, wantNarrator: _w, ...book } = item;
    const match = (await this.lookup.find(`${item.title} ${item.authors[0]}`)).find((b) => bookKey(b) === bookKey(item));
    // Folder names stay in charge of the title, author and series.
    this.store.updateBook(id, match
      ? { ...match, title: book.title, authors: book.authors, series: book.series ?? match.series, seriesNo: book.seriesNo ?? match.seriesNo }
      : { ...book, sourceId: "library:no-details" });
  }

  // Searching

  search(itemId: number): Promise<StoredRelease[]> {
    return this.#oneAtATime(() => this.#search(this.store.item(itemId)));
  }

  async #search(item: Item): Promise<StoredRelease[]> {
    if (this.cfg.locked) throw new Locked();
    const { siteIds, ignoreWords } = this.store.settings();
    try {
      const found = await this.prowlarr.search(item, siteIds);
      this.problems.prowlarr = null;
      this.store.updateItem(item.id, { lastSearch: Date.now() });
      return this.store.setReleases(item.id, rank(found.map((r) => ({ ...r, ...judge(r.title, item, { ignoreWords }) }))));
    } catch (e) {
      if (siteIds.length) this.problems.prowlarr = message(e);
      throw e;
    }
  }

  grab(releaseId: number): Promise<void> {
    return this.#oneAtATime(() => this.#grab(this.store.release(releaseId)));
  }

  async #grab(release: StoredRelease): Promise<void> {
    if (this.cfg.locked) throw new Locked();
    const item = this.store.item(release.itemId);
    if (item.status === "have") throw new Error("This book is already in the library");
    if (item.status === "downloading") throw new Error("This book is already downloading");
    if (!this.store.settings().siteIds.includes(release.siteId)) throw new Error("That site is switched off in Settings");

    const torrent = await this.prowlarr.fetchTorrent(release.url);
    const hash = "file" in torrent ? infoHash(torrent.file) : magnetHash(torrent.magnet);
    const category = CATEGORY[item.kind];
    const there = (await this.qbit.list(category)).some((t) => t.hashV1 === hash);
    if (!there) await this.qbit.add(torrent, category, path.posix.join(this.cfg.qbitMediaDir, "Downloads", category));
    this.store.saveDownload({ hash, kind: item.kind, itemId: item.id, name: release.title, status: "downloading", progress: 0, note: null });
    this.store.updateItem(item.id, { status: "downloading", note: null });
    this.store.log(`Downloading ${item.title} from ${release.site}`);
  }

  /** Searches for one wanted book and downloads it if there's a clear match. */
  searchAndGrab(itemId: number): Promise<boolean> {
    return this.#oneAtATime(async () => {
      const item = this.store.item(itemId);
      const releases = await this.#search(item);
      const pick = best(releases);
      if (pick) {
        await this.#grab(pick);
        return true;
      }
      const maybe = releases.filter((r) => r.verdict === "unsure").length;
      this.store.updateItem(itemId, { note: maybe ? `${maybe} possible ${maybe === 1 ? "match needs" : "matches need"} your choice` : "Nothing found yet" });
      return false;
    });
  }

  /** At most one automatic search per call, and one a day for each book. */
  async autoSearch(now = Date.now()): Promise<void> {
    const { autoSearch, siteIds } = this.store.settings();
    if (this.cfg.locked || !autoSearch || !siteIds.length || now < this.#searchAfter) return;
    const next = this.store
      .items()
      .filter((i) => i.status === "wanted" && (i.lastSearch ?? 0) < now - DAY)
      .sort((a, b) => (a.lastSearch ?? 0) - (b.lastSearch ?? 0))[0];
    if (!next) return;
    try {
      await this.searchAndGrab(next.id);
    } catch (e) {
      this.#searchAfter = now + 60 * 60 * 1000;
      this.store.log(`Automatic search paused for an hour: ${message(e)}`);
    }
  }

  // Downloads

  /** Reads qBittorrent, matches new torrents to wanted books and imports finished ones. */
  checkDownloads(): Promise<void> {
    return this.#oneAtATime(async () => {
      try {
        for (const kind of KINDS) {
          const torrents = await this.qbit.list(CATEGORY[kind]);
          for (const t of torrents) await this.#follow(kind, t);
          const present = new Set(torrents.map((t) => t.hashV1));
          for (const d of this.store.downloads())
            if (d.kind === kind && d.status === "downloading" && !present.has(d.hash))
              this.#needsAttention(d.hash, "It's no longer in qBittorrent");
        }
        this.problems.qbittorrent = null;
      } catch (e) {
        this.problems.qbittorrent = message(e);
      }
    });
  }

  async #follow(kind: Kind, t: Torrent): Promise<void> {
    let d = this.store.download(t.hashV1);
    if (!d || d.status === "unmatched") {
      // Added by hand in qBittorrent, or from before this app. Tried again each time, as the book may be added later.
      const files = t.done ? await this.qbit.files(t.hash) : [];
      const old = t.done && alreadyLinked(kind, t.savePath, files, this.cfg);
      const { ignoreWords } = this.store.settings();
      const fits = this.store
        .items()
        .filter((i) => i.kind === kind && i.status === "wanted" && judge(t.name, i, { ignoreWords, anyFormat: true }).verdict === "match");
      const item = !old && fits.length === 1 ? fits[0]! : null;
      d = {
        hash: t.hashV1, kind, itemId: item?.id ?? null, name: t.name, progress: t.progress, note: null,
        status: old ? "imported" : item ? "downloading" : "unmatched",
      };
      this.store.saveDownload(d);
      if (item) this.store.updateItem(item.id, { status: "downloading", note: null });
    }
    if (d.status !== "downloading" && d.status !== "unmatched") return;
    if (d.progress !== t.progress || d.note !== t.problem) {
      d = { ...d, progress: t.progress, note: t.problem };
      this.store.saveDownload(d);
    }
    if (d.status === "downloading" && d.itemId && t.done) await this.#import(d.hash, t, false);
  }

  async #import(hash: string, t: Torrent, confirmed: boolean): Promise<void> {
    const d = this.store.download(hash)!;
    const item = this.store.item(d.itemId!);
    try {
      const target = linkBook(item, t.savePath, await this.qbit.files(t.hash), this.cfg, confirmed);
      this.store.saveDownload({ ...d, status: "imported", progress: 1, note: null });
      this.store.updateItem(item.id, { status: "have", path: target, note: null });
      this.store.log(`${item.title} is in the library`);
    } catch (e) {
      const text = e instanceof NeedsAttention ? e.message : `Couldn't import it: ${message(e)}`;
      this.#needsAttention(hash, text);
    }
  }

  #needsAttention(hash: string, note: string): void {
    const d = this.store.download(hash)!;
    this.store.saveDownload({ ...d, status: "attention", note });
    if (d.itemId) this.store.updateItem(d.itemId, { status: "attention", note });
    this.store.log(`${d.name}: ${note}`);
  }

  /** A person says which book a download is, or confirms that it's one book. */
  assign(hash: string, itemId: number): Promise<void> {
    return this.#oneAtATime(async () => {
      const d = this.store.download(hash);
      if (!d || d.status === "imported") throw new Error("That download can't be changed");
      const item = this.store.item(itemId);
      if (item.kind !== d.kind) throw new Error(`That's an ${item.kind}, and the download is an ${d.kind}`);
      if (item.status === "have") throw new Error("This book is already in the library");
      if (d.itemId && d.itemId !== itemId) this.store.updateItem(d.itemId, { status: "wanted", note: null });
      this.store.saveDownload({ ...d, itemId, status: "downloading", note: null });
      this.store.updateItem(itemId, { status: "downloading", note: null });
      const t = (await this.qbit.list(CATEGORY[d.kind])).find((x) => x.hashV1 === hash);
      if (t?.done) await this.#import(hash, t, true);
    });
  }

  /** Stops following a download. It stays in qBittorrent and keeps seeding. */
  ignore(hash: string): void {
    const d = this.store.download(hash);
    if (!d || d.status === "imported") throw new Error("That download can't be changed");
    this.store.saveDownload({ ...d, status: "ignored", itemId: null, note: null });
    if (d.itemId) this.store.updateItem(d.itemId, { status: "wanted", note: null });
  }
}
