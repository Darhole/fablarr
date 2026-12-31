// What the app does: add books, search, download, follow and import.
import { existsSync } from "node:fs";
import path from "node:path";
import { CATEGORY, Locked, type Config } from "./config.ts";
import { publicMessage as message } from "./errors.ts";
import { alreadyLinked, bookFacts, groupFiles, holdsBook, linkBook, NeedsAttention, onlyChosen, planFiles, scanLibrary, targetDir } from "./importer.ts";
import { bookKey, Lookup } from "./lookup.ts";
import { best, judge, rank } from "./match.ts";
import { Prowlarr } from "./prowlarr.ts";
import { QBit, type Torrent } from "./qbit.ts";
import { Store, type StoredRelease } from "./store.ts";
import { infoHash, magnetHash } from "./torrent.ts";
import type { Book, Item, Kind } from "./types.ts";

const KINDS: Kind[] = ["audiobook", "ebook"];
const DAY = 24 * 60 * 60 * 1000;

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
  /** When to look up a book's details again after it failed. */
  #detailsAfter = new Map<number, number>();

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
    const have = holdsBook(dir, kind);
    const item = this.store.addItem(kind, book, have ? "have" : "wanted", have ? dir : null);
    this.store.log(have ? `${book.title} was already in the library` : `Added ${book.title} (${kind}) to the wanted list`, item.id);
    if (have) this.store.updateItem(item.id, bookFacts(dir, kind));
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
        const book = {
          title: f.title, subtitle: null, authors: [f.author], narrators: [], series: f.series, seriesNo: f.seriesNo,
          seriesId: null, year: null, cover: null, sourceId: "library", description: null, runtimeMin: null, publisher: null, language: null,
        };
        this.store.addItem(kind, book, "have", f.path);
      }
    for (const item of this.store.items())
      if (item.status === "have" && item.path && !existsSync(item.path) && existsSync(path.join(this.cfg.mediaDir, "Downloads")))
        this.store.updateItem(item.id, { status: "attention", note: "Its library folder is gone" });
      else if (item.status === "have" && item.path && !item.format) this.store.updateItem(item.id, bookFacts(item.path, item.kind));
  }

  /** Looks up the cover and details for one book that doesn't have them. */
  async fillDetails(now = Date.now()): Promise<void> {
    const item = this.store.withoutDetails().find((i) => (this.#detailsAfter.get(i.id) ?? 0) <= now);
    if (!item) return;
    this.#detailsAfter.set(item.id, now + 60 * 60 * 1000);
    const { id, kind: _k, status: _s, path: _p, note: _n, addedAt: _a, lastSearch: _l, wantNarrator: _w, format: _f, size: _z, ...book } = item;
    const match = (await this.lookup.byId(item.sourceId).catch(() => null)) ?? (await this.lookup.find(`${item.title} ${item.authors[0]}`)).find((b) => bookKey(b) === bookKey(item));
    // It may have been changed or removed meanwhile.
    const current = this.store.withoutDetails().find((i) => i.id === id);
    if (!current || bookKey(current) !== bookKey(item)) return;
    // Folder names stay in charge of the title, author and series.
    this.store.updateBook(id, match
      ? { ...match, title: book.title, authors: book.authors, series: book.series ?? match.series, seriesNo: book.seriesNo ?? match.seriesNo }
      : book);
  }

  // Searching

  search(itemId: number): Promise<StoredRelease[]> {
    return this.#oneAtATime(() => this.#search(this.store.item(itemId)));
  }

  async #search(item: Item): Promise<StoredRelease[]> {
    if (this.cfg.locked) throw new Locked();
    const sites = () => this.store.settings().siteIds;
    try {
      const found = await this.prowlarr.search(item, sites);
      this.problems.prowlarr = null;
      item = this.store.item(item.id); // it may have been changed or removed meanwhile
      this.store.updateItem(item.id, { lastSearch: Date.now() });
      return this.store.setReleases(item.id, rank(found.filter((r) => sites().includes(r.siteId)).map((r) => ({ ...r, ...judge(r.title, item, this.store.settings()) }))));
    } catch (e) {
      if (sites().length) this.problems.prowlarr = message(e);
      throw e;
    }
  }

  // Changing what a book is

  #changeable(itemId: number): Item {
    const item = this.store.item(itemId);
    if (item.status === "have" || item.status === "downloading") throw new Error("This can't be changed once a book is downloading or in the library");
    return item;
  }

  /** Judges the saved results again after the book's details change. */
  #judgeAgain(itemId: number): void {
    const { ignoreWords } = this.store.settings();
    const item = this.store.item(itemId);
    this.store.setReleases(itemId, rank(this.store.releases(itemId).map(({ id: _i, itemId: _t, ...r }) => ({ ...r, ...judge(r.title, item, { ignoreWords }) }))));
  }

  setNarrator(itemId: number, narrator: string | null): void {
    this.#changeable(itemId);
    this.store.updateItem(itemId, { wantNarrator: narrator });
    this.#judgeAgain(itemId);
  }

  setDetails(itemId: number, change: Pick<Book, "title" | "authors" | "series" | "seriesNo">): void {
    const { id, kind: _k, status: _s, path: _p, note: _n, addedAt: _a, lastSearch: _l, wantNarrator: _w, format: _f, size: _z, ...book } = this.#changeable(itemId);
    this.store.updateBook(id, {
      ...book, ...change,
      seriesId: change.series === book.series ? book.seriesId : null,
      // A subtitle such as "Tides, Book 3" may be what was just corrected.
      subtitle: change.series === book.series && change.seriesNo === book.seriesNo ? book.subtitle : null,
    });
    this.#judgeAgain(itemId);
  }

  /** Picks one recording. For an audiobook, its narrator then has to be named in a release. */
  setEdition(itemId: number, edition: Book): void {
    const item = this.#changeable(itemId);
    if (bookKey(edition) !== bookKey(item)) throw new Error("That's a different book");
    this.store.updateBook(itemId, { ...edition, series: item.series ?? edition.series, seriesNo: item.seriesNo ?? edition.seriesNo, seriesId: item.seriesId ?? edition.seriesId });
    if (item.kind === "audiobook") this.store.updateItem(itemId, { wantNarrator: edition.narrators[0] ?? null });
    this.#judgeAgain(itemId);
  }

  grab(releaseId: number): Promise<void> {
    return this.#oneAtATime(() => this.#grab(this.store.release(releaseId)));
  }

  async #grab(release: StoredRelease, allowed = () => true): Promise<void> {
    if (this.cfg.locked) throw new Locked();
    const item = this.store.item(release.itemId);
    if (item.status === "have") throw new Error("This book is already in the library");
    if (item.status === "downloading") throw new Error("This book is already downloading");
    if (!this.store.settings().siteIds.includes(release.siteId)) throw new Error("That site is switched off in Settings");

    // Claimed first, so the book can't be changed while the torrent is on its way.
    this.store.updateItem(item.id, { status: "downloading", note: null });
    let hash: string;
    try {
      const torrent = await this.prowlarr.fetchTorrent(release.url);
      hash = "file" in torrent ? infoHash(torrent.file) : magnetHash(torrent.magnet);
      const category = CATEGORY[item.kind];
      const there = (await this.qbit.list(category)).some((t) => t.hashV1 === hash);
      const used = this.store.download(hash);
      if (used && used.itemId !== item.id && (used.itemId || used.status === "imported")) {
        const title = used.itemId ? this.store.item(used.itemId).title : "another book";
        throw new Error(`That download is already used for ${title}. If it holds both books, choose this one's files in Activity`);
      }
      this.#stillClaimed(item.id);
      if (!allowed() || !this.store.settings().siteIds.includes(release.siteId)) throw new Error("Searching was switched off");
      if (!there) await this.qbit.add(torrent, category, path.posix.join(this.cfg.qbitMediaDir, "Downloads", category));
      this.#stillClaimed(item.id);
    } catch (e) {
      if (this.store.items().some((i) => i.id === item.id && i.status === "downloading")) this.store.updateItem(item.id, { status: item.status, note: item.note });
      throw e;
    }
    this.store.saveDownload({ hash, kind: item.kind, itemId: item.id, name: release.title, status: "downloading", progress: 0, note: null });
    this.store.log(`Downloading ${item.title} from ${release.site}`, item.id);
  }

  /** Stops if the book was removed or turned up in the library while waiting. */
  #stillClaimed(itemId: number): void {
    if (this.store.item(itemId).status !== "downloading") throw new Error("This book changed while its download was being fetched");
  }

  /** Searches for one wanted book and downloads it if there's a clear match. */
  searchAndGrab(itemId: number, allowed = () => true): Promise<boolean> {
    return this.#oneAtATime(async () => {
      if (!allowed()) return false; // things may have changed while this waited its turn
      const item = this.store.item(itemId);
      const releases = await this.#search(item);
      const pick = best(releases);
      if (pick) {
        if (!allowed()) return false;
        await this.#grab(pick, allowed);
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
      await this.searchAndGrab(next.id, () => this.store.settings().autoSearch && ["wanted", "downloading"].includes(this.store.item(next.id).status));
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
      if (this.store.download(t.hashV1)?.status !== d?.status) return; // ignored or assigned while waiting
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
    if (d.status === "downloading" && d.itemId && t.done) await this.#import(d.hash, t);
  }

  async #import(hash: string, t: Torrent, picked?: { files?: string[] }): Promise<string | null> {
    const owner = this.store.download(hash)?.itemId;
    // It may be ignored or given to another book while waiting for the file list.
    const current = () => {
      const d = this.store.download(hash);
      return d?.status === "downloading" && d.itemId && d.itemId === owner ? { ...d, itemId: d.itemId } : null;
    };
    try {
      const all = await this.qbit.files(t.hash);
      const d = current();
      if (!d) return null;
      const item = this.store.item(d.itemId);
      if (item.status === "have") {
        this.store.saveDownload({ ...d, itemId: null, status: "ignored", progress: 1, note: null });
        this.store.log(`${item.title} was already in the library, so its download was left alone`, item.id);
        return null;
      }
      if (!picked && alreadyLinked(item.kind, t.savePath, all, this.cfg))
        throw new NeedsAttention("These files are already in the library, maybe as another book");
      const files = picked?.files ? onlyChosen(item.kind, all, picked.files) : all;
      const target = linkBook(item, t.savePath, files, this.cfg, !!picked);
      this.store.saveDownload({ ...d, status: "imported", progress: 1, note: null });
      this.store.updateItem(item.id, { status: "have", path: target, note: null, ...bookFacts(target, item.kind) });
      this.store.log(`${item.title} is in the library`, item.id);
      return null;
    } catch (e) {
      const problem = e instanceof NeedsAttention ? e.message : `Couldn't import it. ${message(e)}`;
      if (current()) this.#needsAttention(hash, problem);
      return problem;
    }
  }

  /** Whether a download still decides its book's status, rather than a copy that arrived another way. */
  #decides(itemId: number, hash: string): boolean {
    const other = this.store.downloads().some((d) => d.itemId === itemId && d.hash !== hash && d.status === "downloading");
    return !other && this.store.item(itemId).status !== "have";
  }

  #needsAttention(hash: string, note: string): void {
    const d = this.store.download(hash)!;
    this.store.saveDownload({ ...d, status: "attention", note });
    if (d.itemId && this.#decides(d.itemId, hash)) this.store.updateItem(d.itemId, { status: "attention", note });
    this.store.log(`${d.name}: ${note}`, d.itemId);
  }

  /** What a download holds, as separate books. */
  async contents(hash: string): Promise<{ groups: ReturnType<typeof groupFiles> }> {
    const d = this.store.download(hash);
    const t = d && (await this.qbit.list(CATEGORY[d.kind])).find((x) => x.hashV1 === hash);
    if (!t) throw new Error("That download isn't in qBittorrent");
    return { groups: groupFiles(d.kind, await this.qbit.files(t.hash)) };
  }

  /** A person says which book a download is, and which of its files if it holds several. */
  assign(hash: string, itemId: number, files?: string[]): Promise<void> {
    return this.#oneAtATime(async () => {
      const d = this.store.download(hash);
      // A box set can be used again for its other books.
      if (!d || (d.status === "imported" && !files)) throw new Error("That download can't be changed");
      const t = (await this.qbit.list(CATEGORY[d.kind])).find((x) => x.hashV1 === hash);
      if (files) {
        if (!t?.done) throw new Error("Wait until the download finishes, then choose its files");
      }
      if (t?.done) {
        const all = await this.qbit.files(t.hash);
        planFiles(d.kind, files ? onlyChosen(d.kind, all, files) : all, true);
      }
      // Everything is checked before anything changes.
      const item = this.store.item(itemId);
      if (item.kind !== d.kind) throw new Error(`That's an ${item.kind}, and the download is an ${d.kind}`);
      if (item.status === "have") throw new Error("This book is already in the library");
      const now = this.store.download(hash);
      if (now?.status !== d.status || now.itemId !== d.itemId) throw new Error("That download just changed. Try again");
      if (item.status === "downloading" && d.itemId !== itemId) throw new Error("This book is already downloading");
      if (d.status !== "imported" && d.itemId && d.itemId !== itemId && this.#decides(d.itemId, hash)) this.store.updateItem(d.itemId, { status: "wanted", note: null });
      this.store.saveDownload({ ...d, itemId, status: "downloading", note: null });
      this.store.updateItem(itemId, { status: "downloading", note: null });
      const problem = t?.done ? await this.#import(hash, t, { files }) : null;
      if (problem) throw new Error(problem);
    });
  }

  /** Stops following a download. It stays in qBittorrent and keeps seeding. */
  ignore(hash: string): void {
    const d = this.store.download(hash);
    if (!d || d.status === "imported") throw new Error("That download can't be changed");
    this.store.saveDownload({ ...d, status: "ignored", itemId: null, note: null });
    if (d.itemId && this.#decides(d.itemId, hash)) this.store.updateItem(d.itemId, { status: "wanted", note: null });
  }
}
