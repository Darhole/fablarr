// Posts book requests to a Discord channel, through a webhook the owner makes there.
import { publicMessage } from "./errors.ts";
import { readBody } from "./http.ts";
import type { Store, StoredAsk } from "./store.ts";

const DAY = 24 * 60 * 60 * 1000;
const HOSTS = ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"];

const EVENTS = {
  asked: ["New book request", 0xf1c40f],
  approved: ["Book request approved", 0x2ecc71],
  declined: ["Book request declined", 0xe74c3c],
  ready: ["Requested book is in the library", 0x58b9ff],
} as const;
export type Event = keyof typeof EVENTS;

export interface DiscordSettings {
  /** The end of the webhook's address, which is the secret part. Null while it's off. */
  hook: string | null;
  events: Record<Event, boolean>;
}
export const DISCORD_DEFAULTS: DiscordSettings = { hook: null, events: { asked: true, approved: true, declined: true, ready: true } };

/** Keeps only the number and token, so a saved address can't lead anywhere but Discord. */
export function webhook(value: unknown): string {
  const url = typeof value === "string" && URL.canParse(value.trim()) ? new URL(value.trim()) : null;
  const hook = url && /^\/api\/(?:v\d+\/)?webhooks\/(\d{1,30}\/[\w-]{1,200})\/?$/.exec(url.pathname)?.[1];
  if (!hook || url.protocol !== "https:" || url.port || !HOSTS.includes(url.hostname))
    throw new Error("Paste the whole webhook address from Discord. It starts with https://discord.com/api/webhooks/");
  return hook;
}

const clip = (text: string, max: number) => ([...text].length > max ? [...text].slice(0, max - 1).join("") + "…" : text);
/** Names and titles are shown as they are, not as Discord formatting or links. */
const plain = (text: string, max = 200) => clip(text, max).replace(/[\\*_~`|[\]<>]/g, "\\$&").replaceAll("://", ":\u200b//");

export function post(event: Event, { book, kind, status }: Pick<StoredAsk, "book" | "kind" | "status">, names: string[], at = Date.now()) {
  const [heading, color] = EVENTS[event];
  const cover = book.cover?.startsWith("https://") && URL.canParse(book.cover) ? new URL(book.cover).href : null;
  return {
    username: "Fablarr",
    allowed_mentions: { parse: [] }, // nobody gets pinged, whatever a name or title says
    embeds: [{
      author: { name: status === "waiting" ? `${heading}, waiting for approval` : heading },
      title: plain(book.title) + (book.year ? ` (${book.year})` : ""),
      description: plain(book.authors.join(", ")),
      color,
      fields: [
        { name: "Type", value: kind === "audiobook" ? "Audiobook" : "Ebook", inline: true },
        { name: "Requested by", value: plain(names.join(", ")), inline: true },
      ],
      ...(cover && cover.length < 2000 && { thumbnail: { url: cover } }),
      timestamp: new Date(at).toISOString(),
    }],
  };
}

/** Discord's answer to a post, when it's not a yes. */
class Trouble extends Error {
  status: number;
  wait: number;
  constructor(status: number, wait: number) {
    super(status === 401 || status === 403 || status === 404
      ? "Discord doesn't know this webhook any more. Make a new one and save it in Settings"
      : status === 429 ? "Discord asked for a pause" : `Discord answered with an error (${status})`);
    this.status = status;
    this.wait = wait;
  }
}

export class Discord {
  #store: Store;
  #url: string;
  #after = 0;
  #failures = 0;
  /** Discord asked for a pause, which saving Settings mustn't cut short. */
  #limited = false;
  problem: string | null = null;

  constructor(url: string, store: Store) {
    this.#url = url;
    this.#store = store;
  }

  async #send(hook: string, body: string): Promise<void> {
    let res;
    try {
      res = await fetch(`${this.#url}/api/webhooks/${hook}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body, redirect: "error", signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error("Couldn't reach Discord"); // fetch's own message could quote the address
    }
    await readBody(res, 100_000).catch(() => {});
    if (!res.ok) throw new Trouble(res.status, Math.min(3600, Number(res.headers.get("retry-after")) || 0) * 1000);
  }

  test(value: unknown): Promise<void> {
    const hook = value ? webhook(value) : this.#store.discord().hook;
    if (!hook) throw new Error("Paste a webhook address first");
    return this.#send(hook, JSON.stringify({ username: "Fablarr", allowed_mentions: { parse: [] }, content: "Test from Fablarr. Book requests will be posted here." }));
  }

  save(value: unknown, events: Record<Event, boolean>): void {
    const old = this.#store.discord().hook;
    const hook = value ? webhook(value) : old;
    if (!hook) throw new Error("Paste a webhook address first");
    this.#store.together(() => {
      this.#findReady(); // under the old settings, so earlier books aren't news to the new ones
      if (hook !== old) this.#store.forgetPosts(); // they were meant for the other channel
      this.#store.saveDiscord({ hook, events });
    });
    if (hook === old && this.#limited) return;
    this.#after = this.#failures = 0;
    this.problem = null;
  }

  /** Posts still waiting go too. */
  remove(): void {
    this.#store.saveDiscord(null);
    this.problem = null;
  }

  /** Lines up a post. It's sent in the background, so a slow Discord never holds up a request. */
  tell(event: Event, ask: StoredAsk, names = [ask.name]): void {
    const { hook, events } = this.#store.discord();
    if (hook && events[event]) this.#store.addPost(JSON.stringify(post(event, ask, names)));
  }

  /** Looked for here rather than on import, as a book can also turn up in a folder scan. */
  #findReady(): void {
    for (const asks of this.#store.newlyReady()) this.tell("ready", asks[0]!, asks.map((a) => a.name));
  }

  /** Sends what's waiting, oldest first. After a problem it tries again for a day, less and less often. */
  async work(now = Date.now()): Promise<void> {
    this.#store.together(() => this.#findReady());
    this.#store.forgetPosts(now - DAY);
    if (now < this.#after) return;
    for (let next; (next = this.#store.nextPost());) {
      const { hook } = this.#store.discord();
      if (!hook) return;
      try {
        await this.#send(hook, next.body);
        this.problem = null;
        this.#failures = 0;
        this.#limited = false;
      } catch (e) {
        if (hook !== this.#store.discord().hook) return; // it was changed meanwhile
        this.problem = publicMessage(e);
        this.#limited = e instanceof Trouble && e.status === 429;
        if (!(e instanceof Trouble && e.status === 400)) {
          this.#after = Date.now() + Math.max(e instanceof Trouble ? e.wait : 0, Math.min(3600, 5 * 2 ** this.#failures++) * 1000);
          return;
        }
        // Discord will never take this one, so it mustn't hold up the rest.
      }
      this.#store.removePost(next.id);
    }
  }
}
