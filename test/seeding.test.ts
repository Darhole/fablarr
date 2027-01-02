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

test("effective inherited goals respect MatchAll, inherited modes and MatchAny", async () => {
  for (const mode of ["MatchAll", "Default", "MatchAny", undefined]) {
    const { app, qbit, t } = await sent({ ...limits, mode: "client" });
    Object.assign(t, { state: "stoppedUP", ratio: 2, ratio_limit: -2, max_ratio: 1.5, max_seeding_time: 60,
      seeding_time_limit: -2, seeding_time: 120, share_limits_mode: mode });
    await app.checkDownloads();
    if (mode === "MatchAll" || mode === "Default") {
      assert.equal(qbit.torrents.length, 1);
      t.seeding_time = 3600;
      await app.checkDownloads();
    }
    assert.equal(qbit.torrents.length, 0);
  }
  assert.equal((await sent()).t.form?.shareLimitsMode, "MatchAny");
});

test("client changes reject unsupported saved seeding limits and cleanup before saving", async () => {
  const { app, cfg } = await setup();
  const change = () => app.saveConnection("qbit", { QBIT_CLIENT: "Deluge", QBIT_URL: "http://localhost.invalid/json", QBIT_PASSWORD: "dummy" });
  await app.saveRules(limits);
  await assert.rejects(change(), /Remove finished torrents/);
  await app.saveRules({ ...limits, torrents: false });
  await assert.rejects(change(), /Days seeding/);
  assert.equal(cfg.client, "qBittorrent");
  await app.saveRules({ ...limits, torrents: false, days: 0 });
  await change();
  assert.equal(cfg.client, "Deluge");
});

test("the seeding form follows the client without discarding edits", async () => {
  const { runInNewContext } = await import("node:vm");
  const source = readFileSync(new URL("../public/connections.js", import.meta.url), "utf8");
  const labels = new Map<string, any>();
  function h(tag: string, props: object, ...children: any[]) {
    const el = { tag, ...props, children, options: children.flat(), value: tag === "select" ? "limits" : "" };
    if (tag === "label") labels.set(children[0], el);
    return el;
  }
  const form = runInNewContext(source.slice(source.indexOf("function seeding(")) + '\nseeding(saved, "qBittorrent")',
    { saved: limits, h, line: h, button: h });
  const ratio = labels.get("Ratio").children[1];
  ratio.value = "3";
  const cleanup = form.children.find((c: any) => c.tag === "div" && c.children[0]?.children?.[1]?.includes?.("Remove finished torrents"));
  for (const client of ["Transmission", "Deluge", "rTorrent", "qBittorrent"]) {
    form.setClient(client);
    assert.equal(labels.get("Days seeding").hidden, client !== "qBittorrent");
    assert.equal(labels.get("Seeding for new torrents").hidden, client === "rTorrent");
    assert.equal(cleanup.hidden, ["Deluge", "rTorrent"].includes(client));
    assert.equal(ratio.value, "3");
  }
});

test("Windows torrent cleanup checks the receipt and other jobs across case and separator changes", async () => {
  const { app, cfg, qbit } = await setup();
  cfg.qbitMediaDir = "D:/Media";
  await app.saveRules({ ...limits, torrentFiles: true });
  const { id } = app.add("audiobook", harbor);
  await app.searchAndGrab(id);
  const t = qbit.torrents[0]!;
  assert.equal(t.save_path, "D:\\Media\\Downloads\\Audiobooks");
  const source = cfg.mediaDir + "/Downloads/Audiobooks/a.m4b";
  writeFileSync(source, "book");
  Object.assign(t, { save_path: "d:/media/downloads/AUDIOBOOKS", progress: 1, state: "stalledUP",
    files: [{ name: "a.m4b", priority: 1, size: 4 }] });
  await app.checkDownloads();
  assert.equal(app.store.item(id).status, "have");
  t.ratio = 2;
  t.state = "stoppedUP";
  t.save_path = "D:\\Media\\Downloads\\Audiobooks";
  qbit.torrents.push({ ...t, hash: "b".repeat(40), category: "Other", save_path: "d:/media/downloads/audiobooks" });
  await app.checkDownloads();
  assert.equal(qbit.torrents.length, 2);
  qbit.torrents.pop();
  for (const bad of ["Audiobooks2", "Elsewhere", "Other\\..\\Audiobooks"]) {
    t.save_path = "D:\\Media\\Downloads\\" + bad;
    await app.checkDownloads();
    assert.equal(qbit.torrents.length, 1);
    assert.ok(existsSync(source));
  }
  t.save_path = "D:\\Media\\Downloads\\Audiobooks";
  await app.checkDownloads();
  assert.equal(qbit.torrents.length, 0);
  assert.ok(!existsSync(source));
  assert.equal(readFileSync(app.store.item(id).path + "/a.m4b", "utf8"), "book");
});

test("Move and cleanup keep originals when another client's path cannot be compared", async () => {
  const { separate } = await import("../src/cleanup.ts");
  const { torrent } = await import("../src/download.ts");
  const { app } = await setup();
  for (const [root, file] of [
    ["D:\\Media\\Books", "/data/Books/Book/a.m4b"],
    ["\\\\nas\\media\\Books", "D:\\Books\\Book\\a.m4b"],
    ["//data/Books", "/data/Books/Book/a.m4b"],
    ["./", "/data/Books/Book/a.m4b"],
  ] as const) {
    app.downloader.all = async () => [torrent("a".repeat(40), "Other", root, 1, true, false)];
    assert.equal(await separate(app.downloader, [file]), false);
  }
});

test("other drives and shares block removal only for matching filenames or missing inventories", async () => {
  const { separate } = await import("../src/cleanup.ts");
  const { torrent } = await import("../src/download.ts");
  const { app } = await setup();
  for (const [ours, other] of [["D:/Media/Books", "Z:/Books"], ["//nas/media/Books", "//nas/second/Books"]] as const) {
    app.downloader.all = async () => [torrent("a".repeat(40), "Other", other, 1, true, false)];
    const files = [ours + "/book.epub"];
    for (const name of ["Set\\BOOK.epub", "other.epub"]) {
      app.downloader.files = async () => [{ name, wanted: true, size: 4 }];
      assert.equal(await separate(app.downloader, files), name === "other.epub");
    }
    app.downloader.files = async () => [];
    assert.equal(await separate(app.downloader, files), false);
    app.downloader.files = async () => { throw new Error("offline"); };
    assert.equal(await separate(app.downloader, files), false);
  }
});
