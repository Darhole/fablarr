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
  assert.equal(layout.audiobook.naming, "series");
  assert.equal(app.store.download("a".repeat(40))?.status, "imported");
  assert.equal(app.store.sent("a".repeat(40)), undefined);
  assert.deepEqual(app.store.rules(), { mode: "forever", ratio: 0, days: 0, torrents: false, torrentFiles: false, usenet: false, usenetFiles: false });
  app.store.close();
});
