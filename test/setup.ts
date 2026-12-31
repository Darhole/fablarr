// What most tests start from: an app with a pretend Prowlarr and qBittorrent, both closed when the tests end.
import { createServer, type RequestListener } from "node:http";
import { after } from "node:test";
import { siteIdentity } from "../src/prowlarr.ts";
import { App } from "../src/app.ts";
import { NOTHING_KNOWN } from "../src/lookup.ts";
import { createWebServer } from "../src/server.ts";
import type { Settings } from "../src/store.ts";
import type { Book } from "../src/types.ts";
import { fakeProwlarr, fakeQbit, listen, testConfig, type FakeRelease, type FakeTorrent } from "./fakes.ts";

const open: { close(): unknown }[] = [];
after(() => open.forEach((s) => s.close()));

export const book = (title: string, o: Partial<Book> = {}): Book => ({ ...NOTHING_KNOWN, title, authors: ["Mira West"], sourceId: "test:1", ...o });
export const harbor = book("The Glass Harbor", { authors: ["Mira J. Holloway"], narrators: ["Tom Reyes"], series: "Tidewater", seriesNo: "2", year: 2019 });
export const file = (name: string) => ({ name, size: 1, wanted: true });

export async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  open.push(server);
  return listen(server);
}
/** Opens the app's web page and API. */
export function serveApp(app: App): Promise<string> {
  const server = createWebServer(app);
  open.push(server);
  return listen(server);
}

/** Without `results`, every search finds one clear match. Site 1 is switched on. */
export async function setup(results: (q: string) => FakeRelease[] = (q) => [{ title: `${q} M4B`, seeders: 5, file: `${q}.m4b` }]) {
  const prowlarr = await fakeProwlarr(results);
  const qbit = await fakeQbit();
  open.push(prowlarr, qbit);
  const cfg = testConfig({ prowlarr: { url: prowlarr.url, apiKey: "test-key" }, qbit: { url: qbit.url, apiKey: "", username: "u", password: "pw" } });
  const app = new App(cfg);
  const settings = (o: Partial<Settings> = {}) => app.store.saveSettings({ autoSearch: false, siteIds: [1], identities: { 1: siteIdentity({ name: "Example Books" }) }, ignoreWords: [], ...o });
  settings();
  return { app, cfg, prowlarr, qbit, settings };
}

/** Adds an audiobook torrent by hand, as if in qBittorrent itself. */
export function addByHand(qbit: { torrents: FakeTorrent[] }, letter: string, name: string): FakeTorrent {
  const t = { hash: letter.repeat(40), name, category: "Audiobooks", save_path: "/host/media/Downloads/Audiobooks", progress: 0, state: "downloading", files: [] };
  qbit.torrents.push(t);
  return t;
}

export const owner = "Basic " + btoa("owner:test-owner");
export function signedIn(url: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", owner);
  return fetch(url, { ...init, headers });
}
