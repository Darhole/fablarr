import { createHash } from "node:crypto";
import type { Release } from "./types.ts";

export const blockedNote = "Blocked after a failed download";
export const retryLimit = "Three tries in 24 hours. Check the failed downloads in Review";

export interface Attempt {
  key: string;
  link: string;
  title: string;
  site: string;
  itemId: number;
  progressAt: number;
}
export interface Block {
  key: string;
  link: string;
  title: string;
  site: string;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const newsKey = (r: Release) => "u" + digest(JSON.stringify([r.siteId, r.title, r.size]));

/** A torrent URL can hide the hash until the client file is fetched. Remember its fingerprint too. */
export function attempt(r: Release, itemId: number, hash: string): Attempt {
  return { key: r.protocol === "usenet" ? newsKey(r) : hash, link: digest(r.url), title: r.title, site: r.site,
    itemId, progressAt: Date.now() };
}

export function blocked(r: Release, blocks: Block[]) {
  if (!blocks.length) return false;
  if (r.protocol === "usenet") return blocks.some(b => b.key === newsKey(r));
  const hash = r.infoHash || /xt=urn:btih:([a-f0-9]{40})/i.exec(r.url)?.[1];
  const link = digest(r.url);
  return blocks.some(b => b.key === hash?.toLowerCase() || (!hash && b.link === link));
}
