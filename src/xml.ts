// A small subset for indexer replies and NZBs. No DTDs, external resources or entity definitions.
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", apos: "'", quot: '"' };
function decode(value: string) {
  if (/&(?!(?:amp|lt|gt|apos|quot);)/.test(value)) throw new Error("Unsupported XML entity");
  return value.replace(/&(amp|lt|gt|apos|quot);/g, (_, name) => entities[name]!);
}

interface Element {
  start: number;
  name: string;
  attrs: Record<string, string>;
  text: string;
}

/** Visits elements as they close. Keeps only the current branch in memory. */
export function xml(data: Buffer | string, visit: (element: Element, parent: Element | undefined, end: number) => void) {
  const bad = new Error("That answer wasn't valid. It may be a login or error page instead. Check the address and API path");
  const input = typeof data === "string" ? data : new TextDecoder("utf-8", { fatal: true }).decode(data);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(input)) throw bad;
  const stack: Element[] = [];
  let root = "", i = 0, count = 0;
  const tag = /<([\w:.-]+)/y;
  const attr = /\s+([\w:.-]+)\s*=\s*("[^"<]*"|'[^'<]*')/y;
  const end = /\s*(\/?)>/y;
  const close = /<\/([\w:.-]+)\s*>/y;
  function finish(name: string) {
    const node = stack.pop();
    if (!node || node.name !== name) throw bad;
    visit(node, stack.at(-1), i);
  }
  while (i < input.length) {
    const current = stack.at(-1);
    if (input[i] !== "<") {
      const next = input.indexOf("<", i);
      const text = input.slice(i, next < 0 ? input.length : next);
      if (current) current.text += decode(text);
      else if (text.trim()) throw bad;
      i += text.length;
      continue;
    }
    if (input.startsWith("<!--", i) || input.startsWith("<![CDATA[", i) || input.startsWith("<?xml ", i) && !root) {
      const ending = input[i + 1] === "?" ? "?>" : input[i + 2] === "-" ? "-->" : "]]>";
      const next = input.indexOf(ending, i + 4);
      if (next < 0) throw bad;
      if (ending === "]]>") {
        if (!current) throw bad;
        current.text += input.slice(i + 9, next);
      }
      i = next + ending.length;
      continue;
    }
    close.lastIndex = tag.lastIndex = i;
    const closing = close.exec(input);
    if (closing) {
      i = close.lastIndex;
      finish(closing[1]!);
      continue;
    }
    const start = i;
    const name = tag.exec(input)?.[1];
    if (!name || (!current && root) || stack.length >= 40 || ++count > 200_000) throw bad;
    root ||= name;
    const attrs = Object.create(null);
    i = tag.lastIndex;
    for (let n = 0; ; n++) {
      attr.lastIndex = i;
      const pair = attr.exec(input);
      if (!pair) break;
      if (n >= 64 || pair[1]! in attrs) throw bad;
      attrs[pair[1]!] = decode(pair[2]!.slice(1, -1));
      i = attr.lastIndex;
    }
    end.lastIndex = i;
    const ending = end.exec(input);
    if (!ending) throw bad;
    i = end.lastIndex;
    stack.push({ start, name, attrs, text: "" });
    if (ending[1]) finish(name);
  }
  if (!root || stack.length) throw bad;
  return root;
}
