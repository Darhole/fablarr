import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { alreadyLinked, linkBook, NeedsAttention, planFiles, safeName, scanLibrary, targetDir } from "../src/importer.ts";
import { testConfig } from "./fakes.ts";

const SAVE = "/host/media/Downloads/Audiobooks";
const item = { kind: "audiobook" as const, title: "The Glass Harbor", authors: ["Mira J. Holloway"], series: "Tidewater", seriesNo: "2" };
const file = (name: string) => ({ name, size: 1, wanted: true });

function setup(names: string[], over = {}) {
  const cfg = testConfig(over);
  for (const n of names) {
    const f = path.join(cfg.mediaDir, "Downloads/Audiobooks", n);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, n);
  }
  return { cfg, files: names.map(file), src: (n: string) => path.join(cfg.mediaDir, "Downloads/Audiobooks", n) };
}

test("hard-links a book and leaves the download alone", () => {
  const { cfg, files, src } = setup(["Harbor/book.m4b", "Harbor/cover.jpg", "Harbor/readme.exe"]);
  const before = statSync(src("Harbor/book.m4b"));
  const dir = linkBook(item, SAVE, files, cfg);
  assert.equal(path.relative(cfg.mediaDir, dir), "Audiobooks/Mira J. Holloway/Tidewater/02 - The Glass Harbor");
  assert.deepEqual(readdirSync(dir).sort(), ["book.m4b", "cover.jpg"]);
  const after = statSync(src("Harbor/book.m4b"));
  assert.equal(statSync(path.join(dir, "book.m4b")).ino, before.ino);
  assert.equal(after.nlink, 2);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.ok(alreadyLinked("audiobook", SAVE, files, cfg));
});

test("never touches a book folder that already exists", () => {
  const { cfg, files, src } = setup(["Harbor/book.m4b"]);
  const dir = targetDir(cfg.mediaDir, item);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "book.m4b"), "the copy I already had");
  assert.throws(() => linkBook(item, SAVE, files, cfg), /already exists/);
  assert.equal(readFileSync(path.join(dir, "book.m4b"), "utf8"), "the copy I already had");
  assert.equal(statSync(src("Harbor/book.m4b")).nlink, 1);
});

test("undoes only its own links when one fails", () => {
  const { cfg, files, src } = setup(["Harbor/book.m4b"]);
  assert.throws(() => linkBook(item, SAVE, [...files, file("Harbor/missing.jpg")], cfg));
  assert.ok(!existsSync(targetDir(cfg.mediaDir, item)));
  // Same name twice makes the second link fail after the first worked.
  assert.throws(() => linkBook(item, SAVE, [...files, file("Harbor/book.m4b")], cfg, true), /EEXIST/);
  assert.ok(!existsSync(targetDir(cfg.mediaDir, item)));
  assert.equal(statSync(src("Harbor/book.m4b")).nlink, 1);
  assert.equal(readFileSync(src("Harbor/book.m4b"), "utf8"), "Harbor/book.m4b");
});

test("keeps disc folders and reuses folder spellings", () => {
  const { cfg, files } = setup(["Harbor/Disc 1/01.mp3", "Harbor/Disc 2/01.mp3"]);
  mkdirSync(path.join(cfg.mediaDir, "Audiobooks/Mira J Holloway/tidewater"), { recursive: true });
  const dir = linkBook(item, SAVE, files, cfg);
  assert.equal(path.relative(cfg.mediaDir, dir), "Audiobooks/Mira J Holloway/tidewater/02 - The Glass Harbor");
  assert.deepEqual(readdirSync(dir).sort(), ["Disc 1", "Disc 2"]);
});

test("a leading The doesn't split a series over two folders", () => {
  const cfg = testConfig();
  mkdirSync(path.join(cfg.mediaDir, "Audiobooks/Mira J. Holloway/The Tidewater"), { recursive: true });
  assert.equal(path.relative(cfg.mediaDir, targetDir(cfg.mediaDir, item)), "Audiobooks/Mira J. Holloway/The Tidewater/02 - The Glass Harbor");
});

test("stops for anything that isn't clearly one book", () => {
  const two = [file("Set/One/a.m4b"), file("Set/Two/b.m4b")];
  assert.throws(() => planFiles("audiobook", two), /could be 2 books/);
  assert.deepEqual(planFiles("audiobook", two, true).links.map((l) => l.to), ["Disc 1/a.m4b", "Disc 2/b.m4b"]);
  assert.throws(() => planFiles("audiobook", [file("Set/One.m4b"), file("Set/Two.m4b")]), NeedsAttention);
  assert.equal(planFiles("audiobook", [file("Set/One.m4b"), file("Set/Two.m4b")], true).links.length, 2);
  assert.equal(planFiles("audiobook", [file("B/Part 1.m4b"), file("B/Part 2.m4b")]).links.length, 2);
  assert.throws(() => planFiles("audiobook", [file("notes.txt")]), /No audiobook files/);
  assert.throws(() => planFiles("audiobook", [file("../../x.m4b")], true), /unsafe/);
});

test("takes only the best ebook format", () => {
  const p = planFiles("ebook", ["B/b.pdf", "B/b.epub", "B/b.mobi", "B/cover.jpg"].map(file));
  assert.deepEqual(p.links.map((l) => l.to).sort(), ["b.epub", "cover.jpg"]);
});

test("refuses files outside Downloads", () => {
  const { cfg } = setup([]);
  const secret = path.join(cfg.mediaDir, "secret.m4b");
  writeFileSync(secret, "x");
  symlinkSync(secret, path.join(cfg.mediaDir, "Downloads/Audiobooks/link.m4b"));
  assert.throws(() => linkBook(item, SAVE, [file("link.m4b")], cfg), /normal file/);
  assert.throws(() => linkBook(item, "/host/elsewhere", [file("a.m4b")], cfg), /media folder/);
  assert.throws(() => linkBook(item, "/host/media", [file("secret.m4b")], cfg), /Downloads/);
});

test("makes safe folder names", () => {
  assert.equal(safeName("Tidewater: A/B Story?"), "Tidewater - A - B Story");
  assert.equal(safeName("J.K. Example"), "J.K. Example");
  assert.equal(safeName("../../etc"), "- .. - etc");
  assert.throws(() => safeName(".."));
});

test("reads the library back", () => {
  const { cfg, files } = setup(["Harbor/book.m4b"]);
  linkBook(item, SAVE, files, cfg);
  assert.deepEqual(scanLibrary(cfg.mediaDir, "audiobook").map((f) => [f.author, f.series, f.seriesNo, f.title]), [["Mira J. Holloway", "Tidewater", "2", "The Glass Harbor"]]);
});
