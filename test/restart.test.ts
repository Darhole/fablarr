import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { App } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import type { Method } from "../src/media.ts";
import { Store } from "../src/store.ts";
import { identity } from "../src/transfer.ts";
import { fakeUsenet, finish, newsProwlarr, testConfig } from "./fakes.ts";
import { addByHand, book, harbor, serve, setup } from "./setup.ts";
import { zip } from "./zip.ts";

/** Stops a real import partway, in another process. */
async function stopAt(cfg: Config, stage: string) {
  const child = spawn(process.execPath, [import.meta.dirname + "/stop.ts", JSON.stringify([cfg, stage])], { stdio: ["ignore", "ignore", "pipe"] });
  let problem = "";
  child.stderr.on("data", d => problem += d);
  const code = await new Promise(resolve => child.on("close", resolve));
  assert.equal(code, 42, stage + " wasn't reached. " + problem);
}

/** Every file under a folder with its contents, so anything lost or changed shows. */
const tree = (dir: string) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
  .map(e => path.join(e.parentPath, e.name)).sort().map(f => [path.relative(dir, f), readFileSync(f, "latin1")]));

type How = Method | "zip";
async function ready(how: How) {
  const names = ["Tide/Low Tide.m4b", "Tide/cover.jpg"];
  let ctx;
  if (how === "move") {
    const fake = fakeUsenet("SABnzbd");
    const cfg = testConfig({ prowlarr: { url: await serve(newsProwlarr), apiKey: "private-key" }, qbit: { url: "http://127.0.0.1:1", apiKey: "", username: "", password: "" } });
    const app = new App(cfg);
    const site = (await app.prowlarr.sites())[0]!;
    app.store.saveSettings({ ...app.store.settings(), siteIds: [site.id], identities: { [site.id]: site.identity } });
    await app.saveConnection("usenet", { USENET_CLIENT: "SABnzbd", USENET_URL: await serve(fake.handler), USENET_API_KEY: "client-key" });
    const item = app.add("ebook", book("Low Tide"));
    await app.searchAndGrab(item.id);
    await new Promise(resolve => setTimeout(resolve, 10)); // finished files must be newer than the job
    const folder = cfg.mediaDir + "/Downloads/Ebooks/Tide";
    mkdirSync(folder);
    for (const n of ["Low Tide.epub", "cover.jpg"]) writeFileSync(folder + "/" + n, "made up: " + n);
    Object.assign(fake.jobs[0]!, { path: "/host/media/Downloads/Ebooks/Tide", status: "Completed" });
    ctx = { app, cfg, item };
  } else {
    const { app, cfg, qbit } = await setup();
    const item = app.add("audiobook", book("Low Tide"));
    const t = addByHand(qbit, "a", "Low Tide Mira West M4B");
    finish(t, cfg.mediaDir, cfg.qbitMediaDir, how === "zip" ? ["Tide/book.zip"] : names);
    if (how === "zip") {
      const data = zip(["Low Tide.m4b", "cover.jpg"]);
      writeFileSync(cfg.mediaDir + "/Downloads/Audiobooks/Tide/book.zip", data);
      t.files[0]!.size = data.length;
    }
    ctx = { app, cfg, item };
  }
  const { app, cfg, item } = ctx;
  await app.saveLayout({ ...app.connections.media(cfg), torrent: how === "zip" || how === "move" ? "link" : how, usenet: how === "move" ? how : "link" });
  const library = cfg.mediaDir + (how === "move" ? "/Ebooks" : "/Audiobooks");
  const downloads = tree(cfg.mediaDir + "/Downloads");
  app.store.close();
  return { cfg, item, library, downloads, target: library + "/Mira West/Low Tide" };
}

/** What main.ts does, up to the first look at the downloads. */
function start(cfg: Config) {
  const app = new App(cfg);
  app.scan();
  return app;
}

for (const how of ["copy", "fallback", "link", "move", "zip"] as const)
  test(`a restart at any point of an import with ${how} starts it again`, async () => {
    for (const stage of ["folder", "start", "half", "second", "complete"]) {
      const { cfg, item, library, downloads, target } = await ready(how);
      await stopAt(cfg, stage);
      assert.ok(existsSync(target), stage);
      const app = start(cfg);
      assert.deepEqual(readdirSync(library), ["Mira West"], stage);
      assert.ok(!existsSync(target), stage);
      assert.deepEqual(tree(cfg.mediaDir + "/Downloads"), downloads);
      assert.match(app.store.history(item.id)[0]!.text, /Removed an unfinished copy/);
      assert.deepEqual(app.store.unfinished(), []);
      await app.checkDownloads();
      const done = app.store.item(item.id);
      assert.equal(done.status, "have", stage + " " + done.note);
      assert.equal(app.store.items().length, 1);
      assert.equal(readdirSync(target).length, 2);
      assert.deepEqual(app.store.unfinished(), []);
      assert.deepEqual(tree(cfg.mediaDir + "/Downloads"), how === "move" ? {} : downloads);
      app.store.close();
    }
  });

test("a restart once Move has recorded the book keeps it", async () => {
  const { cfg, item, target } = await ready("move");
  await stopAt(cfg, "recorded");
  const app = start(cfg);
  assert.equal(app.store.item(item.id).status, "have");
  assert.equal(readdirSync(target).length, 2);
});

test("anything unexpected leaves the whole folder alone and says which to check", async () => {
  const other = (dir: string) => writeFileSync(dir + "/notes.txt", "mine");
  const cases: [name: string, how: How, stage: string, change: (target: string, downloads: string) => void][] = [
    ["another file", "copy", "half", other],
    ["another file, after the marker went", "copy", "complete", other],
    ["another folder", "copy", "half", dir => mkdirSync(dir + "/Extra")],
    ["a changed file", "copy", "second", dir => writeFileSync(dir + "/Low Tide.m4b", "changed")],
    ["a cut-off file that grew", "copy", "half", dir => writeFileSync(dir + "/cover.jpg", "longer than the download's cover")],
    ["a smaller file of someone else's in place of a cut-off one", "copy", "half", dir => writeFileSync(dir + "/cover.jpg", "mine")],
    ["another file in place of a link", "link", "start", dir => writeFileSync(dir + "/Low Tide.m4b", "x")],
    ["a file it hadn't come to", "copy", "start", dir => writeFileSync(dir + "/cover.jpg", "x")],
    ["a link to a file", "copy", "start", (dir, from) => symlinkSync(from + "/Audiobooks/Tide/Low Tide.m4b", dir + "/Low Tide.m4b")],
    ["a marker with something in it", "copy", "half", dir => writeFileSync(dir + "/.fablarr-incomplete", "mine")],
    ["a file before the folder's time was saved", "copy", "folder", other],
    ["another folder in its place", "copy", "half", dir => {
      renameSync(dir, dir + "-old");
      mkdirSync(dir);
      writeFileSync(dir + "/Low Tide.m4b", "x");
    }],
    ["a missing original", "move", "complete", (_, from) => rmSync(from + "/Ebooks/Tide/cover.jpg")],
    ["a changed original", "move", "complete", (_, from) => writeFileSync(from + "/Ebooks/Tide/Low Tide.epub", "changed")],
    ["a missing zip", "zip", "complete", (_, from) => rmSync(from + "/Audiobooks/Tide/book.zip")],
  ];
  for (const [name, how, stage, change] of cases) {
    const { cfg, item, target } = await ready(how);
    await stopAt(cfg, stage);
    change(target, cfg.mediaDir + "/Downloads");
    for (const f of readdirSync(path.dirname(path.dirname(target)))) if (f.endsWith(".partial")) rmSync(path.dirname(path.dirname(target)) + "/" + f);
    const before = tree(cfg.mediaDir);
    const app = start(cfg);
    assert.deepEqual(tree(cfg.mediaDir), before, name);
    assert.ok(app.store.history(item.id).some(h => h.text.includes(`Check ${target} by hand`)), name);
    await app.checkDownloads();
    assert.deepEqual(tree(cfg.mediaDir), before, name);
    app.store.close();
    new App(cfg).store.close(); // and it stays that way
    assert.deepEqual(tree(cfg.mediaDir), before, name);
  }
});

test("a symbolic link in place of the folder is never followed", async () => {
  const { cfg, target } = await ready("copy");
  await stopAt(cfg, "complete");
  renameSync(target, target + "-moved");
  symlinkSync(target + "-moved", target);
  const before = tree(target + "-moved");
  new App(cfg);
  assert.deepEqual(tree(target + "-moved"), before);
});

test("a missing disk keeps the plan for next time", async () => {
  for (const [gone, empty, flat] of [["Audiobooks"], ["Downloads"], ["Audiobooks", true], ["Audiobooks", true, true], ["Downloads/Audiobooks", true]] as [string, boolean?, boolean?][]) {
    const { cfg, library, target: usual } = await ready("copy");
    const target = flat ? library + "/Mira West - Low Tide" : usual;
    if (flat) {
      const app = new App(cfg);
      await app.saveLayout({ ...cfg.layout!, audiobook: { ...cfg.layout!.audiobook, naming: "custom", pattern: "{Author} - {Title}" } });
      app.store.close();
    }
    await stopAt(cfg, "half");
    const from = cfg.mediaDir + "/" + gone;
    renameSync(from, cfg.mediaDir + "/away");
    if (empty) mkdirSync(from); // a mount point without its disk
    const early = new App(cfg);
    assert.equal(early.store.unfinished().length, 1, gone);
    early.store.close();
    if (empty) rmSync(from, { recursive: true });
    renameSync(cfg.mediaDir + "/away", from);
    assert.ok(existsSync(target));
    const app = new App(cfg);
    assert.ok(!existsSync(target), gone);
    assert.deepEqual(app.store.unfinished(), []);
    app.store.close();
  }
});

test("different folders keep the plan, and saving the old ones again clears up", async () => {
  const { cfg, target } = await ready("copy");
  const old = cfg.layout!;
  await stopAt(cfg, "half");
  const store = new Store(cfg.dataDir);
  mkdirSync(cfg.mediaDir + "/Other");
  store.saveConnections({ ...store.connections(), layout: JSON.stringify({ ...old, audiobook: { ...old.audiobook, library: cfg.mediaDir + "/Other" } }) }, "x");
  store.close();
  const app = start(cfg);
  assert.ok(existsSync(target));
  assert.equal(app.store.unfinished().length, 1);
  await app.saveLayout(old);
  assert.ok(!existsSync(target));
  assert.deepEqual(app.store.unfinished(), []);
});

test("a book that a scan added while its plan waited is kept", async () => {
  const { cfg, item, target } = await ready("copy");
  await stopAt(cfg, "complete");
  renameSync(cfg.mediaDir + "/Downloads", cfg.mediaDir + "/away");
  const app = start(cfg);
  assert.equal(app.store.item(item.id).path, target);
  app.store.close();
  renameSync(cfg.mediaDir + "/away", cfg.mediaDir + "/Downloads");
  const again = start(cfg);
  assert.equal(readdirSync(target).length, 2);
  assert.deepEqual(again.store.unfinished(), []);
});

test("a book whose old folder was deleted can still be cleaned up and imported again", async () => {
  for (const stage of ["half", "complete"]) {
    const { cfg, item, target } = await ready("copy");
    const before = new Store(cfg.dataDir);
    before.updateItem(item.id, { path: target }); // as left by a scan that found the folder gone
    before.close();
    await stopAt(cfg, stage);
    const app = start(cfg);
    await app.checkDownloads();
    assert.equal(app.store.item(item.id).status, "have", stage);
    assert.equal(readdirSync(target).length, 2);
    assert.deepEqual(app.store.unfinished(), []);
    app.store.close();
  }
});

test("a folder from an older version is left alone", async () => {
  const { cfg, target } = await ready("copy");
  await stopAt(cfg, "half");
  const old = new App({ ...cfg, mediaDir: testConfig().mediaDir });
  old.store.saveUnfinished(target); // older versions saved nothing
  old.store.close();
  const before = tree(target);
  const app = start(cfg);
  await app.checkDownloads();
  assert.deepEqual(tree(target), before);
  assert.ok(app.store.downloads()[0]!.note!.includes(`Unfinished copy in the library. Check ${target}`));
});

test("a restart at any point of an upgrade keeps the old book and starts again", async () => {
  const title = "The Glass Harbor Mira J. Holloway Tom Reyes English 2019 M4B";
  for (const how of ["copy", "link"] as const)
    for (const stage of ["folder", "half", "complete", "swap 1", "swap 2"]) {
      const { app, cfg, qbit } = await setup(() => [{ title, seeders: 5, file: "new.m4b" }]);
      const author = cfg.mediaDir + "/Audiobooks/Mira J. Holloway";
      const dir = author + "/The Glass Harbor";
      mkdirSync(dir, { recursive: true });
      mkdirSync(cfg.mediaDir + "/bin");
      writeFileSync(dir + "/original.mp3", "old");
      const id = app.store.addItem("audiobook", { ...harbor, language: "English" }, "have", dir).id;
      app.scan();
      const from = dir + "/original.mp3";
      app.store.rememberFiles(id, [{ from, name: "original.mp3", source: identity(from), destination: identity(from) }], title.replace("M4B", "MP3"));
      const layout = app.connections.media(cfg);
      await app.saveLayout({ ...layout, torrent: how, audiobook: { ...layout.audiobook, upgrade: true, bin: cfg.mediaDir + "/bin" } });
      assert.ok(await app.upgrade(id));
      finish(qbit.torrents[0]!, cfg.mediaDir, cfg.qbitMediaDir, ["new/new.m4b", "new/cover.jpg"]);
      app.store.close();

      await stopAt(cfg, stage);
      const again = start(cfg);
      assert.deepEqual(readdirSync(author), ["The Glass Harbor"], stage);
      assert.equal(readFileSync(from, "utf8"), "old", stage);
      assert.equal(again.store.item(id).format, "mp3");
      assert.deepEqual([again.store.moves(), again.store.unfinished(), again.store.bin()], [[], [], []]);
      await again.checkDownloads();
      assert.equal(again.store.item(id).format, "m4b", stage + " " + again.store.downloads()[0]?.note);
      assert.equal(readFileSync(again.store.bin()[0]!.file + "/original.mp3", "utf8"), "old");
      assert.deepEqual(readdirSync(author), ["The Glass Harbor"]);
      assert.deepEqual(again.store.unfinished(), []);
      again.store.close();
    }
});

test("an upgrade whose swap can't be undone yet keeps its plan", async () => {
  const { cfg, target } = await ready("copy");
  await stopAt(cfg, "complete");
  const app = new App({ ...cfg, mediaDir: testConfig().mediaDir });
  app.store.saveMoves([{ kind: "audiobook", from: target, to: cfg.mediaDir + "/bin/x", stamp: "x" }]);
  app.store.close();
  const again = new App(cfg);
  assert.ok(again.connections.layoutProblem);
  assert.equal(again.store.unfinished().length, 1);
  assert.ok(existsSync(target));
});

test("a failed import forgets its plan", async () => {
  const { cfg, target } = await ready("copy");
  const app = new App(cfg);
  app.store.rememberFiles = () => { throw new Error("Full"); };
  await app.checkDownloads();
  assert.match(app.store.downloads()[0]!.note!, /Full/);
  assert.ok(!existsSync(target));
  assert.deepEqual(app.store.unfinished(), []);
});
