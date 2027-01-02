export type Kind = "audiobook" | "ebook";

/** What a book lookup returns. */
export interface Book {
  title: string;
  subtitle: string | null;
  authors: string[];
  narrators: string[];
  series: string | null;
  seriesNo: string | null;
  seriesId: string | null;
  year: number | null;
  cover: string | null;
  sourceId: string;
  genres: string[];
  description: string | null;
  runtimeMin: number | null;
  publisher: string | null;
  language: string | null;
  /** The catalogue says there's a recording. */
  recorded?: boolean;
}

export type ItemStatus = "wanted" | "downloading" | "attention" | "have";

/** One edition (audiobook or ebook) of a book the app keeps track of. */
export interface Item extends Book {
  /** Folder evidence from before a manual catalogue match. */
  matchedFolder?: { path: string; title: string; node: string };
  /** What the catalogue calls it, if that was changed by hand. Under this name it's still a book you own. */
  was?: Pick<Book, "title" | "subtitle" | "authors" | "series" | "seriesNo" | "seriesId">;
  id: number;
  kind: Kind;
  wantNarrator: string | null;
  status: ItemStatus;
  path: string | null;
  note: string | null;
  addedAt: number;
  lastSearch: number | null;
  /** Of the files in the library. */
  format: string | null;
  size: number | null;
}

export type DownloadStatus = "downloading" | "imported" | "attention" | "unmatched" | "ignored";

export interface Download {
  hash: string;
  kind: Kind;
  itemId: number | null;
  name: string;
  status: DownloadStatus;
  progress: number;
  note: string | null;
}

/** A result from Prowlarr or a direct indexer. The page never receives the download URL. */
export interface Release {
  infoHash?: string;
  title: string;
  site: string;
  siteId: number;
  protocol?: "torrent" | "usenet";
  priority?: number;
  minimum?: number;
  password?: boolean;
  size: number;
  /** Null when the site doesn't say. */
  seeders: number | null;
  /** How many times it was downloaded through the indexer, if it says. */
  grabs?: number | null;
  /** When it was uploaded, if the site says. */
  published?: number | null;
  url: string;
}

export type Verdict = "match" | "unsure" | "no";
export interface Judgement {
  verdict: Verdict;
  format: string | null;
  reasons: string[];
}

/** What someone wants for audiobooks or for ebooks. */
export interface Quality {
  /** What may download without asking, best first. "unknown" is a release that doesn't say. */
  formats: string[];
  /** In MB per hour for audiobooks and MB for ebooks. 0 is no limit or no preference. */
  smallest: number;
  ideal: number;
  largest: number;
}
/** The settings that decide between releases. */
export interface Choosing {
  preference?: "torrent" | "usenet" | "none";
  quality?: Record<Kind, Quality>;
  /** Words in release titles that mean nothing, such as "freeleech". */
  ignoreWords?: string[];
  /** Releases with these go first. */
  preferWords?: string[];
  /** Releases with these wait for a person. */
  avoidWords?: string[];
}
