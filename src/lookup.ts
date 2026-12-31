// Finds books by name. Audible comes first, as it knows the narrators. Hardcover
// adds missing series and books without an audiobook, then Open Library the rest.
// Apple Books is the backup, for books the others barely know or have no cover or description for.
import { Hardcover } from "./hardcover.ts";
import { norm, splitTitle } from "./match.ts";
import type { Book } from "./types.ts";

const GROUPS = "series,contributors,product_desc,product_attrs,product_extended_attrs,category_ladders,media";

export class Lookup {
  #audible: string;
  #openLibrary: string;
  #apple: string;
  readonly hardcover: Hardcover;
  constructor(cfg: { audibleUrl: string; openLibraryUrl: string; appleUrl: string; hardcover: { url: string; apiKey: string } }) {
    this.hardcover = new Hardcover(cfg.hardcover);
    this.#audible = cfg.audibleUrl;
    this.#openLibrary = cfg.openLibraryUrl;
    this.#apple = cfg.appleUrl;
  }

  async #json(url: string): Promise<any> {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (res.ok) return await res.json();
    } catch {
      // Falls through to the same message.
    }
    throw new Error("Couldn't reach the book lookup");
  }

  async find(query: string): Promise<Book[]> {
    const a = new URLSearchParams({ keywords: query, num_results: "20", response_groups: GROUPS, image_sizes: "500" });
    const o = new URLSearchParams({ q: query, limit: "15", fields: "key,title,subtitle,author_name,first_publish_year,cover_i" });
    const [audible, open, hardcover] = await Promise.allSettled([
      this.#json(`${this.#audible}/1.0/catalog/products?${a}`),
      this.#json(`${this.#openLibrary}/search.json?${o}`),
      this.hardcover.find(query),
    ]);
    const nothing = [audible, open, hardcover].every((r) => r.status === "rejected");
    const books = merge(
      audible.status === "fulfilled" ? fromAudible(audible.value.products) : [],
      hardcover.status === "fulfilled" ? hardcover.value : [],
    );
    if (open.status === "fulfilled") books.push(...fromOpenLibrary(open.value.docs));
    const found = unique(books);
    if (found.length >= 3) return found;
    const apple = await this.#searchApple(query).catch(() => null);
    if (nothing && !apple) throw new Error("Couldn't reach the book lookups");
    return unique([...found, ...(apple ?? [])]);
  }

  async #searchApple(term: string): Promise<Book[]> {
    const q = new URLSearchParams({ term, media: "ebook", entity: "ebook", country: "US", limit: "25" });
    return fromApple((await this.#json(`${this.#apple}/search?${q}`)).results);
  }

  /** Fills what a book is still missing from Apple Books, and leaves the rest alone. */
  async fillBlanks(book: Book): Promise<Book> {
    const apple = (await this.#searchApple(`${book.title} ${book.authors[0]}`)).find((b) => bookKey(b) === bookKey(book));
    if (!apple) return book;
    return {
      ...book,
      cover: book.cover ?? apple.cover,
      description: book.description ?? apple.description,
      year: book.year ?? apple.year,
      genres: book.genres.length ? book.genres : apple.genres,
    };
  }

  /** One Audible book by its ID. */
  async byId(sourceId: string): Promise<Book | null> {
    const id = /^audible:([A-Z0-9]{10})$/.exec(sourceId)?.[1];
    if (!id) return null;
    const { product } = await this.#json(`${this.#audible}/1.0/catalog/products/${id}?response_groups=${GROUPS}&image_sizes=500`);
    return fromAudible([product])[0] ?? null;
  }

  /** Different recordings of the same book. */
  async editions(book: { title: string; authors: string[] }): Promise<Book[]> {
    const q = new URLSearchParams({
      title: book.title.split(":")[0]!, author: book.authors[0] ?? "", num_results: "50", response_groups: GROUPS, image_sizes: "500",
    });
    const { products } = await this.#json(`${this.#audible}/1.0/catalog/products?${q}`);
    const seen = new Set<string>();
    return fromAudible(products).filter((b) => {
      const recording = `${b.narrators.map(norm).join()}|${b.year}|${b.runtimeMin}`;
      return bookKey(b) === bookKey(book) && !seen.has(recording) && seen.add(recording);
    });
  }

  /** Every book in a series, in order. */
  async series(seriesId: string): Promise<Book[]> {
    if (seriesId.startsWith("hardcover:")) return unique(await this.hardcover.series(Number(seriesId.slice(10))));
    if (!/^[A-Z0-9]{10}$/.test(seriesId)) throw new Error("Unknown series");
    const s = await this.#json(`${this.#audible}/1.0/catalog/products/${seriesId}?response_groups=relationships`);
    const ids: string[] = (s.product?.relationships ?? [])
      .filter((r: any) => r.relationship_to_product === "child" && r.asin)
      .map((r: any) => String(r.asin));
    const books: Book[] = [];
    for (let i = 0; i < ids.length && i < 200; i += 50) {
      const q = new URLSearchParams({ asins: ids.slice(i, i + 50).join(","), num_results: "50", response_groups: GROUPS, image_sizes: "500" });
      books.push(...fromAudible((await this.#json(`${this.#audible}/1.0/catalog/products?${q}`)).products, seriesId));
    }
    const at = (b: Book) => (b.seriesNo ? parseFloat(b.seriesNo) : Infinity);
    return unique(books).sort((x, y) => at(x) - at(y));
  }
}

/** "Some Book (Narrated by Someone)" is just "Some Book". */
const withoutNarrator = (name: unknown) => String(name).replace(/\s*\((narrated|read) by [^)]*\)/i, "").trim();

/** The two broadest levels of each category, such as "Science Fiction & Fantasy" and "Fantasy". */
const genres = (ladders: any[] = []): string[] =>
  [...new Set(ladders.flatMap((l) => (l.ladder ?? []).slice(0, 2)).map((c: any) => String(c.name).replace(/ Audiobooks$/, "")))].slice(0, 5);

export function plainText(html: unknown): string | null {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  const text = String(html ?? "")
    .replace(/<\/p>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&(\w+);/g, (all, name) => entities[name] ?? all)
    .replace(/\n\s*/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return text ? text.slice(0, 4000) : null;
}

export function fromAudible(products: any[] = [], seriesId?: string): Book[] {
  return products
    .filter((p) => p.title && p.authors?.length && p.language === "english" && p.format_type !== "abridged")
    .filter((p) => p.content_type === "Product" || p.content_type === undefined)
    .filter((p) => !/dramatized adaptation|\(\d+ of \d+\)/i.test(p.title))
    .map((p) => {
      // A book can be in several series, such as Mistborn and the Cosmere. The one that numbers it is the useful one.
      const all: any[] = p.series ?? [];
      const numbered = (x: any) => /^\d+(\.\d+)?$/.test(x?.sequence ?? "");
      const s = all.find((x) => x.asin === seriesId) ?? all.find(numbered) ?? all[0];
      const no = numbered(s) ? String(s.sequence) : null;
      return {
        title: withoutNarrator(p.title),
        subtitle: p.subtitle ? String(p.subtitle) : null,
        authors: p.authors.map((a: any) => String(a.name)).filter((n: string) => !/ [-–—] /.test(n)),
        narrators: (p.narrators ?? []).map((n: any) => String(n.name)),
        series: s ? withoutNarrator(s.title) : null,
        seriesNo: no,
        seriesId: s?.asin ? String(s.asin) : null,
        year: Number(String(p.release_date ?? "").slice(0, 4)) || null,
        cover: p.product_images?.["500"] ?? null,
        sourceId: `audible:${p.asin}`,
        genres: genres(p.category_ladders),
        description: plainText(p.publisher_summary ?? p.merchandising_summary),
        runtimeMin: Number(p.runtime_length_min) || null,
        publisher: p.publisher_name ? String(p.publisher_name) : null,
        language: "English",
      };
    })
    .filter((b) => b.authors.length);
}

function fromOpenLibrary(docs: any[] = []): Book[] {
  return docs
    .filter((d) => d.title && d.author_name?.length)
    .map((d) => ({
      title: String(d.title),
      subtitle: d.subtitle ? String(d.subtitle) : null,
      authors: d.author_name.slice(0, 3).map(String),
      narrators: [],
      series: null,
      seriesNo: null,
      seriesId: null,
      year: d.first_publish_year ?? null,
      cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${Number(d.cover_i)}-L.jpg` : null,
      sourceId: `openlibrary:${d.key}`,
      genres: [],
      description: null,
      runtimeMin: null,
      publisher: null,
      language: null,
    }));
}

export function fromApple(results: any[] = []): Book[] {
  return results
    .map((r) => ({
      title: String(r.trackName ?? "").trim(),
      subtitle: null,
      authors: String(r.artistName ?? "").split(/, | & /).filter(Boolean),
      narrators: [],
      series: null,
      seriesNo: null,
      seriesId: null,
      year: Number(String(r.releaseDate ?? "").slice(0, 4)) || null,
      cover: /^https:/.test(r.artworkUrl100 ?? "") ? String(r.artworkUrl100).replace(/\/\d+x\d+bb\./, "/600x600bb.") : null,
      sourceId: `apple:${r.trackId}`,
      genres: (r.genres ?? []).filter((g: string) => g !== "Books").slice(0, 3).map(String),
      description: plainText(r.description),
      runtimeMin: null,
      publisher: null,
      language: "English",
    }))
    // Apple doesn't say which language a book is in, so its description has to show it.
    .filter((b) => b.title && b.authors.length && (b.description?.match(/\b(the|and|of|with)\b/gi)?.length ?? 0) >= 3);
}

/** Tells books apart. "Tidewater: A Novel" is just "Tidewater", but "Tidewater: First Light" is its own book. */
export const bookKey = (b: { title: string; authors: string[] }) => {
  const { main, rest, matters } = splitTitle(b.title);
  return `${norm(b.authors[0] ?? "")}|${norm(matters ? `${main} ${rest}` : main)}`;
};

/** Fills in series Audible doesn't know, then adds the books only Hardcover has. */
export function merge(audible: Book[], hardcover: Book[]): Book[] {
  const byKey = new Map(hardcover.map((b) => [bookKey(b), b]));
  // Both may name a series differently. Using one name keeps a series in one folder.
  const sameSeries = new Map<string, Book>();
  const books = audible.map((a) => {
    const h = byKey.get(bookKey(a));
    if (h && !a.genres.length) a = { ...a, genres: h.genres };
    if (!h?.series) return a;
    if (a.series && a.seriesNo) {
      if (a.seriesNo === h.seriesNo) sameSeries.set(h.seriesId!, a);
      return a;
    }
    return { ...a, series: h.series, seriesNo: h.seriesNo, seriesId: h.seriesId };
  });
  const known = new Set(books.map(bookKey));
  for (const h of hardcover) {
    if (known.has(bookKey(h))) continue;
    const s = h.seriesId ? sameSeries.get(h.seriesId) : undefined;
    books.push(s ? { ...h, series: s.series, seriesId: s.seriesId } : h);
  }
  return books;
}

function unique(books: Book[]): Book[] {
  const seen = new Set<string>();
  return books.filter((b) => !/^(summary|study guide|analysis) (of|to|for)\b/i.test(b.title) && !seen.has(bookKey(b)) && seen.add(bookKey(b)));
}
