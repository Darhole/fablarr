// Reads the torrent info hash used to identify a job across clients.
import { createHash } from "node:crypto";

const notTorrent = "Not a torrent file. The indexer may have sent a login or error page instead. Check your account there, or try another release";

/** Returns the index just past the bencoded value that starts at `i`. */
function skip(b: Buffer, i: number, depth = 0): number {
  if (depth > 50) throw new Error(notTorrent);
  const c = b[i];
  if (c === 0x69) {
    const e = b.indexOf(0x65, i); // i...e
    if (e < 0) throw new Error(notTorrent);
    return e + 1;
  }
  if (c === 0x6c || c === 0x64) {
    i++; // l...e or d...e
    while (b[i] !== 0x65) i = skip(b, i, depth + 1);
    return i + 1;
  }
  return text(b, i)[1];
}

/** Where the text that starts at `i` begins and ends, after its length. */
function text(b: Buffer, i: number): [number, number] {
  const colon = b.indexOf(0x3a, i);
  const digits = colon < 0 || colon - i > 10 ? "" : b.toString("latin1", i, colon);
  if (!/^\d+$/.test(digits)) throw new Error(notTorrent);
  const to = colon + 1 + Number(digits);
  if (to > b.length) throw new Error(notTorrent);
  return [colon + 1, to];
}

export function infoHash(b: Buffer): string {
  if (b[0] !== 0x64) throw new Error(notTorrent);
  for (let i = 1; b[i] !== 0x65; ) {
    const [from, to] = text(b, i);
    const next = skip(b, to);
    if (b.toString("latin1", from, to) === "info") return createHash("sha1").update(b.subarray(to, next)).digest("hex");
    i = next;
  }
  throw new Error(notTorrent);
}

export function magnetHash(magnet: string): string {
  const hex = /xt=urn:btih:([0-9a-f]{40})/i.exec(magnet)?.[1];
  if (!hex) throw new Error("Fablarr can't use this magnet link. Try another release");
  return hex.toLowerCase();
}
