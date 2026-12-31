import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.ts";
import type { Store } from "./store.ts";

function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 32, { N: 32768, maxmem: 64 << 20 },
    (err, key) => err ? reject(err) : resolve(key)));
}

/** A fresh code on every start until setup finishes. Never save the code or a fast password hash. */
export class Password {
  #store: Store;
  #cfg: Config;
  #saved: string;
  #changing = false;
  #secret = randomBytes(32);
  #verified?: Buffer;
  revision = 0;
  code = "";

  constructor(cfg: Config, store: Store) {
    this.#cfg = cfg;
    this.#store = store;
    this.#saved = store.passwordHash();
    if (!cfg.password && !this.#saved) this.code = randomBytes(16).toString("hex");
  }

  #tag(value: string) {
    return createHmac("sha256", this.#secret).update(value).digest();
  }

  async matches(value: string) {
    const tag = this.#tag(value);
    if (this.#cfg.password) return timingSafeEqual(tag, this.#tag(this.#cfg.password));
    if (this.#verified) return timingSafeEqual(tag, this.#verified);
    const saved = this.#saved;
    if (!saved) return false;
    const [salt, hash] = saved.split(":");
    const key = await derive(value, salt!);
    if (saved !== this.#saved || !timingSafeEqual(key, Buffer.from(hash!, "hex"))) return false;
    this.#verified = tag;
    return true;
  }

  async save(current: unknown, password: unknown, first: boolean) {
    if (this.#cfg.password) throw new Error("The password is set in compose.yml");
    if (first !== Boolean(this.code) || this.#changing) throw new Error("Reload the page and sign in");
    if (typeof password !== "string" || password.length < 12 || password.length > 256 || /[\x00-\x1f\x7f]/.test(password))
      throw new Error("Choose a password of 12 to 256 characters without line breaks");
    this.#changing = true;
    try {
      const given = typeof current === "string" ? current : "";
      if (first ? !timingSafeEqual(this.#tag(given), this.#tag(this.code)) : !await this.matches(given)) {
        await new Promise(r => setTimeout(r, 1000));
        throw new Error(first ? "Check the latest setup code in the log" : "Check your current password");
      }
      const salt = randomBytes(16).toString("hex");
      const saved = salt + ":" + (await derive(password, salt)).toString("hex");
      this.#store.savePasswordHash(saved, first);
      this.revision++;
      this.#saved = saved;
      this.#verified = this.#tag(password);
      this.code = "";
    } finally {
      this.#changing = false;
    }
  }
}
