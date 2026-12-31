import { DEFAULT_QUALITY, FORMATS, formatOrder, judge, norm } from "./match.ts";
import { folders, type Folders } from "./media.ts";
import type { Store } from "./store.ts";
import type { Choosing, Item, Release } from "./types.ts";

export function upgradable(cfg: Folders, item: Item, store: Store) {
  const { upgrade, cutoff, bin } = folders(cfg, item.kind);
  const settings = store.settings();
  const order = formatOrder(item.kind, settings);
  const { formats, smallest, largest } = (settings.quality ?? DEFAULT_QUALITY)[item.kind];
  if (item.kind === "audiobook" && (smallest || largest) && !item.runtimeMin) return false; // its size could never be checked
  return !!(upgrade && bin && item.status === "have" && item.path && item.format && order.indexOf(item.format) > order.indexOf(cutoff) &&
    formats.some((f) => order.includes(f) && order.indexOf(f) < order.indexOf(item.format!)) &&
    edition(item, store.edition(item.id) ?? "")?.format === item.format);
}

/** Fail closed when we can't identify the edition from the release itself. */
function edition(item: Item, title: string, opts: Choosing & Partial<Release> = {}) {
  const order = FORMATS[item.kind];
  const text = norm(title);
  if (!item.year || !/^(english|eng|en)$/i.test(item.language ?? "") || !/\b(english|eng|en)\b/.test(text)) return;
  const years = text.match(/\b(?:19|20)\d\d\b/g);
  if (!years || years.some(y => Number(y) !== item.year)) return;
  if (item.kind === "audiobook") {
    if (!item.narrators.length || item.narrators.some(n => !(" " + text + " ").includes(" " + norm(n) + " "))) return;
  }
  const result = judge(title, item, { ...opts, anyFormat: true });
  if (result.verdict !== "match" || !result.format || order.filter(f => text.split(" ").includes(f)).length !== 1) return;
  return result;
}

/** `release` is given while choosing, when its size and any words to avoid count too. */
export function improvement(item: Item, title: string, settings: Choosing, release?: Release) {
  const { quality = DEFAULT_QUALITY, avoidWords } = settings;
  const result = edition(item, title, release && { quality, avoidWords, size: release.size, published: release.published });
  const order = formatOrder(item.kind, settings);
  if (!result?.format || !quality[item.kind].formats.includes(result.format) || order.indexOf(result.format) >= order.indexOf(item.format ?? "")) return;
  return result;
}
