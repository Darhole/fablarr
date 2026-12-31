// Saving one tab of Settings mustn't change what the others hold.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("a tab saves its own settings with the rest as they were last saved", async () => {
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const save = /async function saveSettings[\s\S]*?\n}/.exec(source)![0];
  const sent: any[] = [];
  const state = { sitesVersion: "2", settings: { autoSearch: false, siteIds: [1], identities: { 1: "a" }, ignoreWords: ["retail"], preference: "none" } };
  const run = runInNewContext(`(${save})`, { state, toast() {}, refresh() {}, api: async (_m: string, _p: string, data: object) => sent.push(data) });
  await run({ ignoreWords: ["new"] });
  await run({ sitesVersion: "1", siteIds: [2] });
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    { ...state.settings, sitesVersion: "2", ignoreWords: ["new"] }, { ...state.settings, sitesVersion: "1", siteIds: [2] }]);
});
