import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { App } from "../src/app.ts";
import { testConfig } from "./fakes.ts";

test("opens a database saved by 086e30c with a custom category and an imported torrent", () => {
  const cfg = testConfig({ mediaDir: "/media" });
  writeFileSync(cfg.dataDir + "/fablarr.db", gunzipSync(readFileSync(new URL("./before-flex.db.gz", import.meta.url))));
  const app = new App(cfg);
  const layout = app.connections.media(cfg);
  assert.equal(app.connections.layoutProblem, null);
  assert.equal(layout.ebook.category, "Reading");
  assert.equal(layout.torrent, "link");
  assert.equal(layout.usenet, "link");
  assert.equal(layout.audiobook.rename, false);
  assert.equal(layout.deleteBooks, false);
  assert.equal(layout.audiobook.upgrade, false);
  assert.equal(layout.ebook.upgrade, false);
  assert.equal(layout.ebook.bin, "");
  assert.equal(layout.ebook.days, 30);
  const settings = app.store.settings();
  assert.ok(!settings.retryTorrent && !settings.retryUsenet && !settings.stalledHours);
  assert.equal(layout.audiobook.naming, "series");
  assert.equal(app.store.download("a".repeat(40))?.status, "imported");
  assert.equal(app.store.sent("a".repeat(40)), undefined);
  assert.deepEqual(app.store.rules(), { mode: "forever", ratio: 0, days: 0, torrents: false, torrentFiles: false, usenet: false, usenetFiles: false });
  app.store.close();
});

test("a pre-upgrade layout still hard-links original names and never cleans up", async () => {
  const { setup, addByHand, harbor } = await import("./setup.ts");
  const { finish } = await import("./fakes.ts");
  const { statSync } = await import("node:fs");
  const { app, cfg, qbit } = await setup();
  app.store.close();
  writeFileSync(cfg.dataDir + "/fablarr.db", gunzipSync(readFileSync(new URL("./before-flex.db.gz", import.meta.url))));
  // Relocate only the mount prefix of the old layout into this test's temporary media tree.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(cfg.dataDir + "/fablarr.db");
  db.prepare("UPDATE settings SET value = replace(value, '/media/', ?) WHERE key = 'connections'").run(cfg.mediaDir + "/");
  db.close();
  const upgraded = new App(cfg);
  const { id } = upgraded.add("audiobook", harbor);
  const t = addByHand(qbit, "b", "Mira J. Holloway - Tidewater 02 - The Glass Harbor");
  finish(t, cfg.mediaDir, cfg.qbitMediaDir, ["original.m4b"]);
  await upgraded.checkDownloads();
  const path = upgraded.store.item(id).path;
  assert.equal(statSync(path + "/original.m4b").ino, statSync(cfg.mediaDir + "/Downloads/Audiobooks/original.m4b").ino);
  assert.equal(qbit.torrents.length, 1);
  upgraded.store.close();
});
