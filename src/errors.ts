export class AlreadyOwned extends Error {}

/**
 * An error with more to say on Fablarr's own page, such as a path or an address. Everyone else gets `brief`: Library Card,
 * the setup page and the container's log, which people share when they ask for help.
 */
export class Detailed extends Error {
  brief: string;
  constructor(brief: string, detail: string) {
    super(`${brief}. ${detail}`);
    this.brief = brief;
  }
}

/** What anyone may see of an error. Messages written for them are plain Errors; anything else could quote data it shouldn't. */
export function publicMessage(e: unknown): string {
  if (e instanceof Detailed) return e.brief;
  const code = (e as { code?: unknown })?.code;
  if (typeof code === "string") return `Something went wrong (${code})`;
  const builtIn = e instanceof SyntaxError || e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError;
  return e instanceof Error && !builtIn ? e.message : "Something went wrong";
}

/** What the owner sees after signing in. Names the files behind a system error, but only for file calls. */
export function ownerMessage(e: unknown): string {
  return e instanceof Detailed ? e.message : fileProblem(e) ?? publicMessage(e);
}

const FILE_CALLS = new Set(["access", "chmod", "close", "copyfile", "fsync", "link", "lstat", "mkdir", "open", "opendir", "read", "readlink",
  "realpath", "rename", "rmdir", "scandir", "stat", "statfs", "unlink", "write"]);

function fileProblem(e: unknown): string | null {
  const { code, syscall, path, dest } = (e ?? {}) as Record<string, unknown>;
  if (!(e instanceof Error) || typeof code !== "string" || !FILE_CALLS.has(String(syscall))) return null;
  const local = [path, dest].filter((p): p is string => typeof p === "string" && p.startsWith("/")).map(p => p.replace(/[\x00-\x1f\x7f]/g, "?"));
  const where = local.join(" or ") || "a file";
  switch (code) {
    case "ENOENT": return `Fablarr can't find ${where}. Check the folders in Settings > Media Management, and that compose.yml gives Fablarr the same files`;
    case "EACCES": case "EPERM": return `Fablarr isn't allowed to use ${where}. Check who owns it, and the user set in compose.yml (${code})`;
    case "EROFS": return `Fablarr can't change ${where}, as it's read-only. Check its line in compose.yml`;
    case "ENOSPC": case "EDQUOT": return `There's no space left for ${where} (${code})`;
    case "EIO": case "ESTALE": case "ENOTCONN": case "EHOSTDOWN": case "ETIMEDOUT":
      return `Fablarr couldn't read or write ${where}. Check its disk or network share (${code})`;
    default: return `Something went wrong with ${where} (${code})`;
  }
}
