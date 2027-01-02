import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { folders, kinds, realFolder, type Folders } from "./media.ts";
import { noSpace } from "./transfer.ts";
import { lstatSync, readdirSync, statfsSync, unlinkSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { createInflateRaw, crc32 } from "node:zlib";

const invalid = () => new Error("Damaged or unsupported zip. Try another release, or extract it yourself");
// Legacy ZIP names use CP437. Some writers omit the flag even for UTF-8.
const cp437 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";
function decodeName(bytes: Buffer, flags: number) {
  if (isUtf8(bytes)) return bytes.toString("utf8");
  if (flags & 0x800) throw new Error("Invalid UTF-8 file name in the zip");
  return bytes.toString("latin1").replace(/[\x80-\xff]/g, c => cp437[c.charCodeAt(0) - 128]!);
}

const limit = 20 * 1024 ** 3;

async function read(file: FileHandle, at: number, length: number) {
  if (!Number.isSafeInteger(at) || at < 0) throw invalid();
  const data = Buffer.alloc(length);
  for (let offset = 0; offset < length;) {
    const { bytesRead } = await file.read(data, offset, length - offset, at + offset);
    if (!bytesRead) throw invalid();
    offset += bytesRead;
  }
  return data;
}

export interface Entry {
  archive: string;
  name: string;
  rawName: Buffer;
  size: number;
  packed: number;
  offset: number;
  method: number;
  crc: number;
  flags: number;
  end: number;
}

// ZIP64 replaces only the fields that overflowed, in this order.
function lengths(extra: Buffer, ...values: number[]) {
  for (let i = 0; i < extra.length;) {
    if (i + 4 > extra.length) throw invalid();
    const id = extra.readUInt16LE(i);
    const end = i + 4 + extra.readUInt16LE(i + 2);
    if (end > extra.length) throw invalid();
    if (id === 1) {
      let pos = i + 4;
      return values.map(n => {
        if (n !== 0xffffffff) return n;
        pos += 8;
        if (pos > end) throw invalid();
        return Number(extra.readBigUInt64LE(pos - 8));
      });
    }
    i = end;
  }
  if (values.includes(0xffffffff)) throw invalid();
  return values;
}

/** Read only the bounded directory. Match files doesn't inflate anything. */
export async function entries(archive: string, bytes: number): Promise<Entry[]> {
  const file = await open(archive);
  try {
    const tail = await read(file, Math.max(0, bytes - 65557), Math.min(bytes, 65557));
    const i = tail.lastIndexOf(Buffer.from("504b0506", "hex"));
    if (i < 0 || i + 22 > tail.length || i + 22 + tail.readUInt16LE(i + 20) !== tail.length || tail.readUInt32LE(i + 4)) throw invalid();
    let count = tail.readUInt16LE(i + 10);
    let length = tail.readUInt32LE(i + 12);
    let end = tail.readUInt32LE(i + 16);
    let footer = bytes - tail.length + i;
    if (count !== tail.readUInt16LE(i + 8)) throw invalid();
    if (count === 65535 || end === 0xffffffff || length === 0xffffffff) {
      const locator = await read(file, footer - 20, 20);
      if (locator.readUInt32LE() !== 0x07064b50 || locator.readUInt32LE(16) !== 1) throw invalid();
      const position = Number(locator.readBigUInt64LE(8));
      if (position + 56 > footer - 20) throw invalid();
      footer = position;
      const record = await read(file, footer, 56);
      if (record.readUInt32LE() !== 0x06064b50 || record.readBigUInt64LE(16)) throw invalid();
      count = Number(record.readBigUInt64LE(32));
      length = Number(record.readBigUInt64LE(40));
      end = Number(record.readBigUInt64LE(48));
    }
    if (count > 5000 || length > 8 * 1024 ** 2 || end + length !== footer) throw invalid();
    const dir = await read(file, end, length);
    const result: Entry[] = [];
    const seen = new Set<string>();
    let total = 0, p = 0;
    for (let j = 0; j < count; j++) {
      if (p + 46 > length || dir.readUInt32LE(p) !== 0x02014b50 || dir.readUInt16LE(p + 34)) throw invalid();
      const flags = dir.readUInt16LE(p + 8);
      const method = dir.readUInt16LE(p + 10);
      const crc = dir.readUInt32LE(p + 16);
      const attr = dir.readUInt32LE(p + 38);
      const type = attr >>> 28;
      const start = p + 46;
      const after = start + dir.readUInt16LE(p + 28);
      const next = after + dir.readUInt16LE(p + 30);
      const [size, packed, offset] = lengths(dir.subarray(after, next), dir.readUInt32LE(p + 24),
        dir.readUInt32LE(p + 20), dir.readUInt32LE(p + 42)) as [number, number, number];
      p = next + dir.readUInt16LE(p + 32);
      if (p > length || after - start > 4096 || offset + 30 + packed > end) throw invalid();
      if (flags & ~0x80e || (method !== 0 && method !== 8) || (!method && packed !== size))
        throw new Error(flags & 1 ? "This zip needs a password. Extract it yourself and add the book to your library by hand" : "This zip is packed in a way Fablarr can't open. Extract it yourself and add the book to your library by hand");
      const rawName = dir.subarray(start, after);
      const name = decodeName(rawName, flags);
      const folder = name.endsWith("/");
      const key = (folder ? name.slice(0, -1) : name).normalize().toLowerCase();
      if (/[\\\x00-\x1f]/.test(key) || key.split("/").some(s => !s || s === "." || s === ".." || /^[a-z]:/.test(s)) ||
          seen.has(key) || (type && type !== (folder ? 4 : 8)) || (attr & 0x408) || (!folder && attr & 16))
        throw new Error("Unsafe or duplicate file name in the zip, so Fablarr didn't open it. Check the release before you extract it yourself");
      seen.add(key);
      total += size;
      if (total > limit || size > packed * 200 || (folder && size)) throw new Error("This zip is over Fablarr's limits for unpacking, or has a damaged folder entry. Check the release before you extract it yourself");
      if (/\.(zip|rar|7z|tar|tgz|gz)$/i.test(key)) throw new Error("This zip holds another archive, which Fablarr doesn't open. Extract it yourself and add the book to your library by hand");
      if (!folder) result.push({ archive, name, rawName, size, packed, offset, method, crc, flags, end });
    }
    if (p !== length) throw invalid();
    return result;
  } finally { await file.close(); }
}

/** The caller supplies a private scratch filename, never the path from the archive. */
async function extract(entry: Entry, dest: FileHandle) {
  const { archive, offset, packed, method, flags, size, crc, rawName } = entry;
  const file = await open(archive);
  try {
    const header = await read(file, offset, 30);
    const length = header.readUInt16LE(26);
    const start = offset + 30 + length + header.readUInt16LE(28);
    if (header.readUInt32LE() !== 0x04034b50 || header.readUInt16LE(6) !== flags || header.readUInt16LE(8) !== method ||
        start + packed > entry.end || !(await read(file, offset + 30, length)).equals(rawName)) throw invalid();
    let bytes = 0, sum = 0;
    const input = packed ? file.createReadStream({ start, end: start + packed - 1, autoClose: false }) : [];
    const inflate = method ? createInflateRaw() : null;
    async function* check(chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        bytes += chunk.length;
        if (bytes > size) throw invalid();
        sum = crc32(chunk, sum);
        yield chunk;
      }
      if (bytes !== size || sum !== crc || (inflate && inflate.bytesWritten !== packed)) throw invalid();
    }
    const output = dest.createWriteStream();
    if (inflate) await pipeline(input, inflate, check, output);
    else await pipeline(input, check, output);
  } finally { await file.close(); }
}

// Flat, private names mean no path supplied by a zip is ever created in staging.
export function recoverArchives(cfg: Folders) {
  for (const kind of kinds) {
    const { library } = folders(cfg, kind);
    try {
      realFolder(cfg.mediaDir, library);
      for (const name of readdirSync(library)) {
        if (!/^\.fablarr-zip-[a-f0-9-]{36}\.partial$/.test(name)) continue;
        const file = path.join(library, name);
        if (lstatSync(file).isFile()) unlinkSync(file);
      }
    } catch { /* The library disk may be offline. */ }
  }
}

export async function staged<T>(library: string, entries: Entry[], use: (paths: string[]) => Promise<T>) {
  const space = statfsSync(library);
  const needed = entries.reduce((sum, e) => sum + e.size, 0), free = space.bavail * space.bsize;
  if (free < needed) throw noSpace(BigInt(needed), BigInt(free));
  const paths: string[] = [];
  try {
    for (const entry of entries) {
      const file = path.join(library, ".fablarr-zip-" + randomUUID() + ".partial");
      const dest = await open(file, "wx");
      paths.push(file);
      try { await extract(entry, dest); } finally { await dest.close(); }
    }
    return await use(paths);
  } finally {
    for (const file of paths) if (lstatSync(file, { throwIfNoEntry: false })) unlinkSync(file);
  }
}
