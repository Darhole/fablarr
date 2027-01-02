// Only the XML-RPC scalar and array responses used below. No DTDs, entities or external content.
import { clientPath, windows } from "./client-path.ts";
import { Locked } from "./config.ts";
import { torrent } from "./download.ts";
import type { Client } from "./clients.ts";

const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const decode = (s: string) => s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&");

function parse(xml: string) {
  if (!xml.includes("<methodResponse>") || xml.includes("<fault>") || xml.includes("<!"))
    throw new Error("rTorrent refused the request, or that address isn't rTorrent. Check the full address, usually ending in /RPC2");
  const stack: any[][] = [[]];
  let values = 0;
  for (const m of xml.matchAll(/<array>|<\/array>|<(string|int|i4|i8|ex:i8|boolean|double)>([^<]*)<\/\1>|<string\s*\/>/g)) {
    if (++values > 250_000) throw new Error("Too many rTorrent results");
    if (m[0] === "<array>") {
      if (stack.length > 3) throw new Error("rTorrent sent an answer Fablarr can't read");
      stack.push([]);
    } else if (m[0] === "</array>") {
      const row = stack.pop();
      stack.at(-1)!.push(row);
    } else stack.at(-1)!.push(!m[1] || m[1] === "string" ? decode(m[2] ?? "") : Number(m[2]));
  }
  if (stack.length !== 1 || stack[0]!.length !== 1) throw new Error("rTorrent sent an answer Fablarr can't read");
  return stack[0]![0];
}

export class RTorrent implements Client {
  #post: (body: string) => Promise<string>;
  #locked: boolean;
  constructor(post: (body: string) => Promise<string>, locked: boolean) {
    this.#post = post;
    this.#locked = locked;
  }

  async #call(method: string, ...args: (string | Buffer)[]) {
    const params = args.map(a => typeof a === "string" ? `<string>${escape(a)}</string>` : `<base64>${a.toString("base64")}</base64>`);
    const body = params.map(p => `<param><value>${p}</value></param>`).join("");
    return parse(await this.#post(`<methodCall><methodName>${method}</methodName><params>${body}</params></methodCall>`));
  }

  async test() {
    if (typeof await this.#call("system.client_version") !== "string") throw new Error("That address answered, but not the way rTorrent does. Check the full address, usually ending in /RPC2");
  }
  async missingCategories() { return []; }

  async list(category: string) {
    return (await this.inventory())(category);
  }

  async all() { return (await this.inventory())(""); }

  async inventory() {
    const rows: any[][] = await this.#call("d.multicall2", "", "main", "d.hash=", "d.name=", "d.directory=",
      "d.custom1=", "d.completed_bytes=", "d.size_bytes=", "d.complete=", "d.hashing=", "d.is_active=", "d.is_multi_file=");
    if (!Array.isArray(rows) || rows.some(r => !Array.isArray(r) || r.length !== 10 ||
      r.slice(0, 4).some(v => typeof v !== "string") || !r.slice(4).every(Number.isSafeInteger)))
      throw new Error("rTorrent sent job details Fablarr can't read. Check that the address leads to rTorrent itself, not a page such as ruTorrent");
    return (category: string) => rows.filter(r => !category || r[3] === category).map(([hash, name, dir, , done, size, complete, hashing, active, multi]) =>
      // Files left out on purpose keep the byte count below the full size, so "complete" decides.
      ({ ...torrent(hash, name, dir, complete ? 1 : size ? Math.min(done / size, 0.999) : 0, !!complete && !hashing, false),
        ownDirectory: multi === 1, active: !!active && !hashing && !complete }));
  }

  async files(hash: string) {
    const rows: any[][] = await this.#call("f.multicall", hash.toUpperCase(), "", "f.path=", "f.size_bytes=", "f.priority=");
    if (!Array.isArray(rows) || rows.some(r => !Array.isArray(r) || r.length !== 3 ||
      typeof r[0] !== "string" || !Number.isSafeInteger(r[1]) || !Number.isSafeInteger(r[2])))
      throw new Error("rTorrent sent file details Fablarr can't read. Check that the address leads to rTorrent itself, not a page such as ruTorrent");
    return rows.map(([name, size, priority]) => ({ name, size, wanted: priority > 0 }));
  }

  async add(data: Parameters<Client["add"]>[0], category: string, dir: string, check?: () => void) {
    if (this.#locked) throw new Locked();
    // rTorrent interprets the last arguments as commands. Only allow simple literal values.
    clientPath(dir);
    const literal = windows(dir) ? /^(?:[a-z]:|[\\/])[\w.\\/-]+$/i : /^\/[\w./-]+$/;
    if (!literal.test(dir) || !/^[\w.-]+$/.test(category))
      throw new Error("Use simple rTorrent paths and labels without spaces or punctuation");
    await check?.();
    const file = "file" in data;
    await this.#call(file ? "load.raw_start" : "load.start", "", file ? data.file : data.magnet,
      "d.directory.set=" + dir.replaceAll("\\", "/"), "d.custom1.set=" + category);
  }
}
