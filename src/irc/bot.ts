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

type SayKind = "say" | "action" | "notice";
/** Channel status modes that carry operator rights (Ergo gives a registered channel's founder +q). */
const OP_MODES = ["o", "q", "a"];

/** A bot as seen from one channel (one table). Roundtable, agents and the mediator talk through this. */
export interface ChannelBot {
  readonly baseNick: string;
  readonly nick: string;
  readonly channel: string;
  /** Posts in order, with a short human-like typing delay so the audience can follow. */
  say(text: string, kind?: SayKind): Promise<void>;
  drain(): Promise<void>;
  topic(text: string): void;
  /** Messages in this channel only. Returns an unsubscribe function. */
  onMessage(handler: (e: MessageEvent) => void): () => void;
  /** Silences this view for good: queued and future lines and topics are dropped (the table closed). */
  mute(): void;
}

/**
 * One IRC connection per nick, using a real IRC client library (irc-framework). A connection can sit in
 * many channels (one per table); each channel gets its own view with its own ordered say queue.
 */
export class IrcBot {
  readonly client: InstanceType<typeof IRC.Client>;
  readonly typing: boolean;
  /** Channels this bot should be in (lowercased); rejoined after a reconnect. */
  private readonly wanted = new Map<string, string>();
  private readonly joined = new Set<string>();
  private readonly waiters = new Map<string, (() => void)[]>();
  private readonly views = new Map<string, ChannelView>();
  /** Channels where this bot is a channel operator (or founder/admin). */
  private readonly ops = new Set<string>();
  private readonly listed = new Map<string, (() => void)[]>();
  /** Channels this bot moderates: regaining ops there re-applies +nt and tells the ops listeners. */
  private readonly moderated = new Set<string>();
  private readonly opsListeners: ((channel: string) => void)[] = [];

  constructor(
    readonly baseNick: string,
    private readonly cfg: Config,
    private readonly realname: string,
  ) {
    this.client = new IRC.Client();
    this.typing = cfg.debate.typingDelay;
    this.client.on("join", (e: { nick: string; channel: string }) => {
      if (e.nick !== this.client.user?.nick) return;
      const key = e.channel.toLowerCase();
      this.joined.add(key);
      for (const done of this.waiters.get(key) ?? []) done();
      this.waiters.delete(key);
    });
    const left = (e: { nick?: string; kicked?: string; channel: string }) => {
      if ((e.kicked ?? e.nick) === this.client.user?.nick) this.joined.delete(e.channel.toLowerCase());
    };
    this.client.on("part", left);
    this.client.on("kick", left);
    this.client.on("socket close", () => {
      this.joined.clear();
      this.ops.clear();
    });
    this.client.on("userlist", (e: { channel: string; users: { nick: string; modes: string[] }[] }) => {
      const key = e.channel.toLowerCase();
      const me = e.users.find((u) => u.nick === this.client.user?.nick);
      if (me?.modes.some((m) => OP_MODES.includes(m))) this.ops.add(key);
      else this.ops.delete(key);
      for (const done of this.listed.get(key) ?? []) done();
      this.listed.delete(key);
    });
    this.client.on("mode", (e: { target: string; modes: { mode: string; param?: string }[] }) => {
      if (!e.target.startsWith("#")) return;
      for (const m of e.modes) {
        if (m.param !== this.client.user?.nick || !OP_MODES.includes(m.mode.slice(1))) continue;
        const key = e.target.toLowerCase();
        if (m.mode.startsWith("-")) {
          this.ops.delete(key);
          continue;
        }
        const regained = !this.ops.has(key);
        this.ops.add(key);
        if (regained && this.moderated.has(key) && this.wanted.has(key)) {
          this.client.raw("MODE", e.target, "+nt");
          for (const fn of this.opsListeners) fn(this.wanted.get(key)!);
        }
      }
    });
    this.client.on("loggedin", () => (this.loggedIn = true));
    this.client.on("registered", () => {
      // IRCv3 bot mode (+B): clients can show these nicks as bots.
      this.client.raw("MODE", this.client.user.nick, "+B");
      // After an automatic reconnect, sit back down at every table.
      for (const ch of this.wanted.values()) this.client.join(ch);
    });
  }

  get nick(): string {
    return this.client.user?.nick ?? this.baseNick;
  }

  /** Channels this bot sits in (as requested, original case). */
  get channels(): string[] {
    return [...this.wanted.values()];
  }

  isIn(channel: string): boolean {
    return this.wanted.has(channel.toLowerCase());
  }

  /** Logged in to a services account (SASL at connect, or NickServ later). */
  loggedIn = false;

  /** Connects and registers. With an account, logs in with SASL so a reserved nick is ours from the start. */
  connect(account?: { account: string; password: string }): Promise<void> {
    const { irc } = this.cfg;
    const nick = `${this.baseNick}${irc.nickSuffix}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${nick}: timed out connecting to ${irc.host}:${irc.port}`)), 20000);
      this.client.on("nick in use", () => this.client.changeNick(`${nick}_`));
      this.client.once("registered", () => {
        clearTimeout(timer);
        resolve();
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
        ...(account && { account }),
      });
    });
  }

  /** Joins a channel; resolves once the server confirms. Joining a channel twice is harmless. */
  join(channel: string): Promise<void> {
    const key = channel.toLowerCase();
    this.wanted.set(key, channel);
    if (this.joined.has(key)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiters.set(key, (this.waiters.get(key) ?? []).filter((w) => w !== done));
        reject(new Error(`${this.nick}: timed out joining ${channel}`));
      }, 20000);
      this.waiters.set(key, [...(this.waiters.get(key) ?? []), done]);
      this.client.join(channel);
    });
  }

  /** True when this bot holds channel operator (or founder/admin) status in the channel. */
  hasOps(channel: string): boolean {
    return this.ops.has(channel.toLowerCase());
  }

  /** Waits for the channel's user list (sent right after joining), which tells us our own status. */
  private userlist(channel: string, ms = 3000): Promise<void> {
    const key = channel.toLowerCase();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.listed.set(key, [...(this.listed.get(key) ?? []), done]);
    });
  }

  /**
   * Logs in to this nick's services account, registering it on first use (a local Ergo server). With an
   * account, MediatorBot can register table channels with ChanServ and get ops back even when a person
   * was in the channel first. Resolves false when the server doesn't confirm a login.
   */
  login(password: string, ms = 4000): Promise<boolean> {
    if (this.loggedIn) return Promise.resolve(true);
    // Renamed because the nick is reserved by an account we could not log in to: don't make another account.
    if (this.nick !== `${this.baseNick}${this.cfg.irc.nickSuffix}`) return Promise.resolve(false);
    return new Promise((resolve) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        if (ok) this.loggedIn = true;
        this.client.off("loggedin", onLoggedIn);
        this.client.off("notice", onNotice);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), ms);
      const onLoggedIn = () => finish(true);
      // Ergo confirms with a NickServ notice rather than the 900 numeric.
      const onNotice = (e: { nick?: string; message: string }) => {
        if (e.nick?.toLowerCase() !== "nickserv") return;
        if (/now logged in|already logged in/i.test(e.message)) finish(true);
        else if (/invalid|incorrect|failed/i.test(e.message)) finish(false);
      };
      this.client.on("loggedin", onLoggedIn);
      this.client.on("notice", onNotice);
      this.client.say("NickServ", `REGISTER ${password}`);
      this.client.say("NickServ", `IDENTIFY ${this.nick} ${password}`);
    });
  }

  /**
   * Joins as the table's moderator: becomes channel operator (as the channel's creator, or through
   * ChanServ when logged in), sets +nt (only ops change the topic, no outside messages) and registers
   * the channel. Returns false, without throwing, when ops can't be had; the table still works.
   */
  async moderate(channel: string, chanserv = false): Promise<boolean> {
    this.moderated.add(channel.toLowerCase());
    const listed = this.userlist(channel);
    await this.join(channel);
    await listed;
    if (!this.hasOps(channel) && chanserv) {
      this.client.say("ChanServ", `OP ${channel}`);
      const until = Date.now() + 3000;
      while (!this.hasOps(channel) && Date.now() < until) await sleep(100);
    }
    if (!this.hasOps(channel)) return false;
    this.client.raw("MODE", channel, "+nt");
    if (chanserv) this.client.say("ChanServ", `REGISTER ${channel}`);
    return true;
  }

  /** Gives (or takes) voice, a few nicks per MODE line. Needs ops; without them this does nothing. */
  voice(channel: string, nicks: string[], on = true): void {
    this.memberMode(channel, "v", nicks, on);
  }

  /** Gives (or takes) halfop (%), which marks the seats that hold a veto. Needs ops. */
  halfop(channel: string, nicks: string[], on = true): void {
    this.memberMode(channel, "h", nicks, on);
  }

  private memberMode(channel: string, letter: "v" | "h", nicks: string[], on: boolean): void {
    if (!this.hasOps(channel)) return;
    for (let i = 0; i < nicks.length; i += 4) {
      const batch = nicks.slice(i, i + 4);
      this.client.raw("MODE", channel, `${on ? "+" : "-"}${letter.repeat(batch.length)}`, ...batch);
    }
  }

  /** Leaves a channel. Anything still queued for it is dropped. */
  part(channel: string, msg = "bye"): void {
    const key = channel.toLowerCase();
    this.wanted.delete(key);
    this.views.delete(key);
    this.ops.delete(key);
    this.moderated.delete(key);
    if (this.joined.delete(key)) this.client.part(channel, msg);
  }

  /** This bot in one channel. */
  in(channel: string): ChannelBot {
    const key = channel.toLowerCase();
    let v = this.views.get(key);
    if (!v) {
      v = new ChannelView(this, channel);
      this.views.set(key, v);
    }
    return v;
  }

  /** Every channel message this connection hears (not private messages). */
  onMessage(handler: (e: MessageEvent) => void): () => void {
    const fn = (e: MessageEvent) => {
      if (e.target.startsWith("#")) handler(e);
    };
    this.client.on("message", fn);
    return () => void this.client.off("message", fn);
  }

  /** Someone (else) joined a channel this bot is in. Returns an unsubscribe function. */
  onJoin(handler: (channel: string, nick: string) => void): () => void {
    const fn = (e: { nick: string; channel: string }) => {
      if (e.nick !== this.client.user?.nick && this.wanted.has(e.channel.toLowerCase())) handler(e.channel, e.nick);
    };
    this.client.on("join", fn);
    return () => void this.client.off("join", fn);
  }

  /** This bot regained operator status in a channel it moderates (for example +o from ChanServ). */
  onOps(handler: (channel: string) => void): void {
    this.opsListeners.push(handler);
  }

  quit(msg = "bye"): void {
    this.wanted.clear();
    this.views.clear();
    this.client.quit(msg);
  }
}

class ChannelView implements ChannelBot {
  private queue: Promise<void> = Promise.resolve();
  private muted = false;

  constructor(
    private readonly bot: IrcBot,
    readonly channel: string,
  ) {}

  get nick(): string {
    return this.bot.nick;
  }

  get baseNick(): string {
    return this.bot.baseNick;
  }

  say(text: string, kind: SayKind = "say"): Promise<void> {
    const clean = text.replace(/\s*\r?\n\s*/g, " ").trim();
    if (!clean || this.muted) return this.queue;
    this.queue = this.queue.then(async () => {
      if (this.bot.typing) await sleep(Math.min(2500, 300 + clean.length * 12));
      // The table may have closed while this line waited its turn.
      if (this.muted || !this.bot.isIn(this.channel)) return;
      const c = this.bot.client;
      for (const line of splitLine(clean)) {
        if (kind === "action") c.action(this.channel, line);
        else if (kind === "notice") c.notice(this.channel, line);
        else c.say(this.channel, line);
      }
    });
    return this.queue;
  }

  drain(): Promise<void> {
    return this.queue;
  }

  topic(text: string): void {
    if (!this.muted && this.bot.isIn(this.channel)) this.bot.client.setTopic(this.channel, text);
  }

  mute(): void {
    this.muted = true;
  }

  onMessage(handler: (e: MessageEvent) => void): () => void {
    return this.bot.onMessage((e) => {
      if (e.target.toLowerCase() === this.channel.toLowerCase()) handler(e);
    });
  }
}