// Lets other apps, such as Fablarr for Silo, ask for books on someone's behalf.
// The calls and their answers are described in API.md of the fablarr-silo repo.
import { createHash } from "node:crypto";
import type { App } from "./app.ts";
import { bookKey } from "./lookup.ts";
import type { AskStatus, Person, StoredAsk } from "./store.ts";
import type { Book, Item, Kind } from "./types.ts";

const DAY = 24 * 60 * 60 * 1000;
const SEARCHES_KEPT = 3000;
/** For the book lookups, then their backup. Silo gives up on a page after 10 seconds. */
const WAITS = [5000, 1500] as const;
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
  /** Recent search results by ID, so an app sends back an ID and can't make up a book. */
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
    const found = await this.#app.lookup.find(q, ...WAITS).catch(() => {
      throw new Refused(502, "The book lookups can't be reached right now. Try again later");
    });
    const asks = this.#asks(person.id);
    return {
      books: found.map((b) => {
        const book = { ...b, cover: b.cover?.startsWith("https://") ? b.cover : null };
        const id = createHash("sha256").update(JSON.stringify(book)).digest("hex").slice(0, 16);
        this.#found.delete(id); // so it counts as the newest
        this.#found.set(id, book);
        if (this.#found.size > SEARCHES_KEPT) this.#found.delete(this.#found.keys().next().value!);
        const { title, subtitle, authors, narrators, series, seriesNo, year, cover } = book;
        return {
          id, title, subtitle, authors, narrators, series, seriesNo, year, cover,
          audiobook: this.#where(asks, "audiobook", book), ebook: this.#where(asks, "ebook", book),
        };
      }),
    };
  }

  list(person: Person): unknown {
    return { me: this.#me(person), requests: this.#asks(person.id).map((a) => this.#view(a)) };
  }

  ask(person: Person, bookId: unknown, kind: unknown): unknown {
    const { store } = this.#app;
    if (kind !== "audiobook" && kind !== "ebook") throw new Refused(400, "Choose audiobook or ebook");
    if (typeof bookId !== "string" || !bookId) throw new Refused(400, "Choose a book");
    const book = this.#found.get(bookId);
    if (!book) throw new Refused(404, "That search has expired. Search again");

    const me = this.#me(person);
    const known = store.findItem(kind, book);
    const before = this.#mine(this.#asks(person.id), kind, book, known);
    if (before && (!known || this.#state(before).status !== "declined")) return { request: this.#view(before), me };
    if (!me.canAsk) throw new Refused(403, "You can't ask for books yet. Ask the server's admin");
    if (!known && me.limit?.left === 0) throw new Refused(409, "You've used all your requests for now");

    let ask: StoredAsk;
    if (before && known) ask = this.#join(before, known); // declined once, but on the list now
    else {
      const waits = !known && !person.admin && store.askSettings().askFirst;
      const item = waits ? null : (known ?? this.#app.add(kind, book));
      const added = waits || (!known && item?.status === "wanted");
      ask = store.addAsk({
        person: person.id, kind, key: bookKey(book), book, itemId: item?.id ?? null,
        status: waits ? "waiting" : "approved", added, counts: added,
      });
    }
    store.log(`${person.name} asked for ${book.title} (${kind})`, ask.itemId);
    return { request: this.#view(ask), me: this.#me(person) };
  }

  withdraw(person: Person, id: number): unknown {
    const { store } = this.#app;
    const ask = this.#asks(person.id).find((a) => a.id === id);
    if (!ask) throw new Refused(404, "That request isn't there any more");
    if (!this.#view(ask).canWithdraw) throw new Refused(409, "It's too late to withdraw that one");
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
    return this.#asks(null, "waiting").filter((a) => a.status === "waiting")
      .map(({ id, kind, book, name, askedAt }) => ({ id, kind, name, askedAt, title: book.title, authors: book.authors, cover: book.cover }));
  }

  decide(id: number, yes: boolean, reason: string | null): void {
    const { store } = this.#app;
    const ask = this.#asks(null, "waiting").find((a) => a.id === id);
    if (ask?.status !== "waiting") throw new Error("That request isn't waiting any more");
    if (!yes) return void store.updateAsk(ask, { status: "declined", reason });
    const item = this.#app.add(ask.kind, ask.book);
    const added = item.status === "wanted"; // or else it turned out to be in the library
    store.updateAsk(ask, { status: "approved", itemId: item.id, added, counts: added });
  }

  // Working things out

  /** A waiting request joins its book if that got on the list another way. */
  #asks(person: string | null, status: AskStatus | null = null): StoredAsk[] {
    const { store } = this.#app;
    return store.asks(person, status).map((a) => {
      const known = a.status === "waiting" ? store.findItem(a.kind, a.book) : null;
      return known ? this.#join(a, known) : a;
    });
  }

  /** Follows a book that's there anyway, for free. */
  #join(ask: StoredAsk, item: Item): StoredAsk {
    return this.#app.store.updateAsk(ask, { status: "approved", itemId: item.id, reason: null, added: false, counts: false });
  }

  #state(ask: StoredAsk): { status: "waiting" | "declined" | (typeof PROGRESS)[Item["status"]]; reason: string | null } {
    if (ask.status !== "approved") return { status: ask.status, reason: ask.reason };
    const item = this.#app.store.itemIfThere(ask.itemId!);
    return item ? { status: PROGRESS[item.status], reason: null } : { status: "declined", reason: OFF_THE_LIST };
  }

  #view(ask: StoredAsk) {
    const { status, reason } = this.#state(ask);
    const { title, authors, cover } = ask.book;
    return { id: ask.id, kind: ask.kind, title, authors, cover, status, reason, askedAt: ask.askedAt, canWithdraw: status === "waiting" || status === "looking" };
  }

  #mine(asks: StoredAsk[], kind: Kind, book: Book, known: Item | null): StoredAsk | undefined {
    return asks.find((a) => a.kind === kind && (a.key === bookKey(book) || (known && a.itemId === known.id)));
  }

  #where(asks: StoredAsk[], kind: Kind, book: Book) {
    const known = this.#app.store.findItem(kind, book);
    const mine = this.#mine(asks, kind, book, known);
    const status = mine && this.#state(mine).status;
    if (status && !(known && status === "declined")) return { status, mine: true };
    return known && { status: PROGRESS[known.status], mine: false };
  }

  #me(person: Person) {
    if (person.admin) return { name: person.name, canAsk: true, limit: null };
    const { maxAsks, askDays } = this.#app.store.askSettings();
    const max = person.max ?? maxAsks;
    const used = this.#asks(person.id)
      .filter((a) => a.counts && a.askedAt > Date.now() - askDays * DAY && this.#state(a).status !== "declined");
    const oldest = used.at(-1); // they come newest first
    return {
      name: person.name, canAsk: person.allowed,
      limit: { max, days: askDays, left: Math.max(0, max - used.length), nextAt: oldest ? oldest.askedAt + askDays * DAY : null },
    };
  }
}
