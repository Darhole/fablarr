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
const PROGRESS = { wanted: "looking", attention: "looking", downloading: "downloading", have: "available" } as const;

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
          audiobook: this.#where(person, "audiobook", book), ebook: this.#where(person, "ebook", book),
        };
      }),
    };
  }

  list(person: Person): unknown {
    return { me: this.#me(person), requests: this.#app.store.asks(person.id).map((a) => this.#view(a)) };
  }

  ask(person: Person, bookId: unknown, kind: unknown): unknown {
    const { store } = this.#app;
    if (kind !== "audiobook" && kind !== "ebook") throw new Refused(400, "Choose audiobook or ebook");
    const book = this.#found.get(String(bookId));
    if (!book) throw new Refused(404, "That search has expired. Search again");

    const before = this.#mine(person, kind, book);
    if (before) return { request: this.#view(before), me: this.#me(person) };
    const me = this.#me(person);
    if (!me.canAsk) throw new Refused(403, "You can't ask for books yet. Ask the server's admin");
    const known = store.findItem(kind, book);
    if (!known && me.limit?.left === 0) throw new Refused(409, "You've used all your requests for now");

    const waits = !known && !person.admin && store.settings().askFirst;
    const item = waits ? null : (known ?? this.#app.add(kind, book));
    const ask = store.addAsk({
      person: person.id, kind, key: bookKey(book), book, itemId: item?.id ?? null,
      status: waits ? "waiting" : "approved",
      added: waits || (!known && item?.status === "wanted"),
    });
    store.log(`${person.name} asked for ${book.title} (${kind})`, item?.id);
    return { request: this.#view(ask), me: this.#me(person) };
  }

  withdraw(person: Person, id: number): unknown {
    const { store } = this.#app;
    const ask = store.asks(person.id).find((a) => a.id === id);
    if (!ask) throw new Refused(404, "That request isn't there any more");
    if (!this.#view(ask).canWithdraw) throw new Refused(409, "It's too late to withdraw that one");
    store.removeAsk(id);
    const item = this.#item(ask);
    const othersWantIt = item && store.asks().some((a) => this.#item(a)?.id === item.id);
    if (ask.added && item?.status === "wanted" && !othersWantIt) store.removeItem(item.id);
    store.log(`${person.name} withdrew ${ask.book.title} (${ask.kind})`);
    return { me: this.#me(person) };
  }

  // For the admin's own page

  /** Requests that need a yes or no. */
  waiting() {
    return this.#app.store.asks().filter((a) => a.status === "waiting" && this.#state(a).status === "waiting")
      .map(({ id, kind, book, name, askedAt }) => ({ id, kind, name, askedAt, title: book.title, authors: book.authors, cover: book.cover }));
  }

  decide(id: number, yes: boolean, reason: string | null): void {
    const { store } = this.#app;
    const ask = store.asks().find((a) => a.id === id);
    if (!ask || this.#state(ask).status !== "waiting") throw new Error("That request isn't waiting any more");
    if (yes) store.decideAsk(id, "approved", this.#app.add(ask.kind, ask.book).id, null);
    else store.decideAsk(id, "declined", null, reason);
  }

  // Working things out

  #item(ask: StoredAsk): Item | null {
    const { store } = this.#app;
    return (ask.itemId === null ? null : store.itemIfThere(ask.itemId)) ?? store.findItem(ask.kind, ask.book);
  }

  /** A book on the list says where it is, whatever happened to the request. */
  #state(ask: StoredAsk): { status: AskStatus | (typeof PROGRESS)[Item["status"]]; reason: string | null } {
    const item = this.#item(ask);
    if (item) return { status: PROGRESS[item.status], reason: null };
    if (ask.status === "approved") return { status: "declined", reason: OFF_THE_LIST };
    return { status: ask.status, reason: ask.reason };
  }

  #view(ask: StoredAsk) {
    const { status, reason } = this.#state(ask);
    const { title, authors, cover } = ask.book;
    return { id: ask.id, kind: ask.kind, title, authors, cover, status, reason, askedAt: ask.askedAt, canWithdraw: status === "waiting" || status === "looking" };
  }

  #mine(person: Person, kind: Kind, book: Book): StoredAsk | undefined {
    const known = this.#app.store.findItem(kind, book);
    return this.#app.store.asks(person.id).find((a) => a.kind === kind && (a.key === bookKey(book) || (known && a.itemId === known.id)));
  }

  #where(person: Person, kind: Kind, book: Book) {
    const mine = this.#mine(person, kind, book);
    if (mine) return { status: this.#state(mine).status, mine: true };
    const known = this.#app.store.findItem(kind, book);
    return known && { status: PROGRESS[known.status], mine: false };
  }

  #me(person: Person) {
    if (person.admin) return { name: person.name, canAsk: true, limit: null };
    const { maxAsks, askDays } = this.#app.store.settings();
    const max = person.max ?? maxAsks;
    const used = this.#app.store.asks(person.id)
      .filter((a) => a.added && a.askedAt > Date.now() - askDays * DAY && this.#state(a).status !== "declined");
    const oldest = used.at(-1); // they come newest first
    return {
      name: person.name, canAsk: person.allowed,
      limit: { max, days: askDays, left: Math.max(0, max - used.length), nextAt: oldest ? oldest.askedAt + askDays * DAY : null },
    };
  }
}
