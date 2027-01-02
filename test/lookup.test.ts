import assert from "node:assert/strict";
import { test } from "node:test";
import { bookKey, fromAudible, Lookup, plainText } from "../src/lookup.ts";
import { book, serve } from "./setup.ts";

const product = (o: object) => ({ asin: "B000000001", title: "Low Tide", authors: [{ name: "Mira Holloway" }], language: "english", format_type: "unabridged", content_type: "Product", ...o });

test("prefers the series that numbers the book", () => {
  const series = [{ asin: "A", title: "Everything by Holloway", sequence: "" }, { asin: "B", title: "Tidewater", sequence: "3" }];
  const [b] = fromAudible([product({ series })]);
  assert.deepEqual([b!.series, b!.seriesNo], ["Tidewater", "3"]);
  assert.equal(fromAudible([product({ series })], "A")[0]!.series, "Everything by Holloway");
});

test("drops the narrator from titles and series", () => {
  const [b] = fromAudible([product({ title: "Low Tide (Narrated by Tom Reyes)", series: [{ asin: "B", title: "Tidewater (Narrated by Tom Reyes)", sequence: "3" }] })]);
  assert.deepEqual([b!.title, b!.series], ["Low Tide", "Tidewater"]);
});

test("reads genres and turns descriptions into plain text", () => {
  const ladder = (...names: string[]) => ({ ladder: names.map((name) => ({ name })) });
  const [b] = fromAudible([product({ category_ladders: [ladder("Children's Audiobooks", "Fantasy", "Epic"), ladder("Fantasy")], publisher_summary: "<p>One &amp; two</p><script>x</script><p>Three&#8217;s</p>" })]);
  assert.deepEqual(b!.genres, ["Children's", "Fantasy"]);
  assert.equal(b!.description, "One & two\nxThree’s");
  assert.equal(plainText("<br>"), null);
});

test("Apple Books only fills in blanks, and only for the same book", async () => {
  const item = (o: object) => ({ trackName: "Low Tide", artistName: "Mira Holloway & Bo Lee", releaseDate: "2020-01-01", genres: ["Fantasy", "Books"], trackId: 5,
    artworkUrl100: "https://img.invalid/x.jpg/100x100bb.jpg", description: "The sea and the shore, with a bit of <b>salt</b>.", ...o });
  const asked: string[] = [];
  const appleUrl = await serve((req, res) => {
    asked.push(new URL(req.url!, "http://x").searchParams.get("term")!);
    res.end(JSON.stringify({ results: [item({ description: "Das Meer und der Strand" }), item({}), item({ trackName: "Only Here" })] }));
  });
  const none = "http://127.0.0.1:1";
  const lookup = new Lookup({ audibleUrl: none, openLibraryUrl: none, appleUrl, hardcover: { url: none, apiKey: "" } });
  const [bare] = fromAudible([product({ release_date: "2019-05-05" })]);
  const full = await lookup.fillBlanks(bare!);
  assert.deepEqual([full.year, full.cover, full.genres, full.sourceId], [2019, "https://img.invalid/x.jpg/600x600bb.jpg", ["Fantasy"], bare!.sourceId]);
  assert.deepEqual(await lookup.fillBlanks({ ...bare!, title: "High Tide" }), { ...bare!, title: "High Tide" });
  assert.deepEqual((await lookup.find("low tide")).map((b) => b.title), ["Low Tide", "Only Here"]);
  assert.deepEqual(asked, ["Low Tide Mira Holloway", "High Tide Mira Holloway", "low tide"]);
});

test("a slow source is left out, and the others still count", async () => {
  const waiting: { destroy(): unknown }[] = [];
  const slow = await serve((_req, res) => waiting.push(res));
  const openLibraryUrl = await serve((_req, res) => res.end(JSON.stringify({ docs: [{ key: "/works/1", title: "Low Tide", author_name: ["Mira Holloway"] }] })));
  const start = performance.now();
  const lookup = new Lookup({ audibleUrl: slow, openLibraryUrl, appleUrl: slow, hardcover: { url: slow, apiKey: "k" } });
  assert.deepEqual((await lookup.find("low tide", 200, 100)).map((b) => b.title), ["Low Tide"]);
  assert.ok(performance.now() - start < 1000);
  assert.equal(lookup.hardcover.problem, null);
  const none = "http://127.0.0.1:1";
  await assert.rejects(new Lookup({ audibleUrl: none, openLibraryUrl: none, appleUrl: none, hardcover: { url: none, apiKey: "" } }).find("low tide"), /reach/);
  waiting.forEach((res) => res.destroy());
});

test("leaves introduction writers out of the authors", () => {
  const [b] = fromAudible([product({ authors: [{ name: "Mira Holloway" }, { name: "Ana Poe — Introduction" }, { name: "Bo Lee - translator" }] })]);
  assert.deepEqual(b!.authors, ["Mira Holloway"]);
});

test("leaves out abridged, dramatized and split editions", () => {
  assert.equal(fromAudible([product({ format_type: "abridged" }), product({ title: "Low Tide (Dramatized Adaptation)" }), product({ title: "Low Tide (1 of 3) [Dramatized Adaptation]" }), product({ language: "german" })]).length, 0);
});

test("tells books that share the start of a title apart", () => {
  assert.equal(bookKey(book("Tidewater: A Novel")), bookKey(book("Tidewater")));
  assert.equal(bookKey(book("Tidewater - First Light")), bookKey(book("Tidewater: First Light")));
  assert.notEqual(bookKey(book("Tidewater: First Light")), bookKey(book("Tidewater: Last Light")));
});

test("catalogue matching keeps separate recordings of the same title", async () => {
  const audibleUrl = await serve((_, res) => res.end(JSON.stringify({ products: [product({}), product({ asin: "B000000002" }), product({ asin: "B000000003" })] })));
  const none = "http://127.0.0.1:1";
  const appleUrl = await serve((_, res) => res.end(JSON.stringify({ results: [{ trackName: "Another Tide", description: "The sea and the shore.", artistName: "Mira Holloway", trackId: 5 }] })));
  const lookup = new Lookup({ audibleUrl, openLibraryUrl: none, appleUrl, hardcover: { url: none, apiKey: "" } });
  assert.equal((await lookup.find("Low Tide")).length, 2);
  assert.deepEqual((await lookup.find("Low Tide", undefined, undefined, true)).map(b => b.sourceId),
    ["audible:B000000001", "audible:B000000002", "audible:B000000003", "apple:5"]);
});
