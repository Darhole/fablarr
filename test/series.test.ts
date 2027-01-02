// Correcting library books by hand, and moving whole series.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { App } from "../src/app.ts";
import { identity } from "../src/transfer.ts";
import { norm } from "../public/ownership.js";
import { book, harbor, serveApp, setup, signedIn } from "./setup.ts";

const heroes = (title: string, seriesNo: string | null, o = {}) =>
  book(title, { series: "Heroes Of Olympus", seriesNo, seriesId: "H1", ...o });
const release = (title: string) => ({ title, verdict: "match" as const, seeders: 1, format: "m4b", reasons: [], site: "x", siteId: 1, size: 1, url: "http://hidden.invalid/" });

/** One scanned book, North, with its details file on. */
async function scanned() {
  const { app, cfg } = await setup();
  const dir = cfg.mediaDir + "/Audiobooks/Mira West/North";
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + "/book.m4b", "original");
  app.scan();
  await app.saveLayout({ ...app.connections.media(cfg), saveDetails: true });
  return { app, cfg, dir, id: app.store.items()[0]!.id, file: dir + "/metadata.opf" };
}

test("editing a library book keeps its recording, files and folder, and updates its details file", async () => {
  const { app, cfg, dir, id, file } = await scanned();
  await app.matchBook(id, { ...harbor, seriesId: "T1", sourceId: "audible:B000000002", subtitle: "A Novel", cover: "https://example.invalid/c", description: "At sea." });
  const before = app.store.item(id), stamp = identity(dir + "/book.m4b");
  const url = await serveApp(app) + "/api/items/" + id + "/details";
  const post = (data: object) => signedIn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  assert.equal((await post({ title: "The Glass Harbour", author: "Mira Holloway", series: "Tidewater", seriesNo: "3.1" })).status, 200);
  assert.deepEqual(app.store.item(id), { ...before, title: "The Glass Harbour", authors: ["Mira Holloway"], seriesNo: "3.1", size: app.store.item(id).size });
  assert.match(readFileSync(file, "utf8"), /"calibre:series" content="Tidewater"\/>\n.*"calibre:series_index" content="3.1"/);
  assert.equal(identity(dir + "/book.m4b"), stamp);
  assert.equal((await post({ title: "The Glass Harbour", author: "Mira Holloway", series: "Tidewater", seriesNo: "three" })).status, 400);

  // A restart and a folder moved by hand keep it.
  const moved = cfg.mediaDir + "/Audiobooks/Mira West/Sea/01 - North";
  mkdirSync(cfg.mediaDir + "/Audiobooks/Mira West/Sea");
  renameSync(dir, moved);
  const restarted = new App(cfg);
  restarted.scan();
  assert.deepEqual(restarted.store.items().map(i => [i.id, i.title, i.seriesNo, i.path, i.status]), [[id, "The Glass Harbour", "3.1", moved, "have"]]);
});

test("a later lookup fills in a book edited before its first one, but not what was left blank", async () => {
  for (const [series, seriesNo] of [["Sea", "4"], [null, null], ["Sea", null]] as const) {
    const { app, id } = await scanned();
    app.lookup.find = async () => [{ ...harbor, title: "South", authors: ["Mira West"], series: "Ocean", seriesNo: "9", seriesId: "O1", narrators: ["Tom Reyes"] }];
    app.lookup.fillBlanks = async b => b;
    const late = app.fillDetails(); // it's looking up the old title
    await app.setDetails(id, { title: "South", authors: ["Mira West"], series, seriesNo });
    await late;
    await app.fillDetails(Date.now() + 7_200_000);
    const item = app.store.item(id);
    assert.deepEqual([item.title, item.series, item.seriesNo], ["South", series, seriesNo]);
    if (seriesNo) assert.deepEqual(item.narrators, ["Tom Reyes"]);
  }
});

test("a first lookup keeps the series and folder of a book that was edited or merged", async () => {
  const { app, cfg, dir, id } = await scanned();
  app.lookup.find = async () => ["South", "North"].map(t => book(t, { series: "Ocean", seriesNo: "9", seriesId: "O1", narrators: ["Tom Reyes"] }));
  app.store.addItem("audiobook", heroes("The Lost Hero", "1", { genres: ["Myth"], cover: "https://example.invalid/c", description: "x" }), "have", "/h");
  await app.setDetails(id, { title: "South", authors: ["Mira West"], series: "Sea", seriesNo: "4" });
  await app.mergeSeries("Sea", "Heroes Of Olympus");
  await app.fillDetails();
  const item = app.store.item(id);
  assert.deepEqual([item.narrators, item.series, item.seriesNo, item.seriesId, item.matchedFolder?.path], [["Tom Reyes"], "Heroes Of Olympus", "4", "H1", dir]);
  const moved = cfg.mediaDir + "/Audiobooks/Mira West/Sea/01 - North";
  mkdirSync(cfg.mediaDir + "/Audiobooks/Mira West/Sea");
  renameSync(dir, moved);
  app.scan();
  assert.deepEqual(app.store.items().filter(i => i.status === "have").map(i => [i.id, i.title, i.path]), [[id, "South", moved]]);
});

test("saving blanks unchanged during the first lookup keeps them blank", async () => {
  const { app, id } = await scanned();
  const found = Promise.withResolvers<ReturnType<typeof book>[]>();
  app.lookup.find = () => found.promise;
  const late = app.fillDetails();
  await app.setDetails(id, { title: "North", authors: ["Mira West"], series: null, seriesNo: null });
  found.resolve([heroes("North", "9")]);
  await late;
  assert.equal(app.store.item(id).series, null);
});

test("merging takes the exact name, spaces included", async () => {
  const { app } = await setup();
  const sea = app.store.addItem("audiobook", book("North", { series: "Sea", seriesNo: "1" }), "have", "/n");
  const spaced = app.store.addItem("audiobook", book("South", { series: "Sea ", seriesNo: "2" }), "have", "/s");
  const url = await serveApp(app) + "/api/series/merge";
  const post = (into: string) => signedIn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "Sea ", into }) });
  assert.equal((await post("Ocean")).status, 200);
  assert.deepEqual([app.store.item(sea.id).series, app.store.item(spaced.id).series], ["Sea", "Ocean"]);
});

test("an edit can't make two books the same, or change one that's arriving", async () => {
  const { app, id } = await scanned();
  app.store.addItem("audiobook", book("South"), "wanted", null);
  const before = app.store.item(id);
  const change = { title: "South", authors: ["Mira West"], series: null, seriesNo: null };
  await assert.rejects(app.setDetails(id, change), /already on the list/);
  app.store.saveDownload({ hash: "a".repeat(40), name: "North", kind: "audiobook", status: "downloading", itemId: id, note: null, progress: 0.5 });
  await assert.rejects(app.setDetails(id, { ...change, title: "East" }), /downloading/);
  assert.deepEqual(app.store.item(id), before);
});

test("a book put in a series by hand gets its catalogue ID, its own kind first", async () => {
  const { app, id } = await scanned();
  app.store.addItem("ebook", heroes("The Lost Hero", "1", { seriesId: "E1" }), "have", "/e");
  await app.setDetails(id, { title: "North", authors: ["Mira West"], series: "Heroes Of Olympus", seriesNo: "2" });
  assert.equal(app.store.item(id).seriesId, "E1");
  await app.setDetails(id, { title: "North", authors: ["Mira West"], series: "My own", seriesNo: "1" });
  assert.equal(app.store.item(id).seriesId, null);
  app.store.addItem("audiobook", heroes("The Mark of Athena", "3"), "have", "/a");
  const wanted = app.add("audiobook", book("The House of Hades"));
  await app.setDetails(wanted.id, { title: wanted.title, authors: wanted.authors, series: "Heroes Of Olympus", seriesNo: "4" });
  assert.equal(app.store.item(wanted.id).seriesId, "H1");
});

test("merging moves both kinds and every status, and leaves downloads alone", async () => {
  const { app, id, file } = await scanned();
  const store = app.store;
  await app.matchBook(id, heroes("The Lost Hero", "1", { subtitle: "Book One" }));
  const ebook = store.addItem("ebook", heroes("The Lost Hero", "1", { seriesId: "E1" }), "have", "/e");
  const wanted = store.addItem("audiobook", heroes("The Mark of Athena", "3"), "wanted", null);
  store.setReleases(wanted.id, [release("The Mark of Athena by Mira West")]);
  const going = store.addItem("audiobook", heroes("The House of Hades", "4"), "wanted", null);
  const missing = store.addItem("audiobook", heroes("The Blood of Olympus", "5"), "wanted", null);
  for (const [item, hash] of [[going, "a"], [missing, "b"]] as const)
    store.saveDownload({ hash: hash.repeat(40), name: item.title, kind: "audiobook", status: "downloading", itemId: item.id, note: null, progress: 0.5 });
  store.updateItem(going.id, { status: "downloading" });
  const gone = { status: "attention", note: "It's no longer in the download client" } as const;
  store.saveDownload({ ...store.downloads().find(d => d.itemId === missing.id)!, ...gone });
  store.updateItem(missing.id, gone);
  const other = store.addItem("audiobook", book("The Son of Neptune", { series: "The Heroes of Olympus", seriesNo: "2", seriesId: "H2" }), "have", "/s");
  const before = store.items(), downloads = store.downloads();

  const url = await serveApp(app) + "/api/series/merge";
  const post = (from: string, into: string) => signedIn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from, into }) });
  const answer = await post("Heroes Of Olympus", "The Heroes of Olympus");
  assert.deepEqual([answer.status, await answer.json()], [200, { moved: 5 }]);
  assert.deepEqual(store.items(), before.map(i => i.id === other.id ? i : { ...i, series: "The Heroes of Olympus", seriesId: "H2", size: store.item(i.id).size }));
  assert.deepEqual(store.downloads(), downloads);
  assert.equal(app.results(wanted.id).length, 1);
  assert.match(readFileSync(file, "utf8"), /"calibre:series" content="The Heroes of Olympus"/);
  assert.equal((await post("Heroes Of Olympus", "The Heroes of Olympus")).status, 400); // nothing left there
  assert.equal((await post("The Heroes of Olympus", "The Heroes of Olympus")).status, 400);

  // A new name keeps the catalogue's ID, so missing books can still be found.
  await app.mergeSeries("The Heroes of Olympus", "Olympus");
  assert.deepEqual([...new Set(store.items().map(i => i.series + " " + i.seriesId))], ["Olympus H2"]);
  assert.equal(store.item(ebook.id).seriesNo, "1");
});

test("the merge form suggests the same series under another name, sends the exact old one and opens the new one", async () => {
  const source = readFileSync(new URL("../public/library.js", import.meta.url), "utf8");
  const code = /function mergeSeries\([\s\S]*?\n}\n/.exec(source)![0];
  const input = { value: "", focus() {} }, location = { hash: "#library?series=Heroes+Of+Olympus+" };
  let submit: (e: object) => Promise<void>, sent: unknown, offered: string;
  const items = ["Heroes Of Olympus ", "Tidewater", "The Heroes of Olympus"].map(series => ({ series, status: "have" }));
  runInNewContext(code + 'mergeSeries("Heroes Of Olympus ")', {
    state: { items }, norm, location, URLSearchParams, sortName: (n: string) => n.replace(/^(an?|the)\s+/i, ""),
    h: (_tag: string, props: any) => { if (props.onsubmit) submit = props.onsubmit; return {}; },
    seriesInput: (props: any) => { offered = input.value = props.value; return [input, {}]; },
    api: async (_m: string, path: string, data: object) => { sent = { path, ...data }; return { moved: 1 }; },
    route: (_p: unknown, { series }: any) => "#library?series=" + series,
    button() {}, count() {}, toast() {}, openDialog() {}, closeDialog() {}, refresh() {},
  });
  assert.equal(offered!, "The Heroes of Olympus");
  await submit!({ preventDefault() {} });
  assert.deepEqual(sent, { path: "/series/merge", from: "Heroes Of Olympus ", into: "The Heroes of Olympus" });
  assert.equal(location.hash, "#library?series=The Heroes of Olympus");
});
