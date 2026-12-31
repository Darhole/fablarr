import { App } from "./app.ts";
import { loadConfig } from "./config.ts";
import { publicMessage } from "./errors.ts";
import { createWebServer } from "./server.ts";

const cfg = loadConfig();
const mask = process.umask(0o077);
const app = new App(cfg);
process.umask(mask);
if (app.password.code) console.log("Fablarr setup code:", app.password.code);
else app.scan();
createWebServer(app).listen(cfg.port, cfg.bind, () => console.log(`Fablarr is on port ${cfg.port}`));

async function every(seconds: number, job: () => Promise<void>) {
  for (;;) {
    if (!app.password.code) await job().catch((e) => console.error(publicMessage(e)));
    await new Promise((r) => setTimeout(r, seconds * 1000));
  }
}
void every(5, () => app.discord.work());
void every(20, () => app.checkDownloads());
void every(60, () => app.autoSearch());
void every(15, () => app.fillDetails());
void every(15, () => app.countSeries());
void every(60 * 60, () => app.emptyBin());
void every(60 * 60, async () => app.store.forgetOldReleases());
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));
