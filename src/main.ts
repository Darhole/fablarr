import { App } from "./app.ts";
import { loadConfig } from "./config.ts";
import { publicMessage } from "./errors.ts";
import { createWebServer } from "./server.ts";

const cfg = loadConfig();
if (!cfg.password && !["127.0.0.1", "::1", "localhost"].includes(cfg.bind)) {
  console.error("Set APP_PASSWORD (or APP_PASSWORD_FILE) before opening Fablarr to other devices");
  process.exit(1);
}
const app = new App(cfg);
app.scan();
createWebServer(app).listen(cfg.port, cfg.bind, () => console.log(`Fablarr is on port ${cfg.port}`));

async function every(seconds: number, job: () => Promise<void>) {
  for (;;) {
    await job().catch((e) => console.error(publicMessage(e)));
    await new Promise((r) => setTimeout(r, seconds * 1000));
  }
}
void every(20, () => app.checkDownloads());
void every(60, () => app.autoSearch());
void every(15, () => app.fillDetails());
void every(15, () => app.countSeries());
void every(60 * 60, async () => app.store.forgetOldReleases());
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));
