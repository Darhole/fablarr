import { Detailed } from "./errors.ts";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const HOME = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3]] as const) HOME.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) HOME.addSubnet(net, bits, "ipv6");

/** Whether an address leads to this computer or a private network, by any of the addresses its name has. */
export async function isPrivate(url: string): Promise<boolean> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const found = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  return found.some((a) => HOME.check(a, isIP(a) === 6 ? "ipv6" : "ipv4"));
}

/** Reads an answer into memory, and stops if it's far bigger than any real one. */
export async function readBody(res: Response, max = 20_000_000): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (!res.body) return Buffer.alloc(0);
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    if ((size += chunk.length) > max) throw new Error("The answer was too big");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Says which address didn't answer. Only the origin, as the rest could hold a login or key. */
export function unreachable(name: string, url: string, e: unknown) {
  const origin = URL.canParse(url) ? new URL(url).origin : "its address";
  const { name: kind, cause } = (e ?? {}) as { name?: string; cause?: { message?: string } };
  const local = URL.canParse(url) && /^(localhost|127\..*|\[::1\])$/.test(new URL(url).hostname);
  return new Detailed(`Couldn't reach ${name}`, kind === "TimeoutError" ? `${origin} took too long to answer`
    : cause?.message === "unexpected redirect" ? `${origin} sent Fablarr to another address. Enter the one it ends up at`
    : `Nothing usable answered at ${origin}. ${local ? "In Docker, that's Fablarr's own container. Try host.docker.internal, or the other container's name" : "Check the address, and that it's running"}`);
}

const REASONS = new Set(["api key incorrect", "api key required", "access denied", "duplicate torrent", "invalid or corrupt torrent file"]);
/** A service's own reason, if it's a known one. Anything else could hold an address or a key. */
export function said(reason: unknown) {
  return typeof reason === "string" && REASONS.has(reason.trim().toLowerCase()) ? ": " + reason.trim() : "";
}

export const readJson = async (res: Response): Promise<any> => JSON.parse((await readBody(res)).toString("utf8"));

export function address(value: string) {
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value) || /[?#@\\\s]/.test(value))
    throw new Error("Use an http:// or https:// address without a login, query or fragment");
  return new URL(value).href.replace(/\/+$/, "");
}
