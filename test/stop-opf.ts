// Run by opf.test.ts in its own process. Matches a book like the app, and stops dead partway through saving its details.
import fs from "node:fs/promises";
import nodeFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { App } from "../src/app.ts";
import { book } from "./setup.ts";

const [cfg, id, stage] = JSON.parse(process.argv[2]!);
const stop = () => process.exit(42);
const { open } = fs;
fs.open = (async (file: string, flags: string) => {
  if (flags !== "wx") return open(file, flags);
  if (stage === "planned") stop();
  if (stage === "half") { nodeFs.writeFileSync(file, "<pack", { flag: "wx" }); stop(); }
  return open(file, flags);
}) as typeof open;
const { renameSync } = nodeFs;
nodeFs.renameSync = (from, to) => {
  if (stage === "written") stop();
  renameSync(from, to);
  if (stage === "swapped") stop();
};
syncBuiltinESMExports();
await new App(cfg).matchBook(id, book("South"));
