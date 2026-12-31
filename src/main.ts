import { App } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createWebServer } from "./server.ts";

const cfg = loadConfig();
const app = new App(cfg);
app.scan();
createWebServer(app).listen(cfg.port, cfg.bind, () => console.log(`Books is on port ${cfg.port}`));

async function every(seconds: number, job: () => Promise<void>) {
  for (;;) {
    await job().catch((e) => console.error(e instanceof Error ? e.message : e));
    await new Promise((r) => setTimeout(r, seconds * 1000));
  }
}
void every(20, () => app.checkDownloads());
void every(60, () => app.autoSearch());
void every(15, () => app.fillDetails());
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));
