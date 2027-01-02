import assert from "node:assert/strict";
import { test } from "node:test";
import { ownership, sameSeriesBook } from "../public/ownership.js";
import { bookKey } from "../src/lookup.ts";
import { book } from "./setup.ts";

const series = { series: "Percy Jackson and the Olympians", seriesId: "audible123", seriesNo: "3" };
const short = book("The Titan's Curse", series);
const long = book("Percy Jackson and the Titan’s Curse", { ...series, sourceId: "test:2" });

test("series titles can differ by a leading article or the start of the series name", () => {
  for (const title of ["Titan's Curse", long.title, "Percy Jackson and the Olympians: The Titan's Curse"]) {
    const listed = { ...long, title };
    assert.ok(sameSeriesBook(short, listed));
    assert.ok(sameSeriesBook(listed, short));
  }
  assert.ok(sameSeriesBook({ ...short, seriesNo: "5.1" }, { ...long, seriesNo: "5.1" }));
  for (const change of [
    { seriesId: null }, { seriesNo: null }, { seriesId: "another" }, { authors: ["Another Writer"] },
    { seriesNo: "3.1" }, { title: "The Titan" }, { title: "Percy Jackson and the Lost Hero" },
    { title: "Percy Jack and the Titan's Curse" }, { title: "Another Titan's Curse" },
    { title: long.title + " (Full-Cast Edition)" }, { title: long.title + ": A Graphic Novel" },
  ]) assert.equal(sameSeriesBook(short, { ...long, ...change }), false, JSON.stringify(change));
});

test("series pages check 5,000 books by format and exact position", () => {
  const items = Array.from({ length: 5000 }, (_, i) => {
    const b = book("The Voyage " + i, { ...series, seriesNo: String(i) });
    return { ...b, kind: "audiobook", key: bookKey(b) };
  });
  const find = ownership(items);
  for (const [i, item] of items.entries()) {
    const b = { ...item, title: "Percy Jackson and the Voyage " + i };
    const listed = { ...b, key: bookKey(b) };
    assert.equal(find("audiobook", listed), item);
    assert.equal(find("ebook", listed), undefined);
  }
});

test("an old Wanted entry cannot hide the owned copy on series pages", () => {
  const have = { ...short, kind: "audiobook", key: bookKey(short), status: "have" };
  const wanted = { ...long, kind: "audiobook", key: bookKey(long), status: "wanted" };
  for (const items of [[have, wanted], [wanted, have]])
    assert.equal(ownership(items)("audiobook", wanted), have);
  assert.equal(sameSeriesBook(book("The Last Battle", { ...series, series: "The Last Kingdom" }),
    book("The Battle", { ...series, series: "The Last Kingdom" })), false);
});

test("series prefixes respect edition subtitles and ignore ordinary catalogue labels", () => {
  for (const subtitle of ["Full-Cast Edition", "Dramatised Adaptation", "Graphic Novel", "Illustrated Edition"]) {
    assert.equal(sameSeriesBook(short, { ...long, subtitle }), false);
    assert.equal(sameSeriesBook({ ...short, subtitle }, long), false);
  }
  for (const subtitle of ["A Novel", "Percy Jackson, Book 3"])
    assert.ok(sameSeriesBook(short, { ...long, subtitle }));
  const item = { ...short, kind: "ebook", key: bookKey(short) };
  assert.equal(ownership([item])("ebook", { ...item, subtitle: "Graphic Novel" }), item);
});

test("abridgement is independent of cast and unabridged is the default", () => {
  const cast = { ...short, subtitle: "Full-Cast Unabridged Edition" };
  assert.equal(sameSeriesBook(cast, { ...long, subtitle: "Full-Cast Abridged Edition" }), false);
  assert.ok(sameSeriesBook(cast, { ...long, subtitle: "Full-Cast Edition" }));
  for (const subtitle of ["Unabridged", "Unabridged Edition"])
    assert.ok(sameSeriesBook(short, { ...long, subtitle }));
});
