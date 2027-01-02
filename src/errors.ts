export class AlreadyOwned extends Error {}

/** What people may see of an error. Messages written for them are plain Errors; anything else could quote data it shouldn't. */
export function publicMessage(e: unknown): string {
  const code = (e as { code?: unknown })?.code;
  if (typeof code === "string") return `Something went wrong (${code})`;
  const builtIn = e instanceof SyntaxError || e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError;
  return e instanceof Error && !builtIn ? e.message : "Something went wrong";
}
