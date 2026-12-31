import assert from "node:assert/strict";
import { test } from "node:test";
import { fromAudible } from "../src/lookup.ts";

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

test("leaves out abridged, dramatized and split editions", () => {
  assert.equal(fromAudible([product({ format_type: "abridged" }), product({ title: "Low Tide (Dramatized Adaptation)" }), product({ title: "Low Tide (1 of 3) [Dramatized Adaptation]" }), product({ language: "german" })]).length, 0);
});
