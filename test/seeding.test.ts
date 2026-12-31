import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { forever, rules } from "../src/seeding.ts";
import { finish } from "./fakes.ts";
import { addByHand, harbor, setup } from "./setup.ts";

const limits = rules({ ...forever, mode: "limits", days: 2, ratio: 1.5, torrents: true });

async function sent(options = limits) {
  const { app, cfg, qbit } = await setup();
  await app.saveRules(options);
  const { id } = app.add("audiobook", harbor);
  await app.searchAndGrab(id);
  const t = qbit.torrents[0]!;
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["a.m4b"]);
  await app.checkDownloads();
  assert.equal(app.store.item(id).status, "have");
  return { app, cfg, qbit, t, source: cfg.mediaDir + "/Downloads/Audiobooks/a.m4b", dest: app.store.item(id).path + "/a.m4b" };
}

test("stopping early or reaching the ratio while active isn't enough", async () => {
  const { app, qbit, t, source } = await sent();
  assert.deepEqual([t.form?.ratioLimit, t.form?.seedingTimeLimit], ["1.5", "2880"]);
  t.ratio = 2;
  await app.checkDownloads();
  t.state = "stoppedUP";
  t.ratio = 1;
  await app.checkDownloads();
  assert.equal(qbit.torrents.length, 1);
  t.seeding_time = 172800;
  await app.checkDownloads();
  assert.equal(qbit.torrents.length, 0, app.problems.cleanup ?? "");
  assert.ok(existsSync(source));
});

test("client rules require a reported goal, and deleting originals keeps the library link", async () => {
  const { app, t, qbit, source, dest } = await sent({ ...limits, mode: "client", torrentFiles: true });
  assert.equal(t.form?.ratioLimit, undefined);
  t.state = "pausedUP";
  t.ratio = 4;
  await app.checkDownloads();
  assert.equal(qbit.torrents.length, 1);
  t.ratio_limit = 2;
  await app.checkDownloads();
  assert.equal(qbit.torrents.length, 0);
  assert.ok(!existsSync(source));
  assert.equal(readFileSync(dest, "utf8"), "made up: a.m4b");
});

for (const reason of ["shared", "replacement", "library changed", "download changed", "forever", "locked", "older record"]) {
  test("leaves the torrent alone when " + reason, async () => {
    const { app, t, cfg, qbit, source, dest } = await sent({ ...limits, torrentFiles: true });
    t.state = "stoppedUP";
    t.ratio = 2;
    if (reason === "shared") qbit.torrents.push({ ...t, hash: "b".repeat(40), category: "Other", state: "downloading" });
    if (reason === "replacement") t.tags = "";
    if (reason.endsWith("changed")) {
      const file = reason.startsWith("library") ? dest : source;
      unlinkSync(file);
      writeFileSync(file, "made up: a.m4b");
    }
    if (reason === "forever") await app.saveRules({ ...limits, mode: "forever" });
    if (reason === "locked") cfg.locked = true;
    if (reason === "older record") app.store.saveSent(t.hash);
    await app.checkDownloads();
    assert.ok(qbit.torrents.includes(t));
    assert.ok(existsSync(source));
    assert.equal(app.problems.cleanup, null);
  });
}

test("hand additions and jobs originally set to Forever stay even after changing settings", async () => {
  const { app, qbit, t } = await sent(forever);
  assert.equal(t.form?.ratioLimit, "-1");
  assert.equal(t.tags, undefined);
  t.state = "stoppedUP";
  t.ratio = 2;
  const extra = addByHand(qbit, "a", "A manual download");
  Object.assign(extra, { state: "stoppedUP", ratio: 2, progress: 1, files: t.files });
  await app.saveRules(limits);
  await app.checkDownloads();
  assert.equal(qbit.torrents.length, 2);
  assert.equal(app.store.sent(extra.hash), undefined);
});

test("rejects unsupported limits and malformed removal flags", () => {
  for (const client of ["Transmission", "Deluge", "rTorrent"]) assert.throws(() => rules(limits, client));
  assert.throws(() => rules({ ...limits, ratio: 0, days: 0 }));
  assert.throws(() => rules({ ...limits, torrents: "yes" as any }));
});

test("keeps originals if the client acknowledges removal but still uses the files", async () => {
  const { app, t, source } = await sent({ ...limits, torrentFiles: true });
  t.state = "stoppedUP";
  t.ratio = 2;
  let calls = 0;
  app.downloader.remove = async () => { calls++; };
  await app.checkDownloads();
  assert.equal(calls, 1);
  assert.ok(existsSync(source));
});
