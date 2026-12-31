import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("direct indexer controls keep the rest of Settings and its keyboard focus", async () => {
  // A small stand-in for the shared page controls. Any page refresh would discard unsaved edits.
  let focused: any, dialog: any;
  const buttons = new Map<string, any>();
  const h = (tag: string, props: object, ...children: any[]) => ({
    tag, ...props, children, focus() { focused = this; }, remove() {}, contains() { return true; },
    replaceChildren(...next: any[]) { this.children = next; },
  });
  const button = (label: string, click: () => unknown, props = {}) => {
    const b = h("button", { click, ...props });
    buttons.set(label, b);
    return b;
  };
  const saved = { name: "Example", id: -1, version: "first", enabled: false, protocol: "torrent" };
  const api = async (method: string, path: string, data: any) => {
    if (method === "GET") return [saved];
    if (method === "DELETE") assert.equal(data.version, "second");
    if (method === "POST" && path === "/indexers") return { ...saved, version: "second" };
  };
  const source = readFileSync(new URL("../public/indexers.js", import.meta.url), "utf8");
  runInNewContext(source.replace(/^import .*$/m, "").replace("export function", "function") + "\ndirectIndexers()", {
    h, button, api, state: { locked: false, indexerProblems: {} }, line: h, notice: h, toast() {},
    confirm: () => true, document: {}, openDialog() { dialog = focused; }, closeDialog() { dialog.focus(); },
    refresh() { assert.fail("Rebuilt Settings"); },
  });
  await new Promise(r => setImmediate(r));
  for (const label of ["Test", "Edit", "Save indexer", "Remove"]) {
    const b = buttons.get(label);
    assert.ok(!b.disabled);
    b.focus();
    await b.click();
    const expected = label === "Save indexer" ? "Edit" : label === "Remove" ? "Add indexer" : label;
    assert.equal(focused, buttons.get(expected));
  }
});
