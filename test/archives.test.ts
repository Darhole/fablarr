import assert from "node:assert/strict";
import nodeFs, { readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { downloadFiles } from "../src/archives.ts";
import { entries } from "../src/zip.ts";
import { finish, testConfig } from "./fakes.ts";
import { addByHand, book, setup } from "./setup.ts";
import { zip } from "./zip.ts";

async function download(data?: Buffer, names = ["Tide/book.zip"]) {
  const { app, cfg, qbit } = await setup();
  const item = app.add("audiobook", book("Low Tide"));
  const t = addByHand(qbit, "a", "Low Tide Mira West M4B");
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, names);
  const root = cfg.mediaDir + "/Downloads/Audiobooks/";
  if (data) {
    writeFileSync(root + names[0], data);
    t.files[0]!.size = data.length;
  }
  await app.checkDownloads();
  return { app, cfg, qbit, item, t, root };
}

test("imports deflated audio and a stored cover, leaving only the original zip in Downloads", async () => {
  const data = zip(["CD1/01.mp3", "cover.jpg", "run.exe"]);
  const { app, item, root } = await download(data);
  const done = app.store.item(item.id);
  assert.equal(done.status, "have", done.note ?? "");
  assert.deepEqual(readdirSync(done.path!).sort(), ["CD1", "cover.jpg"]);
  assert.equal(readFileSync(done.path + "/CD1/01.mp3", "utf8"), "contents of CD1/01.mp3");
  assert.equal(readFileSync(done.path + "/cover.jpg", "utf8"), "contents of cover.jpg");
  assert.deepEqual(readdirSync(root + "Tide"), ["book.zip"]);
  assert.deepEqual(readFileSync(root + "Tide/book.zip"), data);
});

test("Match files can pick one book in a zip without unpacking the others", async () => {
  const { app, item, t } = await download(zip(["Low.m4b", "High.m4b", "cover.jpg"]));
  assert.match(app.store.item(item.id).note!, /2 books/);
  const { groups } = await app.contents(t.hash);
  assert.equal(groups.length, 2);
  await app.assign(t.hash, item.id, groups[1]!.files);
  assert.deepEqual(readdirSync(app.store.item(item.id).path!), ["High.m4b"]);
});

test("rejects hostile directory entries before extracting anything", async () => {
  const file = testConfig().dataDir + "/bad.zip";
  for (const data of [
    ...["/x", "../x", "a/../x", "a\\x", "C:x", "C:/x", "dir/d:x", "d.zip", "x.rar", "a//x"].map(n => zip([n])),
    zip(["a.epub", "A.epub"]), zip(["x"], (_, c) => c.writeUInt16LE(1, 8)),
    ...[0xa000, 0x1000, 0x6000].map(mode => zip(["x"], (_, c) => c.writeUInt16LE(mode, 40))),
    zip(["x"], (_, c) => c.writeUInt32LE(100000, 24)),
    zip(Array.from({ length: 5001 }, (_, i) => String(i))),
    zip(["x"]).subarray(0, 30),
  ]) {
    writeFileSync(file, data);
    await assert.rejects(entries(file, data.length));
  }
});

test("bad CRC, local header or actual size rolls back scratch files", async () => {
  for (const data of [
    zip(["x.m4b"], (_, c) => c.writeUInt32LE(1, 16)),
    zip(["x.m4b"], (l) => l.writeUInt16LE(1, 6)),
    zip(["x.m4b"], (_, c) => c.writeUInt32LE(1, 24)),
  ]) {
    const { app, cfg, item, root } = await download(data);
    assert.equal(app.store.item(item.id).status, "attention");
    assert.ok(!readdirSync(cfg.mediaDir + "/Audiobooks").some(n => n.startsWith(".")));
    assert.deepEqual(readFileSync(root + "Tide/book.zip"), data);
  }
});

test("restart removes interrupted zip output only", () => {
  const cfg = testConfig();
  const dir = cfg.mediaDir + "/Ebooks/";
  writeFileSync(dir + ".fablarr-zip-12345678-1234-1234-1234-123456789abc.partial", "unfinished");
  writeFileSync(dir + ".other.partial", "keep");
  new App(cfg);
  assert.deepEqual(readdirSync(dir), [".other.partial"]);
});

test("rar looks only inside its own folder and waits for extraction", async ctx => {
  const { app, item, root, t } = await download(undefined, ["Tide/book.rar", "Tide/cover.jpg"]);
  assert.match(app.store.item(item.id).note!, /Extract/);
  writeFileSync(root + "other.m4b", "other");
  writeFileSync(root + "Tide/book.m4b", "audio");
  await assert.rejects(app.contents(t.hash), /Wait/);
  const later = Date.now() + 65000;
  ctx.mock.method(Date, "now", () => later);
  const { groups } = await app.contents(t.hash);
  assert.deepEqual(groups.map(g => g.files), [["Tide/book.m4b"]]);
  await app.assign(t.hash, item.id, groups[0]!.files);
  assert.equal(app.store.item(item.id).status, "have");
  assert.deepEqual(readdirSync(app.store.item(item.id).path!).sort(), ["book.m4b", "cover.jpg"]);
  symlinkSync(root, root + "Tide/link");
  await assert.rejects(app.contents(t.hash), /real files/);
});

test("a single-file rar never scans a shared folder", async () => {
  const { app, t, root } = await download(undefined, ["book.rar"]);
  writeFileSync(root + "other.m4b", "other");
  await assert.rejects(app.contents(t.hash), /own torrent folder/);
});

test("doesn't take a book from another torrent sharing the rar folder", async () => {
  const { app, cfg, qbit, t } = await download(undefined, ["Tide/book.rar", "Tide/book.r00"]);
  const other = addByHand(qbit, "b", "Another book");
  finish(other, cfg.mediaDir, cfg.qbitMediaDir, ["Tide/other.m4b"]);
  await assert.rejects(app.contents(t.hash), /separate folder/);
});

test("ZIP64 sizes and directory offsets work with a small book", async () => {
  const data = zip(["book.m4b"]);
  const footer = data.subarray(-22);
  const start = footer.readUInt32LE(16);
  const central = data.subarray(start, -22);
  const extra = Buffer.alloc(28);
  extra.writeUInt16LE(1);
  extra.writeUInt16LE(24, 2);
  for (const [i, at] of [24, 20, 42].entries()) {
    extra.writeBigUInt64LE(BigInt(central.readUInt32LE(at)), 4 + i * 8);
    central.writeUInt32LE(0xffffffff, at);
  }
  central.writeUInt16LE(extra.length, 30);
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50);
  record.writeBigUInt64LE(44n, 4);
  record.writeBigUInt64LE(1n, 24);
  record.writeBigUInt64LE(1n, 32);
  record.writeBigUInt64LE(BigInt(central.length + extra.length), 40);
  record.writeBigUInt64LE(BigInt(start), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50);
  locator.writeBigUInt64LE(BigInt(start + central.length + extra.length), 8);
  locator.writeUInt32LE(1, 16);
  footer.fill(255, 8, 20);
  const { app, item } = await download(Buffer.concat([data.subarray(0, -22), extra, record, locator, footer]));
  const done = app.store.item(item.id);
  assert.equal(done.status, "have", done.note ?? "");
  assert.equal(readFileSync(done.path + "/book.m4b", "utf8"), "contents of book.m4b");
});

test("a single rar inside a torrent folder works with either client path layout", async ctx => {
  const { app, cfg, root, t } = await download(undefined, ["Tide/book.rar"]);
  writeFileSync(root + "Tide/book.m4b", "audio");
  const later = Date.now() + 65000;
  ctx.mock.method(Date, "now", () => later);
  assert.deepEqual((await app.contents(t.hash)).groups[0]!.files, ["Tide/book.m4b"]);
  const job = (await app.downloader.all!())[0]!;
  const files = [{ name: "book.rar", size: t.files[0]!.size, wanted: true }];
  const result = await downloadFiles(cfg, "audiobook", app.downloader,
    { ...job, savePath: job.savePath + "/Tide", ownDirectory: true }, files, app.store);
  assert.deepEqual(result.files.map(f => f.name), ["book.m4b"]);
});

test("Docker Desktop can renumber a staged file and its link during import", async ctx => {
  const real = nodeFs.lstatSync;
  let n = 0n;
  ctx.mock.method(nodeFs, "lstatSync", (file: string, options: any) => {
    const stat: any = real(file, options);
    if (options?.bigint && (file.endsWith(".partial") || file.endsWith(".m4b"))) stat.ino += ++n;
    return stat;
  });
  syncBuiltinESMExports();
  ctx.after(() => { ctx.mock.restoreAll(); syncBuiltinESMExports(); });
  const { app, item } = await download(zip(["book.m4b"]));
  const done = app.store.item(item.id);
  assert.equal(done.status, "have", done.note ?? "");
  assert.ok(n > 1n);
  assert.equal(readFileSync(done.path + "/book.m4b", "utf8"), "contents of book.m4b");
});

test("the first hard link doesn't restart the rar extraction wait", async ctx => {
  const { app, item, root, t } = await download(undefined, ["Tide/book.rar"]);
  const file = root + "Tide/book.m4b";
  writeFileSync(file, "audio");
  const now = Date.now();
  const old = new Date(now - 120000);
  utimesSync(file, old, old);
  const clock = ctx.mock.method(Date, "now", () => now + 65000);
  await app.assign(t.hash, item.id, ["Tide/book.m4b"]);
  clock.mock.restore();
  assert.deepEqual((await app.contents(t.hash)).groups[0]!.files, ["Tide/book.m4b"]);
});

test("CP437 and unflagged UTF-8 zip titles keep accents and use a dash for a colon", async () => {
  for (const legacy of [true, false]) {
    const data = zip([legacy ? "Caf@: Tide.m4b" : "Café: Tide.m4b"]);
    if (legacy) {
      data[data.indexOf("Caf@") + 3] = 0x82;
      data[data.lastIndexOf("Caf@") + 3] = 0x82;
    }
    const { app, item } = await download(data);
    const done = app.store.item(item.id);
    assert.equal(done.status, "have", done.note ?? "");
    assert.deepEqual(readdirSync(done.path!), ["Café - Tide.m4b"]);
  }
});

test("checking a legacy zip compares original name bytes and honors the UTF-8 flag", async () => {
  for (const flag of [0, 0x800]) {
    const data = zip(["Caf@.m4b"], (l, c) => { l.writeUInt16LE(flag, 6); c.writeUInt16LE(flag, 8); });
    data[data.lastIndexOf("Caf@") + 3] = 0x82;
    if (flag) data[data.indexOf("Caf@") + 3] = 0x82;
    const { app, item } = await download(data);
    assert.match(app.store.item(item.id).note!, flag ? /UTF-8/ : /Damaged/);
  }
});

test("Windows clients report zip and rar paths with backslashes", async ctx => {
  for (const ext of ["zip", "rar"]) {
    const { app, cfg, qbit } = await setup();
    const item = app.add("audiobook", book("Low Tide"));
    const t = addByHand(qbit, "a", "Low Tide Mira West M4B");
    finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["Tide/book." + ext]);
    const dir = cfg.mediaDir + "/Downloads/Audiobooks/Tide/";
    cfg.qbitMediaDir = ext === "zip" ? "D:\\Media" : "\\\\server\\media";
    t.save_path = cfg.qbitMediaDir + "\\Downloads\\Audiobooks";
    t.files[0]!.name = "Tide\\book." + ext;
    if (ext === "zip") {
      const data = zip(["Book.m4b"]);
      writeFileSync(dir + "book.zip", data);
      t.files[0]!.size = data.length;
    } else {
      writeFileSync(dir + "Book.m4b", "audio");
      const later = Date.now() + 65000;
      ctx.mock.method(Date, "now", () => later);
    }
    await app.checkDownloads();
    const done = app.store.item(item.id);
    assert.equal(done.status, "have", done.note ?? "");
    assert.deepEqual(readdirSync(done.path!), ["Book.m4b"]);
    if (ext === "rar") {
      const other = addByHand(qbit, "b", "Other");
      other.save_path = "\\\\server\\alias";
      other.files = [{ name: "TIDE\\other.m4b", size: 5, priority: 1 }];
      await assert.rejects(app.contents(t.hash), /separate folder/);
      other.files[0]!.name = "BOOK.m4b";
      await assert.rejects(app.contents(t.hash), /separate folder/);
    }
  }
});
