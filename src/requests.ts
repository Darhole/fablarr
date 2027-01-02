// Lets other apps, such as Fablarr for Silo, ask for books on someone's behalf.
// The calls and their answers are described in API.md of the fablarr-silo repo.
import { sameSeriesBook } from "../public/ownership.js";
import { createHash } from "node:crypto";
import type { App } from "./app.ts";
import { bookKey, kindsOf } from "./lookup.ts";
import type { Person, StoredAsk } from "./store.ts";
import type { Book, Item, Kind } from "./types.ts";

const DAY = 24 * 60 * 60 * 1000;
const SEARCHES_KEPT = 3000;
/** For the book lookups, then their backup. Silo gives up on a page after 10 seconds. */
const WAITS = [5000, 1500] as const;
/** The lookups and the series counts together. */
const LONGEST = 6500;
const OFF_THE_LIST = "It was taken off the list";

/** Says no, with the HTTP status to answer. */
export class Refused extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Where a book on the list is, in words that say nothing about downloads. */
const PROGRESS = { wanted: "looking", attention: "downloading", downloading: "downloading", have: "available" } as const;

export class Requests {
  #app: App;
  /** Concurrent lookups by profile. */
  #active = new Map<string, number>();
  #recent: { person: string; at: number }[] = [];
  #changes: { person: string; at: number }[] = [];
  /** Recent catalogue results. Apps send an ID to request one. */
  #found = new Map<string, Book>();

  constructor(app: App) {
    this.#app = app;
  }

  /** The person an app says is asking. New people start with what Settings says. */
  person(id: unknown, name: unknown, admin: boolean): Person {
    if (typeof id !== "string" || !/^[\w:.-]{1,200}$/.test(id)) throw new Refused(400, "Nobody is asking");
    let shown = "";
    try {
      shown = decodeURIComponent(String(name ?? "")).trim().slice(0, 100);
    } catch {
      // Shown as "Someone" below.
    }
    return this.#app.store.seePerson(id, shown || "Someone", admin);
  }

  async find(person: Person, query: string | null): Promise<unknown> {
    const q = query?.trim() ?? "";
    if (!q || q.length > 200) throw new Refused(400, "Type a title or an author");
    const now = Date.now();
    this.#recent = this.#recent.filter(r => now - r.at < 60_000);
    const count = this.#active.get(person.id) ?? 0;
    if (count >= 2 || this.#active.size >= 6 || this.#recent.length >= 120 ||
      this.#recent.filter(r => r.person === person.id).length >= 30)
      throw new Refused(429, "Too many book lookups. Try again in a minute");
    this.#recent.push({ person: person.id, at: now });
    this.#active.set(person.id, count + 1);
    try {
      return await this.#lookup(person, q);
    } finally {
      const left = this.#active.get(person.id)! - 1;
      if (left) this.#active.set(person.id, left);
      else this.#active.delete(person.id);
    }
  }

  async #lookup(person: Person, q: string) {
    const started = Date.now();
    const found = await this.#app.lookup.find(q, ...WAITS).catch(() => {
      throw new Refused(502, "The book lookups can't be reached right now. Try again later");
    });
    const books = await this.#app.withSeriesTotals(found, Math.min(3000, started + LONGEST - Date.now()));
    const asks = this.#app.store.asks(person.id);
    return {
      books: books.map(({ seriesTotal, ...b }) => {
        const book = { ...b, cover: b.cover?.startsWith("https://") ? b.cover : null };
        const id = createHash("sha256").update(JSON.stringify(book)).digest("hex").slice(0, 16);
        this.#found.delete(id); // so it counts as the newest
        this.#found.set(id, book);
        if (this.#found.size > SEARCHES_KEPT) this.#found.delete(this.#found.keys().next().value!);
        const { title, subtitle, authors, narrators, series, seriesNo, year, cover } = book;
        const where = { audiobook: this.#where(asks, "audiobook", book), ebook: this.#where(asks, "ebook", book) };
        const kinds = (["audiobook", "ebook"] as const).filter((k) => where[k] || kindsOf(book).includes(k));
        return { id, title, subtitle, authors, narrators, series, seriesNo, seriesTotal, year, cover, kinds, ...where };
      }),
    };
  }

  list(person: Person, before: string | null): unknown {
    if (before !== null && !/^[1-9]\d{0,14}$/.test(before)) throw new Refused(400, "Invalid request number");
    const asks = this.#app.store.asks(person.id);
    const requests = [];
    let remaining = 1_900_000; // Leave room for the envelope under Silo's 2 MiB limit.
    for (const ask of asks) {
      if (before && ask.id >= Number(before)) continue;
      const view = this.#view(ask);
      remaining -= Buffer.byteLength(JSON.stringify(view)) + 1;
      if (remaining < 0) break;
      requests.push(view);
    }
    return { me: this.#me(person, asks), requests };
  }

  #checkChanges(person: Person) {
    const now = Date.now();
    this.#changes = this.#changes.filter(r => now - r.at < 60_000);
    if (this.#changes.length >= 240 || this.#changes.filter(r => r.person === person.id).length >= 30)
      throw new Refused(429, "Too many request changes. Try again in a minute");
    this.#changes.push({ person: person.id, at: now });
  }

  ask(person: Person, bookId: unknown, kind: unknown): unknown {
    const { store } = this.#app;
    if (kind !== "audiobook" && kind !== "ebook") throw new Refused(400, "Choose audiobook or ebook");
    if (typeof bookId !== "string" || !bookId) throw new Refused(400, "Choose a book");
    const book = this.#found.get(bookId);
    if (!book) throw new Refused(404, "That search has expired. Search again");

    const asks = store.asks(person.id);
    const me = this.#me(person, asks);
    const known = store.findItem(kind, book);
    const before = this.#mine(asks, kind, book, known);
    if (before && (!known || this.#state(before).status !== "declined")) return { request: this.#view(before), me };
    if (!me.canAsk) throw new Refused(403, "You can't ask for books yet. Ask the server's admin");
    if (!known && me.limit?.left === 0) throw new Refused(409, "You've used all your requests for now");

    this.#checkChanges(person);
    let id: number;
    if (before && known) { // declined once, but on the list now
      id = before.id;
      store.updateAsk(before, { status: "approved", itemId: known.id, reason: null, added: false, counts: false, told: false });
    } else {
      const waits = !known && !person.admin && store.askSettings().askFirst;
      const item = waits ? null : (known ?? this.#app.add(kind, book));
      const added = waits || (!known && item?.status === "wanted");
      id = store.addAsk({
        person: person.id, kind, key: bookKey(book), book, itemId: item?.id ?? null,
        status: waits ? "waiting" : "approved", added, counts: added,
      });
    }
    const updated = store.asks(person.id);
    const ask = updated.find((a) => a.id === id)!;
    store.log(`${person.name} asked for ${book.title} (${kind})`, ask.itemId);
    if (ask.itemStatus !== "have") this.#app.discord.tell("asked", ask); // or else it's about to be announced as ready
    return { request: this.#view(ask), me: this.#me(person, updated) };
  }

  withdraw(person: Person, id: number): unknown {
    const { store } = this.#app;
    const ask = store.asks(person.id).find((a) => a.id === id);
    if (!ask) throw new Refused(404, "That request isn't there any more");
    if (!this.#view(ask).canWithdraw) throw new Refused(409, "It's too late to withdraw that one");
    this.#checkChanges(person);
    store.removeAsk(id);
    if (ask.added && ask.itemId !== null) {
      // The book stays for the next person who wants it, and goes once nobody does.
      const next = store.asks(null, "approved").find((a) => a.itemId === ask.itemId);
      if (next) store.updateAsk(next, { added: true });
      else store.removeItem(ask.itemId);
    }
    store.log(`${person.name} withdrew ${ask.book.title} (${ask.kind})`);
    return { me: this.#me(person) };
  }

  // For the admin's own page

  /** Requests that need a yes or no. */
  waiting() {
    return this.#app.store.asks(null, "waiting")
      .map(({ id, kind, book, name, askedAt }) => ({ id, kind, name, askedAt, title: book.title, authors: book.authors, cover: book.cover }));
  }

  decide(id: number, yes: boolean, reason: string | null): void {
    const { store } = this.#app;
    const ask = store.asks(null, "waiting").find((a) => a.id === id);
    if (!ask) throw new Error("That request isn't waiting any more");
    if (!yes) {
      store.updateAsk(ask, { status: "declined", reason });
      return this.#app.discord.tell("declined", { ...ask, status: "declined" });
    }
    const item = this.#app.add(ask.kind, ask.book);
    const added = item.status === "wanted"; // or else it turned out to be in the library
    store.updateAsk(ask, { status: "approved", itemId: item.id, added, counts: added });
    if (item.status !== "have") this.#app.discord.tell("approved", { ...ask, status: "approved" });
  }

  // Working things out

  #state(ask: StoredAsk): { status: "waiting" | "declined" | (typeof PROGRESS)[Item["status"]]; reason: string | null } {
    if (ask.status !== "approved") return { status: ask.status, reason: ask.reason };
    return ask.itemStatus ? { status: PROGRESS[ask.itemStatus], reason: null } : { status: "declined", reason: OFF_THE_LIST };
  }

  #view(ask: StoredAsk) {
    // An older request can still point to Wanted after a scan found another copy.
    const linked = ask.status === "approved" && ask.itemStatus === "wanted" && ask.itemId !== null
      ? this.#app.store.itemIfThere(ask.itemId) : null;
    const owned = linked?.seriesId && this.#app.store.findItem(ask.kind, linked)?.status === "have";
    const { status, reason } = owned ? { status: "available", reason: null } : this.#state(ask);
    const { title, authors, cover } = ask.book;
    return { id: ask.id, kind: ask.kind, title, authors, cover, status, reason, askedAt: ask.askedAt, canWithdraw: status === "waiting" || status === "looking" };
  }

  #mine(asks: StoredAsk[], kind: Kind, book: Book, known: Item | null): StoredAsk | undefined {
    const key = bookKey(book);
    return asks.find((a) => a.kind === kind && (a.key === key || sameSeriesBook(a.book, book) || (known && a.itemId === known.id)));
  }

  #where(asks: StoredAsk[], kind: Kind, book: Book) {
    const known = this.#app.store.findItem(kind, book);
    const mine = this.#mine(asks, kind, book, known);
    if (known?.status === "have") return { status: "available", mine: !!mine && mine.status !== "declined" };
    const status = mine && this.#state(mine).status;
    if (status && !(known && status === "declined")) return { status, mine: true };
    return known && { status: PROGRESS[known.status], mine: false };
  }

  #me(person: Person, asks?: StoredAsk[]) {
    if (person.admin) return { name: person.name, canAsk: true, limit: null };
    const { maxAsks, askDays } = this.#app.store.askSettings();
    const max = person.max ?? maxAsks;
    const used = (asks ?? this.#app.store.asks(person.id))
      .filter((a) => a.counts && a.askedAt > Date.now() - askDays * DAY && this.#state(a).status !== "declined");
    const next = used[Math.min(max, used.length) - 1]; // they come newest first
    return {
      name: person.name, canAsk: person.allowed,
      limit: { max, days: askDays, left: Math.max(0, max - used.length), nextAt: next ? next.askedAt + askDays * DAY : null },
    };
  }
}
