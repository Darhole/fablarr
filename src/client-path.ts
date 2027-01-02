import { posix, win32 } from "node:path";

export const windows = (dir: string) => /^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(dir);
const style = (dir: string) => windows(dir) ? win32 : posix;

function unsafe(value: string, win: boolean) {
  if (/[\x00-\x1f]/.test(value)) return true;
  if (!win) return value.split("/").includes("..");
  return value.includes(":") || value.split(/[\\/]/).some(part => /^\.\. *$/.test(part));
}

/** Check raw components before normalization can hide a parent traversal. */
export function clientPath(dir: string) {
  const path = style(dir);
  const win = path === win32;
  const drive = /^[a-z]:[\\/]/i.test(dir);
  const share = /^(?:\\\\|\/\/)[^\\/:?]+[\\/][^\\/:?]+(?:[\\/]|$)/.test(dir);
  if (typeof dir !== "string" || dir.length > 2000 || (win ? !drive && !share : !dir.startsWith("/")) ||
      unsafe(drive ? dir.slice(2) : dir, win))
    throw new Error("Use a full client path such as /data, D:\\Media or \\\\server\\share, without ..");
  const full = path.normalize(dir);
  return full !== path.parse(full).root && full.endsWith(path.sep) ? full.slice(0, -1) : full;
}

export function clientJoin(dir: string, name: string) {
  const path = style(dir);
  if (path.isAbsolute(name) || unsafe(name, path === win32))
    throw new Error("Unsafe file path in the download client");
  return path.join(clientPath(dir), name);
}

export function clientRoot(dir: string) {
  return style(dir).parse(dir).root === dir;
}

export function clientKey(dir: string) {
  const full = clientPath(dir);
  return windows(full) ? full.toLowerCase() : full;
}

export function clientRelative(root: string, file: string) {
  if (windows(root) !== windows(file)) return null;
  const path = style(root);
  const rel = path.relative(clientPath(root), clientPath(file));
  if (path.isAbsolute(rel) || rel.split(path.sep).includes("..")) return null;
  return rel.split(path.sep).join("/");
}

export function* parentsOf(dir: string) {
  const path = style(dir);
  while (dir !== path.dirname(dir)) {
    dir = path.dirname(dir);
    yield dir;
  }
}

// A POSIX client may report a doubled leading slash. Use the mapping to disambiguate it.
export function reportedPath(dir: string, mapping: string) {
  return typeof dir === "string" && !windows(mapping) && dir.startsWith("//") ? dir.replace(/^\/+/, "/") : dir;
}

export function reportedKey(dir: string) {
  try { return clientKey(dir); }
  catch { return null; }
}

// Different clients may refer to the same mount by different names.
export function pathStyle(dir: string) {
  return !windows(dir) ? "posix" : dir[1] === ":" ? "drive" : "unc";
}

// A second drive letter or share can point at the same files. Call with normalized keys.
export function differentVolume(a: string, b: string) {
  return windows(a) && windows(b) && win32.parse(a).root !== win32.parse(b).root;
}

export function possibleAlias(other: string, ours: string) {
  return differentVolume(other, ours) && ours.split("\\").includes(win32.basename(other));
}
