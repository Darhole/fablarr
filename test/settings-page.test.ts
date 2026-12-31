// The names a form sends must be the ones the server takes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { forever, rules } from "../src/seeding.ts";

test("Save seeding and cleanup sends what the server accepts", async () => {
  let save: () => Promise<void>, sent: any;
  const h = (tag: string, props: any, ...children: any[]) => ({ tag, ...props, ...(tag === "select" && { options: [{}, {}, {}], value: "forever" }), children });
  const source = readFileSync(new URL("../public/connections.js", import.meta.url), "utf8");
  const form = /function seeding\([\s\S]*?\n}\n/.exec(source)![0];
  runInNewContext(`${form} seeding(saved, "qBittorrent", () => {})`, {
    saved: forever, h, line: h, toast() {}, api: async (_m: string, _p: string, data: object) => { sent = data; },
    button: (_label: string, click: () => Promise<void>) => { save = click; return {}; },
  });
  await save!();
  assert.deepEqual(Object.keys(rules(sent)).sort(), Object.keys(forever).sort());
  assert.deepEqual(Object.keys(sent).sort(), Object.keys(forever).sort());
});

test("a recycle bin field that has been shown stays while someone edits it", () => {
  const source = readFileSync(new URL("../public/connections.js", import.meta.url), "utf8");
  const code = /const shown = new Set\(\);[\s\S]*?\n  }\n/.exec(source)![0];
  const field = (props: object) => { const label = { hidden: false }; return { ...props, label, closest: () => label }; };
  const fields = { upgrade: { checked: false }, cutoff: field({}), bin: field({ value: "" }), days: field({}) };
  const deletion = { checked: false }, binHints = { hidden: false }, upgradeHint = { hidden: false };
  const show = runInNewContext(code + "showOptions", { bin: [], inputs: { ebook: fields }, deletion, binHints, upgradeHint });
  const hidden = () => { show(); return [fields.bin.label.hidden, fields.days.label.hidden, binHints.hidden]; };
  assert.deepEqual(hidden(), [true, true, true]);
  deletion.checked = true;
  assert.deepEqual(hidden(), [false, false, false]);
  deletion.checked = false;
  assert.deepEqual(hidden(), [false, false, false]);
});
