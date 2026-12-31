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

export const readJson = async (res: Response): Promise<any> => JSON.parse((await readBody(res)).toString("utf8"));

export function address(value: string) {
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value) || /[?#@\\\s]/.test(value))
    throw new Error("Use an http:// or https:// address without a login, query or fragment");
  return new URL(value).href.replace(/\/+$/, "");
}
