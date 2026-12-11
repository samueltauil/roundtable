import IRC, { type MessageEvent } from "irc-framework";
import type { Config } from "../config.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// mIRC formatting codes understood by virtually every IRC client.
export const fmt = {
  bold: (s: string) => `\x02${s}\x02`,
  color: (code: number, s: string) => `\x03${String(code).padStart(2, "0")}${s}\x03`,
  green: (s: string) => `\x0303${s}\x03`,
  red: (s: string) => `\x0304${s}\x03`,
  orange: (s: string) => `\x0307${s}\x03`,
  blue: (s: string) => `\x0312${s}\x03`,
  grey: (s: string) => `\x0314${s}\x03`,
  purple: (s: string) => `\x0306${s}\x03`,
};

/** Marks a line that continues the previous one, so clients can join them back up. */
export const CONTINUED = "…";
const MAX_LINE_BYTES = 380;

/**
 * Splits a long message at word boundaries so no line exceeds the IRC limit. Every line
 * except the last ends with " …", and every line except the first starts with "… ".
 */
export function splitLine(text: string, maxBytes = MAX_LINE_BYTES): string[] {
  const bytes = (s: string) => Buffer.byteLength(s, "utf8");
  if (bytes(text) <= maxBytes) return [text];
  const budget = maxBytes - bytes(` ${CONTINUED}`) - bytes(`${CONTINUED} `);
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (bytes(next) <= budget) { line = next; continue; }
    if (line) lines.push(line);
    line = word;
    // A single word longer than a whole line (a long URL, say): cut it by characters.
    while (bytes(line) > budget) {
      let cut = line.length;
      while (bytes(line.slice(0, cut)) > budget) cut--;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line) lines.push(line);
  return lines.map((l, i) => `${i ? `${CONTINUED} ` : ""}${l}${i < lines.length - 1 ? ` ${CONTINUED}` : ""}`);
}

/** One IRC connection per agent, using a real IRC client library (irc-framework). */
export class IrcBot {
  readonly client: InstanceType<typeof IRC.Client>;
  readonly channel: string;
  private queue: Promise<void> = Promise.resolve();
  private readonly typing: boolean;

  constructor(
    readonly baseNick: string,
    private readonly cfg: Config,
    private readonly realname: string,
  ) {
    this.client = new IRC.Client();
    this.channel = cfg.irc.channel;
    this.typing = cfg.debate.typingDelay;
  }

  get nick(): string {
    return this.client.user?.nick ?? this.baseNick;
  }

  connect(): Promise<void> {
    const { irc } = this.cfg;
    const nick = `${this.baseNick}${irc.nickSuffix}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${nick}: timed out connecting to ${irc.host}:${irc.port}`)), 20000);
      this.client.on("nick in use", () => this.client.changeNick(`${nick}_`));
      this.client.once("registered", () => {
        this.client.join(this.channel);
      });
      this.client.on("join", (e: { nick: string; channel: string }) => {
        if (e.nick === this.client.user.nick && e.channel.toLowerCase() === this.channel.toLowerCase()) {
          clearTimeout(timer);
          resolve();
        }
      });
      this.client.on("socket close", () => clearTimeout(timer));
      this.client.connect({
        host: irc.host,
        port: irc.port,
        tls: irc.tls,
        password: irc.password,
        nick,
        username: this.baseNick.toLowerCase().slice(0, 10),
        gecos: this.realname,
        auto_reconnect: true,
        message_max_length: 400,
      });
    });
  }

  onMessage(handler: (e: MessageEvent) => void): void {
    this.client.on("message", (e: MessageEvent) => {
      if (e.target.toLowerCase() === this.channel.toLowerCase()) handler(e);
    });
  }

  /** Posts in order, with a short human-like typing delay so the audience can follow. */
  say(text: string, kind: "say" | "action" | "notice" = "say"): Promise<void> {
    const clean = text.replace(/\s*\r?\n\s*/g, " ").trim();
    if (!clean) return this.queue;
    this.queue = this.queue.then(async () => {
      if (this.typing) await sleep(Math.min(2500, 300 + clean.length * 12));
      for (const line of splitLine(clean)) {
        if (kind === "action") this.client.action(this.channel, line);
        else if (kind === "notice") this.client.notice(this.channel, line);
        else this.client.say(this.channel, line);
      }
    });
    return this.queue;
  }

  drain(): Promise<void> {
    return this.queue;
  }

  topic(text: string): void {
    this.client.setTopic(this.channel, text);
  }

  quit(msg = "bye"): void {
    this.client.quit(msg);
  }
}
