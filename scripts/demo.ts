// Runs the app with a pretend Prowlarr and qBittorrent in a temporary folder.
// Book lookups are real. Search results and downloads are made up.
import { App } from "../src/app.ts";
import { createWebServer } from "../src/server.ts";
import { fakeProwlarr, fakeQbit, finish, testConfig, type FakeTorrent } from "../test/fakes.ts";

const cfg = testConfig({ audibleUrl: "https://api.audible.com", openLibraryUrl: "https://openlibrary.org" });
const prowlarr = await fakeProwlarr((q, category) => {
  const [good, other] = category === "7020" ? ["epub", "pdf"] : ["m4b", "mp3"];
  return [
    { title: `${q} [ENG / ${good!.toUpperCase()}]`, seeders: 212, file: `${q} A.${good}` },
    { title: `${q} (Unabridged) [${good!.toUpperCase()}]`, seeders: 1840, file: `${q} B.${good}`, size: 612e6 },
    { title: `${q} [${other!.toUpperCase()}]`, seeders: 3105, file: `${q} C.${other}` },
    { title: `${q} Box Set Books 1-3 [${good!.toUpperCase()}]`, seeders: 940, file: `${q} D.${good}`, size: 2.1e9 },
    { title: `${q} [Abridged ${good!.toUpperCase()}]`, seeders: 4400, file: `${q} E.${good}` },
  ];
});
const download = (t: FakeTorrent) => {
  const timer = setInterval(() => {
    t.progress = Math.min(0.99, t.progress + 0.12);
    if (t.progress < 0.99) return;
    clearInterval(timer);
    finish(t, cfg.mediaDir, cfg.qbitMediaDir, [`${t.name.slice(0, -4)}/${t.name}`]);
  }, 1500);
};
const qbit = await fakeQbit({ onAdd: download });
cfg.prowlarr.url = prowlarr.url;
cfg.qbit.url = qbit.url;
const app = new App(cfg);
app.store.saveSettings({ ...app.store.settings(), siteIds: [1] });
const port = Number(process.env.PORT ?? 8799);
createWebServer(app).listen(port, "127.0.0.1", () => console.log(`Demo: http://127.0.0.1:${port}  (made-up files in ${cfg.mediaDir})`));
setInterval(() => void app.checkDownloads(), 2000);
