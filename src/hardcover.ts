// Looks up books and series on Hardcover. Only reads its public catalogue.
import type { Config } from "./config.ts";
import { publicMessage } from "./errors.ts";
import { readJson } from "./http.ts";
import { NOTHING_KNOWN, plainText } from "./lookup.ts";
import type { Book } from "./types.ts";

const SEARCH = `query ($q: String!) { search(query: $q, query_type: "Book", per_page: 20, page: 1) { results } }`;
// One book for each number, the most popular if there are duplicates, without collections.
const SERIES = `query ($id: Int!) {
  series_by_pk(id: $id) {
    id
    name
    book_series(
      distinct_on: position
      order_by: [{ position: asc }, { book: { users_count: desc } }]
      where: {
        position: { _is_null: false }
        compilation: { _eq: false }
        book: { canonical_id: { _is_null: true }, is_partial_book: { _eq: false } }
      }
    ) {
      position
      book { id title subtitle description release_year cached_image cached_tags contributions { contribution author { name } } }
    }
  }
}`;

export class Hardcover {
  #url: string;
  #key: string;
  /** Why it isn't working, or null. Searching carries on without it. */
  problem: string | null = null;
  constructor(cfg: Config["hardcover"]) {
    this.#url = cfg.url;
    this.#key = cfg.apiKey;
  }

  async #ask(query: string, variables: object): Promise<any> {
    try {
      let res: Response;
      try {
        res = await fetch(this.#url, {
          method: "POST",
          redirect: "error",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.#key}`, "User-Agent": "Fablarr (book lookup)" },
          body: JSON.stringify({ query, variables }),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new Error("Couldn't reach it");
      }
      if (res.status === 401) throw new Error("The key was refused or has expired");
      if (res.status === 403) throw new Error("The key needs the read:catalog permission");
      if (res.status === 429) throw new Error("Too many lookups for now");
      if (!res.ok) throw new Error(`It answered with error ${res.status}`);
      const body: any = await readJson(res).catch(() => {
        throw new Error("It sent an answer Fablarr can't read");
      });
      if (!body.data) throw new Error("It didn't understand the lookup");
      this.problem = null;
      return body.data;
    } catch (e) {
      this.problem = publicMessage(e);
      throw e;
    }
  }

  async test() {
    await this.#ask("query { __typename }", {});
  }

  async find(q: string): Promise<Book[]> {
    if (!this.#key) return [];
    const { search } = await this.#ask(SEARCH, { q });
    return (search?.results?.hits ?? [])
      .map((h: any) => h.document)
      .filter((d: any) => d?.title && !d.compilation)
      .map((d: any) => book(d, d.image?.url, d.featured_series?.series, d.featured_series?.position))
      .filter((b: Book) => b.authors.length);
  }

  async series(id: number): Promise<Book[]> {
    if (!this.#key || !Number.isInteger(id)) throw new Error("Unknown series");
    const { series_by_pk: s } = await this.#ask(SERIES, { id });
    if (!s) throw new Error("Unknown series");
    return s.book_series
      .map((e: any) => book(e.book, e.book.cached_image?.url, s, e.position))
      .filter((b: Book) => b.authors.length);
  }
}

function book(d: any, cover: unknown, series: any, position: unknown): Book {
  // Other contributors, such as translators, have their role filled in.
  const authors = (d.contributions ?? [])
    .filter((c: any) => c.author?.name && (!c.contribution || c.contribution === "Author"))
    .map((c: any) => String(c.author.name));
  return {
    ...NOTHING_KNOWN,
    title: String(d.title).trim(),
    subtitle: d.subtitle ? String(d.subtitle) : null,
    authors: authors.slice(0, 5),
    series: series?.name ? String(series.name) : null,
    seriesNo: series?.name && typeof position === "number" && position >= 0 ? String(position) : null,
    seriesId: series?.name && series.id ? `hardcover:${series.id}` : null,
    year: Number(d.release_year) || null,
    cover: typeof cover === "string" && cover.startsWith("https://") ? cover : null,
    sourceId: `hardcover:${d.id}`,
    genres: (d.genres ?? d.cached_tags?.Genre?.map((g: any) => g.tag) ?? []).slice(0, 5).map(String),
    description: plainText(d.description),
    runtimeMin: d.audio_seconds ? Math.round(d.audio_seconds / 60) : null,
    recorded: d.has_audiobook === true,
  };
}
