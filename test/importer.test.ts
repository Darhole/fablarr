import assert from "node:assert/strict";
import { existsSync, mkdirSync, renameSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { alreadyLinked, bookFacts, groupFiles, importBook, planFiles, safeName, scanLibrary, targetDir } from "../src/importer.ts";
import type { Kind } from "../src/types.ts";
import { testConfig } from "./fakes.ts";
import { book, file } from "./setup.ts";

const SAVE = "/host/media/Downloads/Audiobooks";
const item = { kind: "audiobook" as const, title: "The Glass Harbor", authors: ["Mira J. Holloway"], series: "Tidewater", seriesNo: "2" };

function setup(names: string[], folder = "Audiobooks") {
  const cfg = testConfig();
  const src = (n: string) => path.join(cfg.mediaDir, "Downloads", folder, n);
  for (const n of names) {
    const f = src(n);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, n);
  }
  return { cfg, files: names.map(name => ({ ...file(name), size: Buffer.byteLength(name) })), src };
}

test("hard-links a book and leaves the download alone", async () => {
  const { cfg, files, src } = setup(["Harbor/book.m4b", "Harbor/cover.jpg", "Harbor/readme.exe"]);
  const before = statSync(src("Harbor/book.m4b"));
  const dir = await importBook(item, SAVE, files, cfg);
  assert.equal(path.relative(cfg.mediaDir, dir), "Audiobooks/Mira J. Holloway/Tidewater/02 - The Glass Harbor");
  assert.deepEqual(readdirSync(dir).sort(), ["book.m4b", "cover.jpg"]);
  const after = statSync(src("Harbor/book.m4b"));
  assert.equal(statSync(path.join(dir, "book.m4b")).ino, before.ino);
  assert.equal(after.nlink, 2);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.ok(alreadyLinked("audiobook", SAVE, files, cfg));
});

test("never touches a book folder that already exists", async () => {
  const { cfg, files, src } = setup(["Harbor/book.m4b"]);
  const dir = targetDir(cfg, item);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "book.m4b"), "the copy I already had");
  await assert.rejects(() => importBook(item, SAVE, files, cfg), /already exists/);
  assert.equal(readFileSync(path.join(dir, "book.m4b"), "utf8"), "the copy I already had");
  assert.equal(statSync(src("Harbor/book.m4b")).nlink, 1);
});

test("undoes only its own links when one fails", async () => {
  const { cfg, files, src } = setup(["Harbor/book.m4b"]);
  await assert.rejects(() => importBook(item, SAVE, [...files, file("Harbor/missing.jpg")], cfg));
  assert.ok(!existsSync(targetDir(cfg, item)));
  // Same name twice makes the second link fail after the first worked.
  await assert.rejects(() => importBook(item, SAVE, [...files, files[0]!], cfg, true), /EEXIST/);
  assert.ok(!existsSync(targetDir(cfg, item)));
  assert.equal(statSync(src("Harbor/book.m4b")).nlink, 1);
  assert.equal(readFileSync(src("Harbor/book.m4b"), "utf8"), "Harbor/book.m4b");
});

test("keeps disc folders and reuses folder spellings", async () => {
  const { cfg, files } = setup(["Harbor/Disc 1/01.mp3", "Harbor/Disc 2/01.mp3"]);
  mkdirSync(path.join(cfg.mediaDir, "Audiobooks/Mira J Holloway/tidewater"), { recursive: true });
  const dir = await importBook(item, SAVE, files, cfg);
  assert.equal(path.relative(cfg.mediaDir, dir), "Audiobooks/Mira J Holloway/tidewater/02 - The Glass Harbor");
  assert.deepEqual(readdirSync(dir).sort(), ["Disc 1", "Disc 2"]);
});

test("a leading The doesn't split a series over two folders", () => {
  const cfg = testConfig();
  mkdirSync(path.join(cfg.mediaDir, "Audiobooks/Mira J. Holloway/The Tidewater"), { recursive: true });
  assert.equal(path.relative(cfg.mediaDir, targetDir(cfg, item)), "Audiobooks/Mira J. Holloway/The Tidewater/02 - The Glass Harbor");
});

const from = (kind: Kind, names: string[], confirmed = false) => planFiles(kind, names.map(file), confirmed).map((l) => l.from);
const to = (kind: Kind, names: string[], confirmed = false) => planFiles(kind, names.map(file), confirmed).map((l) => l.to);
const groups = (kind: Kind, names: string[]) => groupFiles(kind, names.map(file)).map((g) => g.files.join("+")).sort();
const asksAbout = (books: number, kind: Kind, names: string[], confirmed = false) =>
  assert.throws(() => planFiles(kind, names.map(file), confirmed), new RegExp(`could be ${books} books`), names.join());

test("one book goes straight in, whole", () => {
  for (const [kind, ...names] of [
    ["audiobook", "B/Low Tide.mp3"],
    ["audiobook", "B/Part 1.m4b", "B/Part 2.m4b"],
    ["audiobook", "L/Low Tide Part 1.m4b", "L/Low Tide Part 2.m4b"],
    ["audiobook", "B/Intro.mp3", "B/01 - One.mp3", "B/02 - Two.mp3", "B/03.mp3"],
    ["audiobook", "B/Tides Book 2 - 01.mp3", "B/Tides Book 2 - 02.mp3"],
    ["audiobook", "B/Disc 1/01.mp3", "B/Disc 2/01.mp3"],
    ["ebook", "Low Tide Part 1.epub", "Low Tide Part 2.epub"],
  ] as [Kind, ...string[]][]) assert.deepEqual(from(kind, names).sort(), names.sort());
});

test("takes only the best format of a book", () => {
  assert.deepEqual(to("ebook", ["B/b.pdf", "B/b.epub", "B/b.mobi", "B/cover.jpg"]), ["b.epub", "cover.jpg"]);
  assert.deepEqual(from("ebook", ["B/PDF/b.pdf", "B/EPUB/b.epub"]), ["B/EPUB/b.epub"]);
  assert.deepEqual(from("ebook", ["Low Tide.epub", "Low Tide (PDF).pdf"]), ["Low Tide.epub"]);
  assert.deepEqual(from("audiobook", ["Low Tide.m4b", "Low Tide.mp3"]), ["Low Tide.m4b"]);
  assert.deepEqual(from("audiobook", ["B/CD1/01.m4a", "B/CD1/01.mp3"]), ["B/CD1/01.mp3"]);
  assert.equal(from("ebook", ["Sea Part 1.epub", "Sea Part 2.epub", "Sea Part 1.pdf", "Sea Part 2.pdf"]).length, 2);
});

test("asks when files could be several books, and takes them as one if a person says so", () => {
  for (const names of [
    ["Set/One/a.m4b", "Set/Two/b.m4b"],
    ["Set/One.m4b", "Set/Two.m4b"],
    ["Set/One.mp3", "Set/Two.mp3"],
    ["S/Book 1 - Low Tide.mp3", "S/Book 2 - High Tide.mp3"],
    ["S/Low Tide CD1/01.mp3", "S/High Tide CD1/01.mp3"],
    ["L/01/a1.mp3", "L/02/a1.mp3"],
  ]) {
    asksAbout(2, "audiobook", names);
    assert.deepEqual(groups("audiobook", names), names.toSorted());
    assert.equal(to("audiobook", names, true).length, 2);
  }
  asksAbout(2, "audiobook", ["L/Alpha Part 1.m4b", "L/Alpha Part 2.m4b", "L/Beta Part 1.m4b", "L/Beta Part 2.m4b"]);
});

test("a second book or part in another format is never quietly left out", () => {
  for (const [kind, ...names] of [
    ["ebook", "Set/One/Alpha.pdf", "Set/Two/Beta.epub"],
    ["ebook", "Set/Alpha.pdf", "Set/Beta.epub"],
    ["ebook", "Sea Part 1.epub", "Sea Part 2.pdf"],
    ["audiobook", "Set/Alpha.m4b", "Set/Beta.mp3"],
    ["audiobook", "L/CD1/01.m4a", "L/CD2/01.mp3"],
  ] as [Kind, ...string[]][]) {
    // Not even when a person says it's all one book.
    for (const confirmed of [false, true]) asksAbout(2, kind, names, confirmed);
    assert.deepEqual(groups(kind, names), names);
  }
  asksAbout(2, "audiobook", ["B/one.m4b", "B/01.mp3", "B/02.mp3"]);
  assert.deepEqual(groups("ebook", ["Set/Alpha.pdf", "Set/Beta.epub", "Set/Beta.mobi"]), ["Set/Alpha.pdf", "Set/Beta.epub"]);
});

test("disc folders get names Silo knows, in order", () => {
  assert.deepEqual(to("audiobook", ["L/Low Tide CD1/01.mp3", "L/Low Tide CD2/01.mp3", "L/cover.jpg"]), ["Disc 1/01.mp3", "Disc 2/01.mp3", "cover.jpg"]);
  assert.deepEqual(to("audiobook", ["L/Disc 1 - Dawn/01.mp3", "L/Disc 2 - Dusk/01.mp3"]), ["Disc 1/01.mp3", "Disc 2/01.mp3"]);
  assert.deepEqual(to("audiobook", ["L/CD1/01.mp3", "L/CD2/01.mp3"]), ["CD1/01.mp3", "CD2/01.mp3"]);
  // Other folders become discs once a person says they're one book. 2 comes before 10.
  assert.deepEqual(to("audiobook", ["Set/One/a.m4b", "Set/Two/b.m4b"], true), ["Disc 1/a.m4b", "Disc 2/b.m4b"]);
  assert.deepEqual(to("audiobook", ["L/10/a1.mp3", "L/2/a1.mp3"], true), ["Disc 2/a1.mp3", "Disc 1/a1.mp3"]);
  assert.deepEqual(to("audiobook", ["Part 1/CD1/01.mp3", "Part 1/CD2/01.mp3", "Part 2/CD1/01.mp3"], true), ["Disc 1/01.mp3", "Disc 2/01.mp3", "Disc 3/01.mp3"]);
});

test("refuses a download with no book or an unsafe path", () => {
  assert.throws(() => from("audiobook", ["notes.txt"]), /No audiobook files/);
  assert.throws(() => from("audiobook", ["../../x.m4b"], true), /unsafe/);
});

test("a book in format folders goes in as one plain book", async () => {
  const { cfg, files } = setup(["Low/EPUB/Low.epub", "Low/PDF/Low.pdf", "Low/EPUB/cover.jpg", "Low/PDF/cover.jpg"], "Ebooks");
  const dir = await importBook({ kind: "ebook", ...book("Low Tide") }, "/host/media/Downloads/Ebooks", files, cfg);
  assert.deepEqual(readdirSync(dir).sort(), ["Low.epub", "cover.jpg"]);
  assert.deepEqual(scanLibrary(cfg, "ebook").map((f) => f.title), ["Low Tide"]);
  assert.equal(bookFacts(dir, "ebook").format, "epub");
});

test("a doubled leading slash on a POSIX download still maps to the same folder", async () => {
  const { cfg, files } = setup(["a.m4b"]);
  await importBook(item, "/" + SAVE, files, cfg);
});

test("refuses files outside Downloads", async () => {
  const { cfg } = setup([]);
  await assert.rejects(importBook(item, SAVE.toLowerCase(), [file("a.m4b")], cfg), /media folder/);
  const secret = path.join(cfg.mediaDir, "secret.m4b");
  writeFileSync(secret, "x");
  symlinkSync(secret, path.join(cfg.mediaDir, "Downloads/Audiobooks/link.m4b"));
  await assert.rejects(() => importBook(item, SAVE, [file("link.m4b")], cfg), /normal file/);
  await assert.rejects(() => importBook(item, "/host/elsewhere", [file("a.m4b")], cfg), /media folder/);
  await assert.rejects(() => importBook(item, "/host/media", [file("secret.m4b")], cfg), /Remote Path Mappings/);
});

test("a link inside the library can't send a book outside it", async () => {
  const { cfg, files } = setup(["a.m4b"]);
  const outside = path.join(cfg.mediaDir, "Audiobooks-archive");
  mkdirSync(outside);
  symlinkSync(outside, path.join(cfg.mediaDir, "Audiobooks/Mira West"));
  await assert.rejects(() => importBook({ kind: "audiobook", ...book("Low Tide", { series: "Tides" }) }, SAVE, files, cfg), /outside the library/);
  assert.deepEqual(readdirSync(outside), []);
});

test("makes safe folder names", () => {
  assert.equal(safeName("Tidewater: A/B Story?"), "Tidewater - A - B Story");
  assert.equal(safeName("J.K. Example"), "J.K. Example");
  assert.equal(safeName("../../etc"), "- .. - etc");
  assert.throws(() => safeName(".."));
});

test("reads the library back", async () => {
  const { cfg, files } = setup(["Harbor/book.m4b"]);
  await importBook(item, SAVE, files, cfg);
  assert.deepEqual(scanLibrary(cfg, "audiobook").map((f) => [f.author, f.series, f.seriesNo, f.title]), [["Mira J. Holloway", "Tidewater", "2", "The Glass Harbor"]]);
});

test("dots and spaces can't climb out of a folder, and huge torrents are still quick", () => {
  for (const name of [". ..", ".. .", " . . "]) assert.throws(() => safeName(name), /no usable name/);
  assert.equal(safeName(". ..Hidden"), "Hidden");
  const files = Array.from({ length: 10_000 }, (_, i) => file(`S/Title ${i >> 1} x${i >> 1}.${i % 2 ? "epub" : "pdf"}`));
  const start = performance.now();
  assert.equal(groupFiles("ebook", files).length, 5000);
  assert.ok(performance.now() - start < 1500);
});

test("neither root can redirect imports through a symbolic link", async () => {
  for (const dir of ["Downloads", "Audiobooks"]) {
    const { cfg, files, src } = setup(["book.m4b"]);
    const root = path.join(cfg.mediaDir, dir);
    renameSync(root, root + "-real");
    symlinkSync(dir === "Downloads" ? root + "-real" : src(""), root);
    await assert.rejects(() => importBook(item, SAVE, files, cfg), /folder/);
    assert.deepEqual(readdirSync(src("")), ["book.m4b"]);
    assert.equal(statSync(src("book.m4b")).nlink, 1);
  }
});

test("custom media pairs map remote paths, keep hard links and scan all naming styles", async () => {
  const { layout, folders, folderProblem } = await import("../src/media.ts");
  for (const naming of ["title", "author-title", "series"]) {
    const cfg = testConfig();
    const library = cfg.mediaDir + "/disk A/Spoken";
    const downloads = cfg.mediaDir + "/disk A/Complete";
    const remote = "/other-machine/finished";
    const data = { audiobook: { library, downloads, remote, category: "Voice", naming }, ebook: { ...folders(cfg, "ebook"), remote: "" } };
    cfg.layout = layout(cfg, data);
    mkdirSync(library, { recursive: true });
    mkdirSync(downloads, { recursive: true });
    assert.equal(folderProblem(cfg), null);
    writeFileSync(downloads + "/one.m4b", "x");
    const dir = await importBook(item, remote, [file("one.m4b")], cfg);
    assert.ok(dir.startsWith(library + "/"));
    assert.equal(statSync(downloads + "/one.m4b").ino, statSync(dir + "/one.m4b").ino);
    assert.equal(scanLibrary(cfg, "audiobook")[0]?.title, item.title);
    await assert.rejects(() => importBook(item, remote + "-elsewhere", [file("one.m4b")], cfg), /Mappings/);
    for (const bad of [downloads, downloads + "/sub", library + "/../outside", "/etc/books"])
      assert.throws(() => layout(cfg, { ...data, audiobook: { ...data.audiobook, library: bad } }));
    assert.throws(() => layout(cfg, { ...data, ebook: { ...data.ebook, remote: remote + "/child" } }));
  }
});

test("a mismatched file stops the whole import", async () => {
  const { cfg, files, src } = setup(["book.m4b", "cover.jpg"]);
  const save = SAVE;
  const wrong = files.map(f => ({ ...f }));
  wrong[1]!.size++;
  await assert.rejects(() => importBook(item, save, wrong, cfg), /file size/);
  assert.equal(statSync(src("book.m4b")).nlink, 1);
  assert.ok(!existsSync(targetDir(cfg, item)));
  assert.ok(existsSync(await importBook(item, save, files, cfg)));
});

test("copy and move check every file first, and leave unrelated downloads alone", async () => {
  const { layout, folders } = await import("../src/media.ts");
  for (const method of ["copy", "move", "fallback"] as const) {
    const { cfg, files, src } = setup(["job/book.m4b", "job/cover.jpg", "job/notes.txt"]);
    const original = statSync(src("job/book.m4b"));
    const data = { audiobook: folders(cfg, "audiobook"), ebook: folders(cfg, "ebook"), usenet: method };
    cfg.layout = layout(cfg, data);
    assert.throws(() => layout(cfg, { ...data, torrent: "move" as any }));
    const run = (list = files) => importBook(item, SAVE, list, cfg, true, "usenet");
    await assert.rejects(run([...files, files[0]!]), /EEXIST/);
    assert.ok(!existsSync(targetDir(cfg, item)));
    assert.equal(statSync(src("job/book.m4b")).ino, original.ino);
    const dir = await run();
    assert.equal(statSync(dir + "/book.m4b").ino === original.ino, method === "fallback");
    assert.equal(existsSync(src("job/book.m4b")), method !== "move");
    assert.equal(existsSync(src("job/cover.jpg")), method !== "move");
    assert.ok(existsSync(src("job/notes.txt")));
    assert.equal(readFileSync(dir + "/book.m4b", "utf8"), "job/book.m4b");
  }
});

test("a stopped copy is invisible even with a complete disc, and isn't reused", async () => {
  const { cfg, files } = setup(["book.m4b"]);
  const dir = targetDir(cfg, item);
  mkdirSync(dir + "/Disc 1", { recursive: true });
  writeFileSync(dir + "/.fablarr-incomplete", "");
  writeFileSync(dir + "/Disc 1/track.mp3", "partial");
  assert.deepEqual(scanLibrary(cfg, "audiobook"), []);
  await assert.rejects(importBook(item, SAVE, files, cfg), /Unfinished copy/);
  assert.equal(readFileSync(dir + "/Disc 1/track.mp3", "utf8"), "partial");
});

test("a rejected commit leaves the originals in place even with Move", async () => {
  const { cfg, files, src } = setup(["book.m4b"]);
  const { folders } = await import("../src/media.ts");
  cfg.layout = { audiobook: folders(cfg, "audiobook"), ebook: folders(cfg, "ebook"), usenet: "move" };
  await assert.rejects(importBook(item, SAVE, files, cfg, true, "usenet", () => { throw new Error("cancelled"); }), /cancelled/);
  assert.ok(existsSync(src("book.m4b")));
  assert.ok(!existsSync(targetDir(cfg, item)));
});

test("Windows mappings keep the local mount absolute and reject traversal and adjacent folders", async () => {
  const { layout, folders } = await import("../src/media.ts");
  const { cfg, files } = setup(["a.m4b"]);
  const audiobook = { ...folders(cfg, "audiobook"), remote: "D:/Books" };
  const ebook = { ...folders(cfg, "ebook"), remote: "\\\\Server\\Share\\Books" };
  cfg.layout = layout(cfg, { audiobook, ebook });
  for (const remote of ["D:Books", "D:\\Books\\..\\Books", "\\\\server", "\\\\server\\share\\..", "D:\\"])
    assert.throws(() => layout(cfg, { audiobook: { ...audiobook, remote }, ebook }));
  assert.throws(() => layout(cfg, { audiobook, ebook: { ...ebook, remote: "d:\\BOOKS\\nested" } }));
  assert.throws(() => layout(cfg, { audiobook: { ...audiobook, downloads: "C:/Files" }, ebook }));
  for (const dir of ["D:/Books2", "D:/Other", "D:/Other\\..\\Books", "E:/Books", "/Books"])
    await assert.rejects(importBook(item, dir, files, cfg), /Mappings|client path/);
  for (const name of ["..\\Books\\a.m4b", "D:\\Books\\a.m4b", "\\a.m4b"])
    await assert.rejects(importBook(item, "d:/Books", [{ ...files[0]!, name }], cfg), /unsafe/i);
  await importBook(item, "d:\\BOOKS", files, cfg);
});
