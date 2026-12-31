import assert from "node:assert/strict";
import fs from "node:fs/promises";
import nodeFs, { existsSync, renameSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { transfer } from "../src/transfer.ts";
import { tempDir } from "./fakes.ts";

function sample() {
  const folder = tempDir();
  const from = folder + "/a.epub";
  writeFileSync(from, "book");
  return { target: folder + "/book", list: [{ from, to: "a.epub", size: 4 }] };
}

for (const code of ["EXDEV", "ENOTSUP", "EACCES", "EPERM", "EEXIST"]) {
  test("link failure " + code + " only falls back when appropriate", async t => {
    const { target, list } = sample();
    t.mock.method(fs, "link", async () => { throw Object.assign(new Error(code), { code }); });
    await assert.rejects(transfer(target, list, "link", () => {}));
    const fallback = transfer(target, list, "fallback", () => {});
    if (code === "EXDEV" || code === "ENOTSUP" || code === "EPERM") {
      await fallback;
      assert.equal(readFileSync(target + "/a.epub", "utf8"), "book");
    } else await assert.rejects(fallback);
    assert.equal(readFileSync(list[0]!.from, "utf8"), "book");
  });
}

test("lack of space stops before copying and a short copy never costs the original", async t => {
  const { target, list } = sample();
  const space = t.mock.method(fs, "statfs", async () => ({ bavail: 0n, bsize: 4096n }));
  const copy = t.mock.method(fs, "copyFile", async (_from: string, to: string) => writeFileSync(to, "b"));
  await assert.rejects(transfer(target, list, "move", () => {}), /space/);
  assert.equal(copy.mock.callCount(), 0);
  space.mock.restore();
  await assert.rejects(transfer(target, list, "move", () => {}), /match/);
  assert.ok(!existsSync(target));
  assert.equal(readFileSync(list[0]!.from, "utf8"), "book");
});

test("a move waits for the copy to be on the disk, and keeps the original if that fails", async t => {
  const { target, list } = sample();
  const open = fs.open;
  t.mock.method(fs, "open", async (file: string) => {
    if (!file.endsWith(".epub")) return open(file);
    assert.ok(existsSync(list[0]!.from));
    return { sync: async () => { throw new Error("Disk error"); }, close: async () => {} };
  });
  await assert.rejects(transfer(target, list, "copy", () => assert.fail("Saved it")), /Disk error/);
  await assert.rejects(transfer(target, list, "move", () => assert.fail("Saved it")), /Disk error/);
  assert.equal(readFileSync(list[0]!.from, "utf8"), "book");
  t.mock.restoreAll();
  await transfer(target, list, "move", () => {});
  assert.deepEqual([existsSync(list[0]!.from), readFileSync(target + "/a.epub", "utf8")], [false, "book"]);
});

test("a move verifies the final location after a staged upgrade", async () => {
  const { target, list } = sample();
  await transfer(target, list, "move", () => {
    renameSync(target, target + "-final");
    return target + "-final";
  });
  assert.ok(!existsSync(list[0]!.from));
  assert.equal(readFileSync(target + "-final/a.epub", "utf8"), "book");
});

test("saved fingerprints contain only creation, modification and size", async () => {
  const { identity } = await import("../src/transfer.ts");
  const { list } = sample();
  const file = list[0]!.from;
  const s = await fs.stat(file, { bigint: true });
  assert.equal(identity(file), [s.birthtimeNs, s.mtimeNs, s.size].join("/"));
});

test("a copy may get another file number afterwards, as on Docker Desktop, but the original may not", async t => {
  const real = nodeFs.lstatSync;
  let moving = "", n = 0n;
  t.mock.method(nodeFs, "lstatSync", (file: string, options: any) => {
    const s: any = real(file, options);
    if (options?.bigint && file.startsWith(moving)) s.ino += ++n;
    return s;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  for (const method of ["copy", "move"] as const) {
    const { target, list } = sample();
    moving = target + "/";
    await transfer(target, list, method, () => {});
    assert.equal(readFileSync(target + "/a.epub", "utf8"), "book");
    assert.equal(existsSync(list[0]!.from), method === "copy");
  }
  const failed = sample();
  moving = failed.target + "/";
  await assert.rejects(transfer(failed.target, failed.list, "copy", () => { throw new Error("Full"); }), /Full/);
  assert.ok(!existsSync(failed.target)); // and it still clears up after itself
  const { target, list } = sample();
  moving = list[0]!.from;
  await assert.rejects(transfer(target, list, "copy", () => {}), /changed during import/);
});
