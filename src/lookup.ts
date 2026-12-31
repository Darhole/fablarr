// Finds books by name. Audible gives series and narrators; Open Library fills in
// books that have no audiobook.
import { norm } from "./match.ts";
import type { Book } from "./types.ts";

const GROUPS = "series,contributors,product_desc,product_attrs,media";

export class Lookup {
  #audible: string;
  #openLibrary: string;
  constructor(cfg: { audibleUrl: string; openLibraryUrl: string }) {
    this.#audible = cfg.audibleUrl;
    this.#openLibrary = cfg.openLibraryUrl;
  }

  async #json(url: string): Promise<any> {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Lookup answered with error ${res.status}`);
    return res.json();
  }

  async find(query: string): Promise<Book[]> {
    const a = new URLSearchParams({ keywords: query, num_results: "20", response_groups: GROUPS, image_sizes: "500" });
    const o = new URLSearchParams({ q: query, limit: "15", fields: "key,title,subtitle,author_name,first_publish_year,cover_i" });
    const [audible, open] = await Promise.allSettled([
      this.#json(`${this.#audible}/1.0/catalog/products?${a}`),
      this.#json(`${this.#openLibrary}/search.json?${o}`),
    ]);
    if (audible.status === "rejected" && open.status === "rejected") throw new Error("Couldn't reach the book lookups");
    const books = audible.status === "fulfilled" ? fromAudible(audible.value.products) : [];
    if (open.status === "fulfilled") books.push(...fromOpenLibrary(open.value.docs));
    return unique(books);
  }

  /** Every book in a series, in order. */
  async series(seriesId: string): Promise<Book[]> {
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
        authors: p.authors.map((a: any) => String(a.name)).filter((n: string) => !/ - /.test(n)),
        narrators: (p.narrators ?? []).map((n: any) => String(n.name)),
        series: s ? withoutNarrator(s.title) : null,
        seriesNo: no,
        seriesId: s?.asin ? String(s.asin) : null,
        year: Number(String(p.release_date ?? "").slice(0, 4)) || null,
        cover: p.product_images?.["500"] ?? null,
        sourceId: `audible:${p.asin}`,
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
    }));
}

export const bookKey = (b: { title: string; authors: string[] }) =>
  `${norm(b.authors[0] ?? "")}|${norm(b.title.split(":")[0]!)}`;

function unique(books: Book[]): Book[] {
  const seen = new Set<string>();
  return books.filter((b) => !seen.has(bookKey(b)) && seen.add(bookKey(b)));
}
