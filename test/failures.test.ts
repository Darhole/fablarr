import assert from "node:assert/strict";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { blocked, blockedNote, retryLimit } from "../src/failures.ts";
import { addByHand, harbor, serveApp, setup, signedIn } from "./setup.ts";

async function downloads(autoSearch = true, retryTorrent = true) {
  const ctx = await setup(() => ["M4B", "M4B English", "Unabridged M4B", "M4B 2019", "M4B Part 1"].map((suffix, i) => ({
    title: "The Glass Harbor Mira J. Holloway " + suffix, seeders: 10 - i, file: i + ".m4b",
  })));
  ctx.settings({ retryTorrent, autoSearch });
  const item = ctx.app.add("audiobook", harbor);
  assert.ok(await ctx.app.searchAndGrab(item.id));
  return { ...ctx, item };
}

test("uses saved matches, stops after three tries across restarts and leaves the jobs in the client", async () => {
  const { app, cfg, qbit, prowlarr, item } = await downloads();
  const before = prowlarr.searches.length;
  qbit.torrents[0]!.state = "error";
  await app.checkDownloads();
  assert.equal(app.store.item(item.id).status, "downloading");
  assert.equal(qbit.torrents.length, 2);
  assert.equal(app.store.blocks()[0]?.key, qbit.torrents[0]?.hash);
  app.store.close();
  const again = new App(cfg);
  for (let i = 1; i < 3; i++) {
    qbit.torrents[i]!.state = "error";
    await again.checkDownloads();
  }
  assert.equal(qbit.torrents.length, 3);
  assert.equal(prowlarr.searches.length, before);
  assert.equal(again.store.item(item.id).note, retryLimit);
  assert.equal(again.store.item(item.id).status, "attention");
  assert.equal(again.store.blocks().length, 3);
  await assert.rejects(again.grab(again.store.releases(item.id)[3]!.id), /Three tries/);
  again.store.close();
});

test("automatic search off blocks without trying, and unblock restores the match", async () => {
  const { app, item, qbit, prowlarr } = await downloads(false);
  const before = prowlarr.searches.length;
  qbit.torrents[0]!.state = "error";
  await app.checkDownloads();
  assert.equal(qbit.torrents.length, 1);
  assert.equal(prowlarr.searches.length, before);
  const base = await serveApp(app);
  const key = app.store.blocks()[0]!.key;
  const first = (await app.search(item.id)).find(r => r.reasons.includes(blockedNote))!;
  assert.equal(first.verdict, "no");
  assert.ok(blocked({ ...first, url: "magnet:?xt=urn:btih:" + key }, app.store.blocks()));
  await assert.rejects(app.grab(first.id), /Blocked/);
  assert.equal((await signedIn(base + "/api/unblock", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) })).status, 200);
  assert.equal(app.marked(app.store.releases(item.id)).find(r => r.id === first.id)?.verdict, "match");
});

test("manual block can try another clear result while automatic search is off", async () => {
  const { app, qbit } = await downloads(false);
  await app.blockAndRetry(qbit.torrents[0]!.hash);
  assert.equal(qbit.torrents.length, 2);
  assert.equal(app.store.blocks().length, 1);
  const hand = addByHand(qbit, "b", "Manual");
  await app.checkDownloads();
  await assert.rejects(app.blockAndRetry(hand.hash));
});

test("slow, missing files and a disabled option never trigger a retry", async () => {
  const { app, qbit, settings } = await downloads();
  const t = qbit.torrents[0]!;
  for (const state of ["stalledDL", "missingFiles", "pausedDL"]) {
    t.state = state;
    await app.checkDownloads();
  }
  settings({ autoSearch: true });
  t.state = "error";
  await app.checkDownloads();
  await assert.rejects(app.blockAndRetry(t.hash));
  assert.equal(qbit.torrents.length, 1);
  assert.equal(app.store.blocks().length, 0);
});

test("the optional no-progress timer resets on progress and survives polling", async ctx => {
  const { app, qbit, settings } = await downloads();
  settings({ autoSearch: true, stalledHours: 2 });
  const t = qbit.torrents[0]!;
  let now = Date.now();
  ctx.mock.method(Date, "now", () => now);
  const age = () => now += 3 * 3600000;
  await app.checkDownloads();
  age();
  t.progress = 0.1;
  await app.checkDownloads();
  assert.equal(qbit.torrents.length, 1);
  age();
  await app.checkDownloads();
  assert.equal(qbit.torrents.length, 2);
});

test("a retry cannot take a doubtful result or cross a lock", async () => {
  for (const locked of [true, false]) {
    const { app, cfg, qbit, settings } = await setup(() => [
      { title: "The Glass Harbor Mira J. Holloway M4B", seeders: 2, file: "first.m4b" },
      { title: "The Glass Harbor Mira J. Holloway Part 1 M4B", seeders: 20, file: "part.m4b" },
    ]);
    settings({ retryTorrent: true, autoSearch: true });
    const item = app.add("audiobook", harbor);
    await app.searchAndGrab(item.id);
    cfg.locked = locked;
    qbit.torrents[0]!.state = "error";
    await app.checkDownloads();
    assert.equal(qbit.torrents.length, 1);
    assert.equal(app.store.item(item.id).status, "attention");
  }
});

test("a manual search resumes a book returned to Wanted", async () => {
  const { app } = await setup();
  const item = app.add("audiobook", harbor);
  app.store.updateItem(item.id, { lastSearch: -1 });
  await app.search(item.id);
  assert.ok(app.store.item(item.id).lastSearch! > 0);
});

test("turning on retries counts the current download toward the limit", async () => {
  const { app, item, qbit, settings } = await downloads(true, false);
  settings({ autoSearch: true, retryTorrent: true });
  for (let i = 0; i < 3; i++) {
    qbit.torrents[i]!.state = "error";
    await app.checkDownloads();
  }
  assert.equal(app.store.tries(item.id), 3);
  assert.equal(qbit.torrents.length, 3);
});

test("search responses mark blocked releases once", async t => {
  const { app, item } = await downloads();
  const mark = t.mock.method(app, "marked");
  const base = await serveApp(app);
  const res = await signedIn(base + "/api/items/" + item.id + "/search", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  assert.equal(res.status, 200);
  assert.equal(mark.mock.callCount(), 1);
});

test("time paused, queued and offline does not count as active downloading", async ctx => {
  const { app, cfg, qbit, settings } = await downloads();
  let now = Date.now();
  ctx.mock.method(Date, "now", () => now);
  settings({ autoSearch: true, stalledHours: 2 });
  const job = qbit.torrents[0]!;
  await app.checkDownloads();
  for (const state of ["pausedDL", "queuedDL", "stoppedDL"]) {
    job.state = state;
    await app.checkDownloads();
    now += 3 * 3600000;
    job.state = "downloading";
    await app.checkDownloads();
    assert.equal(app.store.blocks().length, 0);
  }
  app.store.close();
  now += 3 * 3600000;
  const again = new App(cfg);
  await again.checkDownloads();
  assert.equal(again.store.blocks().length, 0);
  again.store.close();
});

test("a missing disk or simultaneous errors across categories stop automatic blocks", async () => {
  const { renameSync } = await import("node:fs");
  for (const missing of [false, true]) {
    const { app, qbit, cfg } = await downloads();
    const first = qbit.torrents[0]!;
    first.state = "error";
    if (missing) {
      const dir = cfg.mediaDir + "/Downloads/Audiobooks";
      renameSync(dir, dir + "-away");
    } else {
      const other = addByHand(qbit, "d", "Other");
      other.category = "Ebooks";
      other.state = "error";
      app.store.saveDownload({ ...app.store.download(first.hash)!, kind: "ebook", hash: other.hash });
      app.store.saveSent(other.hash, app.store.sent(first.hash));
    }
    await app.checkDownloads();
    assert.equal(app.store.blocks().length, 0);
    assert.match(app.problems.qbittorrent!, /disk/);
  }
});
