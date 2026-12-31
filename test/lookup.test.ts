import assert from "node:assert/strict";
import { test } from "node:test";
import { fromAudible, plainText } from "../src/lookup.ts";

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

test("leaves introduction writers out of the authors", () => {
  const [b] = fromAudible([product({ authors: [{ name: "Mira Holloway" }, { name: "Ana Poe — Introduction" }, { name: "Bo Lee - translator" }] })]);
  assert.deepEqual(b!.authors, ["Mira Holloway"]);
});

test("leaves out abridged, dramatized and split editions", () => {
  assert.equal(fromAudible([product({ format_type: "abridged" }), product({ title: "Low Tide (Dramatized Adaptation)" }), product({ title: "Low Tide (1 of 3) [Dramatized Adaptation]" }), product({ language: "german" })]).length, 0);
});
