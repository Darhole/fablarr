import { FORMATS, judge, norm } from "./match.ts";
import { folders, type Folders } from "./media.ts";
import type { Store } from "./store.ts";
import type { Item } from "./types.ts";

export function upgradable(cfg: Folders, item: Item, store: Store) {
  const { upgrade, cutoff, bin } = folders(cfg, item.kind);
  const order = FORMATS[item.kind];
  return !!(upgrade && bin && item.status === "have" && item.path && item.format && order.indexOf(item.format) > order.indexOf(cutoff) &&
    edition(item, store.edition(item.id) ?? "")?.format === item.format);
}

/** Fail closed when we can't identify the edition from the release itself. */
export function edition(item: Item, title: string, published?: number | null) {
  const order = FORMATS[item.kind];
  const text = norm(title);
  if (!item.year || !/^(english|eng|en)$/i.test(item.language ?? "") || !/\b(english|eng|en)\b/.test(text)) return;
  const years = text.match(/\b(?:19|20)\d\d\b/g);
  if (!years || years.some(y => Number(y) !== item.year)) return;
  if (item.kind === "audiobook") {
    if (!item.narrators.length || item.narrators.some(n => !(" " + text + " ").includes(" " + norm(n) + " "))) return;
  }
  const result = judge(title, item, { anyFormat: true, published });
  if (result.verdict !== "match" || !result.format || order.filter(f => text.split(" ").includes(f)).length !== 1) return;
  return result;
}

export function improvement(item: Item, title: string, published?: number | null) {
  const result = edition(item, title, published);
  const order = FORMATS[item.kind];
  if (!result?.format || order.indexOf(result.format) >= order.indexOf(item.format ?? "")) return;
  return result;
}
