// Run by restart.test.ts in its own process. Checks downloads like the app, and stops dead partway through the import.
import fs from "node:fs/promises";
import nodeFs, { linkSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { App } from "../src/app.ts";

const [cfg, stage] = JSON.parse(process.argv[2]!);
const stop = () => process.exit(42);
const app = new App(cfg);
const save = app.store.saveUnfinished.bind(app.store);
let saves = 0;
app.store.saveUnfinished = (target, plan) => {
  if (stage === "folder" && ++saves === 2) stop(); // made, but its time isn't saved yet
  save(target, plan);
};
let files = 0;
const put = (whole: (from: string, to: string) => void, half?: typeof whole) => async (from: string, to: string) => {
  files++;
  if (stage === "start" || (stage === "second" && files === 2)) stop();
  if (stage === "half" && files === 2) { (half ?? whole)(from, to); stop(); }
  whole(from, to);
};
fs.link = put(linkSync) as typeof fs.link;
fs.copyFile = put((from, to) => writeFileSync(to, readFileSync(from), { flag: "wx" }),
  (from, to) => writeFileSync(to, readFileSync(from).subarray(0, 4))) as typeof fs.copyFile;
const { unlinkSync, renameSync } = nodeFs;
nodeFs.unlinkSync = file => {
  if (stage === "recorded" && String(file).includes("/Downloads/")) stop(); // Move has saved the book, but not removed this
  unlinkSync(file);
  if (stage === "complete" && String(file).endsWith("/.fablarr-incomplete")) stop();
};
let renames = 0;
nodeFs.renameSync = (from, to) => {
  renameSync(from, to);
  if (stage === "swap " + ++renames) stop();
};
syncBuiltinESMExports();
await app.checkDownloads();
console.error(app.store.downloads());
