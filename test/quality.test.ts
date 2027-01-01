import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_QUALITY, clearMatches, formatOrder, judge, rank, type Wanted } from "../src/match.ts";
import { parseResults, type Direct } from "../src/indexers.ts";
import { groupFiles, planFiles } from "../src/importer.ts";
import { improvement, upgradable } from "../src/upgrades.ts";
import type { Choosing, Kind, Release } from "../src/types.ts";
import { book, file, serveApp, setup, signedIn } from "./setup.ts";

const DAY = 86_400_000;
const want = (kind: Kind = "audiobook", o: Partial<Wanted> = {}): Wanted => ({
  kind, title: "Low Tide", subtitle: null, authors: ["Mira West"], narrators: ["Tom Reyes"], series: null, seriesNo: null, wantNarrator: null, runtimeMin: 600, ...o,
});
const quality = (o: Partial<typeof DEFAULT_QUALITY.audiobook>, kind: Kind = "audiobook"): Choosing => ({ quality: { ...DEFAULT_QUALITY, [kind]: { ...DEFAULT_QUALITY[kind], ...o } } });
/** Judges and ranks made-up releases, and gives back their sites in order. */
function order(releases: Partial<Release>[], settings: Choosing = {}, item = want()) {
  const all = releases.map((r, i) => {
    const release = { title: "Low Tide Mira West M4B", site: String(i), siteId: 1, size: 3e8, seeders: null, url: "", ...r };
    return { ...release, ...judge(release.title, item, { ...settings, ...release }) };
  });
  const sites = (list: typeof all) => list.map((r) => r.site).join("");
  return { all: sites(rank(all, item, settings)), clear: sites(clearMatches(all, item, settings)), reasons: all.map((r) => r.reasons.join("; ")) };
}
const usenet = (o: Partial<Release> = {}): Partial<Release> => ({ protocol: "usenet", published: Date.now() - 30 * DAY, ...o });

test("Usenet releases are ranked by indexer priority, grabs, age, then size", () => {
  assert.equal(order([usenet({ grabs: 3 }), usenet({ grabs: 250 }), usenet({ grabs: 40 }), usenet()]).all, "1203");
  assert.equal(order([usenet({ grabs: 9000 }), usenet({ grabs: 0, priority: 1 })]).all, "10");
  assert.equal(order([usenet({ grabs: 11, published: Date.now() - 2000 * DAY }), usenet({ grabs: 12, published: null }), usenet({ grabs: 10 })]).all, "201");
  assert.equal(order([usenet({ size: 1e8 }), usenet({ size: 4e8 })]).all, "10");
});

test("without any preferences, torrents keep their order", () => {
  const torrents = [{ title: "Low Tide Mira West MP3", seeders: 900 }, { seeders: 4, size: 9e8 }, { seeders: 5, size: 1 }, { seeders: null }, { seeders: 0 },
    { title: "Low Tide Mira West FLAC", seeders: 901 }, { seeders: 5, priority: 1, grabs: 0 }, { seeders: 5, grabs: 900 }];
  assert.deepEqual([order(torrents).all, order(torrents).clear], ["62713450", "6271"]);
});

test("indexer priority comes before seeders, but after format", () => {
  const main = { priority: 25, seeders: 3 }, backup = { priority: 30, seeders: 900 };
  assert.equal(order([backup, main, { ...main, seeders: 40 }]).clear, "210");
  assert.equal(order([backup, { ...main, title: "Low Tide Mira West MP3" }], quality({ formats: ["m4b", "mp3"] })).clear, "01");
  assert.equal(order([backup, { ...main, seeders: 0 }]).clear, "0");
});

test("chosen formats download by themselves, in the chosen order", () => {
  const list = [{ seeders: 90 }, { title: "Low Tide Mira West MP3", seeders: 5 }, { title: "Low Tide Mira West FLAC", seeders: 500 }];
  assert.equal(order(list).clear, "0");
  assert.equal(order(list, quality({ formats: ["mp3", "m4b"] })).clear, "10");
  assert.deepEqual(order(list, quality({ formats: ["mp3"] })).reasons, ["Only M4B", "", "Only FLAC"]);
  assert.deepEqual(formatOrder("audiobook", quality({ formats: ["flac", "unknown", "mp3"] })).slice(0, 3), ["flac", "mp3", "m4b"]);
  assert.equal(judge("Low Tide Mira West EPUB AZW3", want("ebook"), quality({ formats: ["azw3"] }, "ebook")).format, "azw3");
});

test("a release that doesn't state its format can be accepted, but not one in a format Fablarr can't use", () => {
  const settings = quality({ formats: ["epub", "unknown"] }, "ebook");
  const list = [{ title: "Low Tide Mira West", seeders: 50 }, { title: "Low Tide Mira West LIT", seeders: 50 }, { title: "Low Tide Mira West EPUB", seeders: 2 }];
  assert.equal(order(list, {}, want("ebook")).clear, "2");
  assert.equal(order(list, settings, want("ebook")).clear, "20");
  for (const more of ["Audiobook", "Unabridged 64kbps", "read by Tom Reyes", "10 hrs", "64k", "64kb", "10h 30m", "44 hz", "VBR", "Chapterized"])
    assert.equal(order([{ title: "Low Tide Mira West " + more, seeders: 50 }], settings, want("ebook")).clear, "", more);
  assert.equal(order([{ title: "H. Mira West - Low Tide 3 MB", seeders: 50 }], settings, want("ebook", { authors: ["H. Mira West"] })).clear, "0");
  const audio = quality({ formats: ["m4b", "unknown"] });
  for (const more of ["ebook", "e-book"]) assert.equal(order([{ title: "Low Tide Mira West " + more, seeders: 50 }], audio).clear, "", more);
  assert.equal(order([{ title: "Low Tide Mira West Unabridged Audiobook", seeders: 50 }], audio).clear, "0");
});

test("sizes outside the limits wait for a person, and the ideal size goes before seeders", () => {
  // Ten hours, so 300 MB is 30 MB an hour.
  const list = [{ size: 1e8, seeders: 90 }, { size: 3e8, seeders: 5 }, { size: 6e8, seeders: 50 }, { size: 5e9, seeders: 70 }, { size: 0, seeders: 80 }];
  const limits = quality({ smallest: 20, largest: 100 });
  assert.equal(order(list).clear, "04321");
  assert.equal(order(list, limits).clear, "21");
  assert.deepEqual(order(list, limits).reasons, ["Smaller than your limit", "", "", "Larger than your limit", "Can't check its size against your limits"]);
  assert.equal(order(list, quality({ ideal: 30 })).clear, "12034");
  assert.equal(order([{ size: 29e7, seeders: 5 }, { size: 33e7, seeders: 6 }], quality({ ideal: 29 })).clear, "10");
  assert.equal(order(list, limits, want("audiobook", { runtimeMin: null })).clear, "");
  assert.equal(order([{ title: "Low Tide Mira West EPUB", size: 3e6, seeders: 1 }], quality({ smallest: 1, largest: 5 }, "ebook"), want("ebook")).clear, "0");
  // A preferred kind of download still counts for more than the ideal size.
  assert.equal(order([usenet({ size: 3e8 }), { size: 1e9, seeders: 1 }], quality({ ideal: 30 })).all, "10");
});

test("preferred words go first and stop being a doubt, and avoided ones wait for a person", () => {
  const atmos = { title: "Low Tide Mira West M4B (Dolby Atmos)", seeders: 1 };
  assert.deepEqual(order([{ seeders: 90 }, atmos]).reasons, ["", "Extra words: dolby atmos"]);
  assert.equal(order([{ seeders: 90 }, atmos], { preferWords: ["Dolby-Atmos"] }).clear, "10");
  assert.equal(order([{ title: "Low Tide Mira West Second M4B", seeders: 1 }], { preferWords: ["second edition"] }).clear, "");
  assert.equal(judge("Low Tide Mira West Book 3 M4B", want("audiobook", { series: "Tidewater", seriesNo: "2" }), { preferWords: ["book 3"] }).verdict, "no");
  assert.equal(judge("Low Tide Part 2 M4B Mira West", want("audiobook", { series: "Tidewater", seriesNo: "2" }), { preferWords: ["part"] }).verdict, "unsure");
  for (const word of ["book", "vol", "number"]) for (const no of ["32", "3"])
    assert.notEqual(judge(`Low Tide Mira West ${word} ${no} M4B`, want("audiobook", { seriesNo: "2" }), { preferWords: [word] }).verdict, "match", word + no);
  for (const [said, avoid] of [["Audio Book", "audio book"], ["Un-Abridged", "un-abridged"], ["Unabridged", "un abridged"]])
    assert.equal(judge(`Low Tide Mira West ${said} M4B`, want(), { avoidWords: [avoid!] }).verdict, "unsure", avoid);
  const avoided = order([{ title: "Low Tide Mira West read by Tom Reyes M4B", seeders: 90 }, { seeders: 1 }], { avoidWords: ["tom reyes", "Low Tide", "..."] });
  assert.deepEqual([avoided.clear, avoided.reasons[0]], ["1", "Has words you avoid: tom reyes"]);
});

test("the poster's name at the end of a Usenet title isn't a doubt", () => {
  const verdict = (title: string, protocol: Release["protocol"], kind: Kind = "ebook") => judge(title, want(kind), { protocol }).verdict;
  for (const end of ["2019.EPUB.eBook-GRPNAME", "2019.EPUB-GRPNAME"]) {
    assert.equal(verdict("Mira.West.Low.Tide." + end, "usenet"), "match");
    assert.equal(verdict("Mira.West.Low.Tide." + end, "torrent"), "unsure");
  }
  assert.equal(verdict("Low.Tide.Mira.West.Sample.EPUB-SAMPLE_GRP", "usenet"), "unsure");
  assert.equal(verdict("Low.Tide.Mira.West.GRPNAME.EPUB-GRPNAME", "usenet"), "unsure");
  for (const name of ["NZBGeek", "PARTiSAN", "DiSCO", "BooKWoRM"]) assert.equal(verdict("Mira.West.Low.Tide.2019.EPUB-" + name, "usenet"), "match", name);
  assert.equal(verdict("Mira.West-Low.Tide-M4B-WEB-2019-GRPNAME", "usenet", "audiobook"), "match");
  for (const title of ["Mira.West.EPUB.Low.Tide-Returns", "Mira West Low Tide EPUB-Returns", "Mira.West.Low.Tide.Returns.EPUB-GRPNAME", "Mira.West.Low.Tide.EPUB-2"])
    assert.equal(verdict(title, "usenet"), "unsure", title);
  for (const end of ["Part1", "CD1", "DISC2", "Book2", "VOL2", "v2", "Sample", "SAMPLE", "preview", "Romanian", "UKRAINIAN", "Returns",
    "PartOne", "PARTII", "PartA", "Part1of3", "CD1of2", "DVD1", "S01", "SAMPLES", "Sample1", "DE", "PL"])
    assert.equal(verdict(`Mira.West.Low.Tide.2019.EPUB-${end}`, "usenet"), "unsure", end);
  assert.equal(verdict("Mira.West.Low.Tide.EPUB-German", "usenet"), "no");
});

test("indexers' download counts are read", () => {
  const item = (grabs: string) => `<item><title>Low Tide</title><enclosure url="http://news.test/file"/>${grabs}</item>`;
  const direct = { id: -1, name: "News", url: "http://news.test", protocol: "usenet", key: "private-key" } as Direct;
  const xml = `<rss><channel>${item('<newznab:attr name="grabs" value="12"/>')}${item("")}${item('<newznab:attr name="grabs" value="-4"/>')}</channel></rss>`;
  assert.deepEqual(parseResults(direct, Buffer.from(xml)).map((r) => r.grabs), [12, null, null]);
});

test("imports and upgrades follow the chosen format order", async () => {
  const files = ["Low Tide.epub", "Low Tide.azw3"].map(file);
  assert.deepEqual(planFiles("ebook", files).map((l) => l.to), ["Low Tide.epub"]);
  assert.deepEqual(planFiles("ebook", files, false, ["azw3", "epub"]).map((l) => l.to), ["Low Tide.azw3"]);
  assert.deepEqual(groupFiles("ebook", files, ["azw3", "epub"]).map((g) => g.format), ["azw3"]);
  const { app, cfg, settings } = await setup();
  const have = app.store.addItem("audiobook", { ...book("Low Tide"), narrators: ["Tom Reyes"], year: 2019, language: "English" }, "have", "/x");
  const item = { ...have, format: "mp3" };
  const title = "Low Tide Mira West Tom Reyes 2019 English M4B";
  const release = { title, size: 1, seeders: 1, site: "", siteId: 1, url: "" };
  assert.ok(improvement(item, title, {}, release));
  assert.ok(!improvement(item, title, quality({ formats: ["mp3"] }), release));
  const mp3 = title.replace("M4B", "MP3"), ogg = { ...item, format: "ogg" };
  assert.ok(!improvement(ogg, mp3, {}, { ...release, title: mp3 })); // better, but not ticked
  assert.ok(improvement(ogg, mp3, quality({ formats: ["m4b", "mp3"] }), { ...release, title: mp3 }));
  assert.ok(!improvement(item, title, { avoidWords: ["english"] }, release));
  assert.ok(!improvement({ ...item, runtimeMin: 600 }, title, quality({ smallest: 20 }), release));
  cfg.layout = { ...app.connections.media(cfg) };
  cfg.layout.audiobook = { ...cfg.layout.audiobook, upgrade: true, bin: "/bin" };
  app.store.edition = () => title.replace("M4B", "MP3");
  assert.ok(upgradable(cfg, item, app.store));
  const ready = (o: Parameters<typeof quality>[0], runtimeMin: number | null = null) => { settings(quality(o)); return upgradable(cfg, { ...item, runtimeMin }, app.store); };
  assert.ok(!ready({ formats: ["unknown"] }));
  assert.ok(!ready({ formats: ["flac"], smallest: 20 }));
  assert.ok(ready({ smallest: 20 }, 600));
  assert.ok(!improvement(item, title, quality({ formats: ["flac"] }))); // unticked before the import
  settings(quality({ formats: ["mp3"] }));
  assert.ok(!upgradable(cfg, item, app.store));
});

test("quality settings are checked, saved, and used on results already found", async () => {
  const { app, qbit } = await setup((q) => [{ title: `${q} MP3`, seeders: 9, file: "a.mp3" }, { title: `${q} M4B Atmos`, seeders: 5, file: "b.m4b" }]);
  const item = app.add("audiobook", book("Low Tide"));
  assert.equal(await app.searchAndGrab(item.id), false);
  const url = await serveApp(app);
  const save = async (data: object) => (await signedIn(url + "/api/settings", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "fablarr" }, body: JSON.stringify(data) })).status;
  const list = async () => ((await (await signedIn(`${url}/api/items/${item.id}/releases`)).json()) as any[]).map((r) => [r.format, r.verdict, r.wanted]);
  assert.deepEqual(await list(), [["m4b", "unsure", true], ["mp3", "unsure", false]]);
  for (const bad of [{ formats: [] }, { formats: ["epub"] }, { formats: ["mp3", "mp3"] }, { smallest: 5, largest: 4 }, { ideal: 9, largest: 5 }, { ideal: 1.5 }, { smallest: null }])
    assert.equal(await save(quality(bad as object)), 400, JSON.stringify(bad));
  assert.deepEqual(app.store.settings().quality, DEFAULT_QUALITY);
  assert.equal(await save({ ...quality({ formats: ["m4b", "mp3"] }), preferWords: ["Atmos"] }), 200);
  assert.deepEqual(await list(), [["m4b", "match", true], ["mp3", "match", true]]);
  assert.equal(await save({ retention: 3 }), 200); // the other tab leaves these alone
  assert.deepEqual([app.store.settings().preferWords, app.store.settings().quality!.audiobook.formats], [["Atmos"], ["m4b", "mp3"]]);
  assert.equal(await app.searchAndGrab(item.id), true);
  assert.match(qbit.torrents[0]!.name, /b|Atmos/);
});

test("a release is judged again before it's sent, in case the settings changed", async () => {
  const { app, qbit, settings } = await setup((q) => [{ title: `${q} M4B`, seeders: 9, file: "a.m4b" }, { title: `${q} MP3`, seeders: 5, file: "b.mp3" }]);
  settings(quality({ formats: ["m4b", "mp3"] }));
  const item = app.add("audiobook", book("Low Tide"));
  const fetchTorrent = app.prowlarr.fetchTorrent.bind(app.prowlarr);
  app.prowlarr.fetchTorrent = async (...args) => {
    const data = await fetchTorrent(...args);
    settings(quality({ formats: ["mp3"] }));
    return data;
  };
  assert.equal(await app.searchAndGrab(item.id), true);
  assert.deepEqual(app.store.downloads().map((d) => /MP3/.test(d.name)), [true]);
  assert.equal(qbit.torrents.length, 1);
  // Someone's own choice is never second-guessed.
  const other = app.add("audiobook", book("High Tide", { sourceId: "test:2" }));
  settings(quality({ formats: ["flac"] }));
  await app.searchAndGrab(other.id);
  await app.grab(app.results(other.id)[0]!.id);
  assert.equal(app.store.item(other.id).status, "downloading");
});
