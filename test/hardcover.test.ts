import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { Hardcover } from "../src/hardcover.ts";
import { merge } from "../src/lookup.ts";
import type { Book } from "../src/types.ts";
import { listen, noDetails } from "./fakes.ts";

const by = (name: string, contribution: string | null = null) => ({ contribution, author: { name } });
const doc = {
  id: "7", title: "Low Tide", release_year: 2020, compilation: false, contributions: [by("Mira Holloway"), by("Ana Poe", "Translator")],
  featured_series: { position: 1.5, series: { id: 42, name: "Tidewater" } }, image: { url: "https://img.invalid/7.jpg" },
};
let status = 200;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  assert.equal(req.headers.authorization, "Bearer k");
  res.writeHead(status);
  res.end(JSON.stringify({ data: body.includes("series_by_pk")
    ? { series_by_pk: { id: 42, name: "Tidewater", book_series: [{ position: 1, book: { ...doc, cached_image: { url: "http://plain.invalid/x.jpg" } } }] } }
    : { search: { results: { hits: [{ document: doc }, { document: { ...doc, compilation: true } }] } } } }));
});
const url = await listen(server);
after(() => server.close());

test("reads books and series", async () => {
  const h = new Hardcover({ url, apiKey: "k" });
  const found = await h.find("low tide");
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]!.authors, found[0]!.series, found[0]!.seriesNo, found[0]!.seriesId], [["Mira Holloway"], "Tidewater", "1.5", "hardcover:42"]);
  const [b] = await h.series(42);
  assert.deepEqual([b!.seriesNo, b!.cover], ["1", null]);
});

test("explains a refused key and does nothing without one", async () => {
  const h = new Hardcover({ url, apiKey: "k" });
  status = 401;
  await assert.rejects(h.find("x"));
  assert.match(h.problem!, /refused or has expired/);
  status = 200;
  await h.find("x");
  assert.equal(h.problem, null);
  assert.deepEqual(await new Hardcover({ url: "http://127.0.0.1:1", apiKey: "" }).find("x"), []);
});

test("fills in missing series and keeps one name for each", () => {
  const b = (title: string, o: Partial<Book> = {}): Book => ({ title, subtitle: null, authors: ["Mira Holloway"], narrators: [], series: null, seriesNo: null, seriesId: null, year: null, cover: null, sourceId: "x", ...noDetails, ...o });
  const hc = (n: string) => ({ series: "Tidewater Saga", seriesNo: n, seriesId: "hardcover:42" });
  const merged = merge(
    [b("One", { narrators: ["Tom Reyes"], series: "Tidewater", seriesNo: "1", seriesId: "B000000042" }), b("Two", { narrators: ["Tom Reyes"] })],
    [b("One", hc("1")), b("Two", { ...hc("9"), series: "Other", seriesId: "hardcover:9" }), b("Three", hc("3"))],
  );
  assert.deepEqual(merged.map((x) => [x.title, x.series, x.seriesNo, x.narrators.length]), [["One", "Tidewater", "1", 1], ["Two", "Other", "9", 1], ["Three", "Tidewater", "3", 0]]);
});
