import path from "node:path";
import type { Item } from "./types.ts";

export type Named = Pick<Item, "kind" | "title" | "authors" | "series" | "seriesNo"> & Partial<Item>;
export const defaults = { pattern: "{Author}/{Series}/{SeriesNo} - {Title} ({Year})", rename: false, filePattern: "{Title} - {Part}" };
const tokens = "Author Title Subtitle Series SeriesNo Year Narrator Publisher Language Format".split(" ");

export function patterns(data: Partial<typeof defaults>) {
  const { pattern = defaults.pattern, filePattern = defaults.filePattern, rename = false } = data;
  if (typeof rename !== "boolean") throw new Error("Choose whether to rename files");
  for (const [text, file] of [[pattern, false], [filePattern, true]] as const) {
    if (typeof text !== "string" || text.length > 500 || /[\\\x00-\x1f]/.test(text) ||
        text.split("/").some(part => !part.trim() || /^\.+$/.test(part.trim())) || (file && text.includes("/")))
      throw new Error("Use simple names and / only between folders");
    const rest = text.replace(/\{(\w+)\}/g, (token, name) => tokens.includes(name) || file && name === "Part" ? "" : token);
    if (/[{}]/.test(rest)) throw new Error("Check the tokens in the pattern");
    if (!file && (!text.includes("{Author}") || !text.split("/").at(-1)!.includes("{Title}")))
      throw new Error("Include {Author} and put {Title} in the last folder");
    if (file && !text.includes("{Title}")) throw new Error("Include {Title} in the file name");
  }
  return { pattern, filePattern, rename };
}

export function safeName(name: string): string {
  const clean = name
    .replace(/\s*[:/\\]\s*/g, " - ")
    .replace(/[\u0000-\u001f\u007f<>"|?*]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+/, "");
  if (!clean) throw new Error("The book has no usable name for its folder");
  return clean.slice(0, 150).trim();
}

export function render(pattern: string, b: Named, part = "") {
  const values: Record<string, unknown> = {
    Author: b.authors[0] || "Unknown Author", Title: b.title, Subtitle: b.subtitle, Series: b.series,
    SeriesNo: b.seriesNo?.replace(/^\d+/, n => n.padStart(2, "0")), Year: b.year, Narrator: b.narrators?.join(", "),
    Publisher: b.publisher, Language: b.language, Format: b.format?.toUpperCase(), Part: part,
  };
  return pattern.split("/").flatMap(segment => {
    // Keep metadata separate from the pattern so punctuation inside a title survives.
    const token = /\{(\w+)\}/g;
    const present = (s: string) => [...s.matchAll(token)].some(m => values[m[1]!]);
    if (segment.includes("{") && !present(segment)) return [];
    const trim = (s: string) => s.replace(token, (key, name) => values[name] ? key : "")
      .replace(/^[\s.,:_–—-]+|[\s.,:_–—-]+$/g, "").replace(/([,:_–—-])(?:\s*[,:_–—-])+/g, "$1");
    const text = trim(segment.replace(/\([^()]*\)|\[[^\[\]]*\]/g, group =>
      !group.includes("{") ? group : present(group) ? group[0] + trim(group.slice(1, -1)) + group.at(-1) : ""));
    return [safeName(text.replace(token, (_, name) => String(values[name])))];
  });
}

export function fileNames<T extends { to: string }>(files: T[], book: Named, pattern: string) {
  const disc = (file: string) => Number(/(?:disc|disk|cd|part|pt)[ ._-]*(\d+)/i.exec(path.dirname(file))?.[1] ?? 0);
  const sorted = files.toSorted((a, b) => disc(a.to) - disc(b.to) || a.to.localeCompare(b.to, "en", { numeric: true }));
  const digits = Math.max(2, String(files.length).length);
  sorted.forEach((f, i) => {
    const part = files.length > 1 ? String(i + 1).padStart(digits, "0") : "";
    const text = part && !pattern.includes("{Part}") ? pattern + " - {Part}" : pattern;
    const extension = path.extname(f.to);
    const [name] = render(text, { ...book, format: extension.slice(1) }, part);
    // Truncating a long title must not drop the track number.
    const base = part && name!.length >= 147 ? name!.slice(0, 147 - digits).trim() + " - " + part : name!;
    f.to = path.join(path.dirname(f.to), base + extension);
  });
}

export function examples(data: Partial<typeof defaults> & { naming: string }, kind: Item["kind"]) {
  const { pattern, rename, filePattern } = patterns(data);
  const folder = data.naming === "custom" ? pattern : data.naming === "series" ? "{Author}/{Series}/{SeriesNo} - {Title}"
    : data.naming === "title" ? "{Author}/{Title}" : "{Author}/{Author} - {Title}";
  return [true, false].map(series => {
    const format = kind === "ebook" ? "epub" : "mp3";
    const b = { kind, title: series ? "High Tide" : "North Wind", authors: ["Mira West"], series: series ? "Tides" : null,
      seriesNo: series ? "2" : null, year: series ? 2024 : null, narrators: kind === "ebook" ? [] : ["Tom Reyes"],
      subtitle: series ? "A journey" : null, language: "English", publisher: "Coast Books", format };
    const files = (series && kind === "audiobook" ? ["01", "02"] : ["Book"]).map(name => ({ to: name + "." + format }));
    if (rename) fileNames(files, b, filePattern);
    return [...render(folder, b), files[0]!.to].join("/");
  });
}
