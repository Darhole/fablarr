import { clientPath } from "./client-path.ts";
import { posix } from "node:path";
import { readFileSync } from "node:fs";

/** Reads NAME, or the file named by NAME_FILE, so secrets can stay out of the environment. */
function read(name: string, fallback = ""): string {
  const file = process.env[`${name}_FILE`];
  return file ? readFileSync(file, "utf8").trim() : (process.env[name] ?? fallback);
}

/** Thrown by everything that could lead to a tracker while the lock is on. */
export class Locked extends Error {
  constructor() {
    super("Searching and downloading are locked");
  }
}

export interface Config {
  /** On unless TRACKER_ACCESS is exactly "on". The web page can't change it. */
  locked: boolean;
  layout?: import("./media.ts").Layout;
  client?: string;
  usenet?: import("./usenet.ts").Usenet;
  fixed?: string[];
  port: number;
  bind: string;
  dataDir: string;
  /** Media folder as this app sees it, and as clients see it before any per-type path overrides. */
  mediaDir: string;
  qbitMediaDir: string;
  /** Extra names it may be opened with. Addresses, localhost and .local names always work. */
  allowedHosts: string[];
  password: string;
  prowlarr: { url: string; apiKey: string };
  qbit: { url: string; apiKey: string; username: string; password: string };
  audibleUrl: string;
  openLibraryUrl: string;
  appleUrl: string;
  discordUrl: string;
  /** Optional. Without a key, Hardcover is left out. */
  hardcover: { url: string; apiKey: string };
}

export function loadConfig(): Config {
  const raw = read("MEDIA_DIR", "/mnt/media");
  if (!raw.startsWith("/") || raw.split("/").includes(".."))
    throw new Error("Use a full path inside Fablarr for MEDIA_DIR, starting with / and without ..");
  const mediaDir = posix.normalize(raw);
  return {
    fixed: Object.keys(process.env).map(name => name.replace(/_FILE$/, "")),
    locked: process.env.TRACKER_ACCESS !== "on",
    port: Number(read("PORT", "8787")),
    bind: read("BIND", "127.0.0.1"),
    dataDir: read("DATA_DIR", "/config"),
    mediaDir,
    qbitMediaDir: clientPath(read("QBIT_MEDIA_DIR", mediaDir)),
    allowedHosts: read("ALLOWED_HOSTS").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
    password: read("APP_PASSWORD"),
    prowlarr: { url: read("PROWLARR_URL", "http://prowlarr:9696"), apiKey: read("PROWLARR_API_KEY") },
    qbit: {
      url: read("QBIT_URL", "http://host.docker.internal:8080"),
      apiKey: read("QBIT_API_KEY"),
      username: read("QBIT_USERNAME"),
      password: read("QBIT_PASSWORD"),
    },
    audibleUrl: "https://api.audible.com",
    openLibraryUrl: "https://openlibrary.org",
    appleUrl: "https://itunes.apple.com",
    discordUrl: "https://discord.com",
    hardcover: {
      url: "https://api.hardcover.app/v1/graphql",
      apiKey: read("HARDCOVER_API_KEY").replace(/^Bearer\s+/i, ""),
    },
  };
}

export const CATEGORY = { audiobook: "Audiobooks", ebook: "Ebooks" } as const;
