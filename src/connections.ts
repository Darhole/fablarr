import { clientPath } from "./client-path.ts";
import { address } from "./http.ts";
import { createHash, randomUUID } from "node:crypto";
import { folders, inside, kinds, layout, type Layout } from "./media.ts";
import { type Config } from "./config.ts";
import { Hardcover } from "./hardcover.ts";
import { Prowlarr } from "./prowlarr.ts";
import { usenet } from "./usenet.ts";
import { rules } from "./seeding.ts";
import { client } from "./clients.ts";
import type { Store } from "./store.ts";

const fields = {
  prowlarr: ["PROWLARR_URL", "PROWLARR_API_KEY"],
  qbit: ["QBIT_CLIENT", "QBIT_URL", "QBIT_API_KEY", "QBIT_USERNAME", "QBIT_PASSWORD", "QBIT_MEDIA_DIR"],
  usenet: ["USENET_CLIENT", "USENET_URL", "USENET_API_KEY", "USENET_USERNAME", "USENET_PASSWORD"],
  hardcover: ["HARDCOVER_API_KEY"],
};
export type Service = keyof typeof fields;
type Values = Record<string, string>;
const secret = (name: string) => !name.endsWith("_URL") && name !== "QBIT_MEDIA_DIR" && !name.endsWith("_CLIENT");

const fingerprint = (url: string) => createHash("sha256").update(url).digest("hex");

/** Keep credentials with the address they were supplied for, even across changes to Compose. */
export class Connections {
  layoutProblem: string | null = null;
  sitesVersion = randomUUID();
  #fixed: Set<string>;
  #store: Store;
  #values: Values;

  constructor(cfg: Config, store: Store) {
    this.#store = store;
    this.#fixed = new Set(cfg.fixed);
    const values: Values = {
      PROWLARR_URL: cfg.prowlarr.url, PROWLARR_API_KEY: cfg.prowlarr.apiKey,
      QBIT_CLIENT: "qBittorrent", QBIT_URL: cfg.qbit.url, QBIT_API_KEY: cfg.qbit.apiKey, QBIT_USERNAME: cfg.qbit.username,
      QBIT_PASSWORD: cfg.qbit.password, QBIT_MEDIA_DIR: cfg.qbitMediaDir,
      USENET_CLIENT: "SABnzbd", USENET_URL: "", USENET_API_KEY: "", USENET_USERNAME: "", USENET_PASSWORD: "",
      HARDCOVER_API_KEY: cfg.hardcover.apiKey,
    };
    if (this.#fixed.has("QBIT_API_KEY") && cfg.qbit.apiKey) {
      this.#fixed.add("QBIT_USERNAME");
      this.#fixed.add("QBIT_PASSWORD");
    } else if (this.#fixed.has("QBIT_USERNAME") || this.#fixed.has("QBIT_PASSWORD")) this.#fixed.add("QBIT_API_KEY");
    if (this.#fixed.has("QBIT_URL") || this.#fixed.has("QBIT_API_KEY")) this.#fixed.add("QBIT_CLIENT");
    const saved = store.connections();
    for (const names of Object.values(fields)) {
      const url = names.find(n => n.endsWith("_URL"));
      if (url && names.some(n => secret(n) && this.#fixed.has(n))) this.#fixed.add(url);
      for (const name of names) {
        if (this.#fixed.has(name) || saved[name] === undefined) continue;
        if (secret(name) && url === "QBIT_URL" && (saved.QBIT_CLIENT ?? "qBittorrent") !== values.QBIT_CLIENT) continue;
        if (secret(name) && url && saved[url + "_ID"] !== fingerprint(values[url]!)) continue;
        values[name] = saved[name];
      }
    }
    store.checkProwlarr(fingerprint(values.PROWLARR_URL!));
    this.#values = values;
    this.apply(cfg);
    if (saved.layout) {
      try {
        const data: Layout & { root?: string } = JSON.parse(saved.layout);
        // Up to 1.3.0 every folder was inside the media folder, so one outside means that it moved.
        const { root } = data, dirs = kinds.flatMap(k => [data[k].library, data[k].downloads]);
        if (root ? root !== cfg.mediaDir && dirs.some(d => inside(root, d) || inside(cfg.mediaDir, d)) : dirs.some(d => !inside(cfg.mediaDir, d)))
          throw new Error("The media folder changed");
        cfg.layout = layout(cfg, data);
      } catch {
        this.layoutProblem = "Media paths changed. Imports and automatic searches are paused. Check the paths and press Save Media Management";
      }
    }
  }

  apply(cfg: Config, v = this.#values) {
    cfg.prowlarr = { url: v.PROWLARR_URL!, apiKey: v.PROWLARR_API_KEY! };
    cfg.client = v.QBIT_CLIENT!;
    cfg.qbit = { url: v.QBIT_URL!, apiKey: v.QBIT_API_KEY!, username: v.QBIT_USERNAME!, password: v.QBIT_PASSWORD! };
    cfg.qbitMediaDir = v.QBIT_MEDIA_DIR!;
    cfg.usenet = v.USENET_URL ? { client: v.USENET_CLIENT!, url: v.USENET_URL, apiKey: v.USENET_API_KEY!,
      username: v.USENET_USERNAME!, password: v.USENET_PASSWORD! } : undefined;
    cfg.hardcover = { ...cfg.hardcover, apiKey: v.HARDCOVER_API_KEY! };
  }

  page() {
    return Object.fromEntries(Object.entries(this.#values).map(([name, value]) => [name, {
      fixed: this.#fixed.has(name), saved: Boolean(value), value: secret(name) || (name.endsWith("_URL") && /[?#@]/.test(value)) ? "" : value,
    }]));
  }

  #candidate(service: Service, data: Values) {
    if (typeof service !== "string" || !Object.hasOwn(fields, service)) throw new Error("Choose a connection");
    const v = { ...this.#values };
    if (service === "usenet" && data.remove === "yes") {
      for (const name of fields.usenet) v[name] = name === "USENET_CLIENT" ? "SABnzbd" : "";
      return v;
    }
    for (const name of fields[service]) {
      const value = data[name];
      if (this.#fixed.has(name) || value === undefined || (secret(name) && value === "")) continue;
      if (typeof value !== "string" || !value.trim() || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value))
        throw new Error("Check for an empty field, line break or very long value");
      v[name] = name.endsWith("_URL") ? address(value) : value;
    }
    if (service === "usenet") {
      if (!v.USENET_URL || !["SABnzbd", "NZBGet"].includes(v.USENET_CLIENT!)) throw new Error("Choose a Usenet client and address");
      if (v.USENET_CLIENT === "SABnzbd") {
        v.USENET_USERNAME = v.USENET_PASSWORD = "";
        if (!v.USENET_API_KEY) throw new Error("Enter the SABnzbd API key");
      } else {
        v.USENET_API_KEY = "";
        if (!v.USENET_USERNAME || !v.USENET_PASSWORD) throw new Error("Enter the NZBGet login");
      }
    }
    if (service === "hardcover") v.HARDCOVER_API_KEY = v.HARDCOVER_API_KEY!.replace(/^Bearer\s+/i, "");
    if (service === "qbit") {
      v.QBIT_MEDIA_DIR = clientPath(v.QBIT_MEDIA_DIR!);
      if (!["qBittorrent", "Transmission", "Deluge", "rTorrent"].includes(v.QBIT_CLIENT!)) throw new Error("Choose a download client");
      if (v.QBIT_CLIENT !== "qBittorrent") {
        v.QBIT_API_KEY = "";
        if (v.QBIT_CLIENT === "Deluge") v.QBIT_USERNAME = "";
      } else if (data.QBIT_API_KEY && !this.#fixed.has("QBIT_API_KEY")) {
        v.QBIT_USERNAME = v.QBIT_PASSWORD = "";
      } else if ((data.QBIT_USERNAME || data.QBIT_PASSWORD) && !this.#fixed.has("QBIT_API_KEY")) v.QBIT_API_KEY = "";
    }
    const url = fields[service].find(n => n.endsWith("_URL"));
    if (url && (v[url] !== this.#values[url] || v.QBIT_CLIENT !== this.#values.QBIT_CLIENT || v.USENET_CLIENT !== this.#values.USENET_CLIENT)) {
      for (const name of fields[service]) {
        if (secret(name) && v[name] && !data[name]) throw new Error("Enter the login again for the new address");
      }
    }
    if (service === "qbit" && !v.QBIT_API_KEY && !(v.QBIT_PASSWORD && (v.QBIT_USERNAME || v.QBIT_CLIENT === "Deluge")))
      throw new Error("Enter the client login or a qBittorrent API key");
    if (service !== "usenet" && service !== "qbit" && !v[fields[service].at(-1)!]) throw new Error("Enter an API key");
    return v;
  }

  async test(cfg: Config, service: Service, data: Values) {
    const copy = { ...cfg };
    this.apply(copy, this.#candidate(service, data));
    if (service === "prowlarr") return new Prowlarr(copy.prowlarr, true).test();
    if (service === "usenet") return usenet(copy).test();
    if (service === "qbit") return client({ ...copy, locked: true }).test();
    return new Hardcover(copy.hardcover).test();
  }

  media(cfg: Config): Layout {
    return cfg.layout ?? {
      torrent: "link", usenet: "link", deleteBooks: false, saveDetails: false,
      audiobook: { ...folders(cfg, "audiobook"), remote: "" },
      ebook: { ...folders(cfg, "ebook"), remote: "" },
    };
  }

  saveLayout(cfg: Config, data: Layout) {
    const next = layout(cfg, data);
    this.#store.saveConnections({ ...this.#store.connections(), layout: JSON.stringify({ ...next, root: cfg.mediaDir }) }, fingerprint(cfg.prowlarr.url));
    cfg.layout = next;
    this.layoutProblem = null;
  }

  save(cfg: Config, service: Service, data: Values) {
    const v = service === "hardcover" && data.remove === "yes" && !this.#fixed.has("HARDCOVER_API_KEY")
      ? { ...this.#values, HARDCOVER_API_KEY: "" } : this.#candidate(service, data);
    if (service === "qbit") rules(this.#store.rules(), v.QBIT_CLIENT);
    if (cfg.layout) layout({ ...cfg, qbitMediaDir: v.QBIT_MEDIA_DIR! }, cfg.layout);
    const saved = this.#store.connections();
    for (const name of fields[service]) {
      if (name.endsWith("_URL")) saved[name + "_ID"] = fingerprint(v[name]!);
      if (!this.#fixed.has(name)) saved[name] = v[name]!;
      else delete saved[name];
    }
    this.#store.saveConnections(saved, fingerprint(v.PROWLARR_URL!));
    if (v.PROWLARR_URL !== this.#values.PROWLARR_URL) this.sitesVersion = randomUUID();
    this.#values = v;
    this.apply(cfg);
  }
}
