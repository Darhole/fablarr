import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
    if (code === "EXDEV" || code === "ENOTSUP") {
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
