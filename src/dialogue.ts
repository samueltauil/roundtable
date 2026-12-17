/** Who said something to whom, so the addressee can answer it. */
export interface Ask {
  from: string;
  text: string;
  /** A person in the channel, not a seat. People get an answer even when the seat already replied this round. */
  human?: boolean;
}

export interface FloorTurn {
  nick: string;
  /** Set when the seat was addressed: answer this first. */
  ask?: Ask;
  /** True for a short extra turn to answer, after the seat already had its regular turn this round. */
  extra: boolean;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matches `raw` ("@qabot", "QABot:", "qabot,") to one of `known` (case-insensitive). */
export function resolveNick(raw: unknown, known: readonly string[]): string | undefined {
  const n = String(raw ?? "").trim().replace(/^@/, "").replace(/[:,]$/, "").toLowerCase();
  return n ? known.find((k) => k.toLowerCase() === n) : undefined;
}

/** Accept a direct IRC address in say, but not a passing reference to a teammate. */
export function addressedSay(text: string, seats: readonly string[], from: string, replyTo?: string): { text: string; to?: string } {
  const prefix = text.match(/^(@[^\s@:,]+[:,]?|[^\s@:,]+[:,])\s+(.+)$/);
  const named = prefix && resolveNick(prefix[1], seats);
  const to = replyTo ?? named;
  if (!to || to === from) return { text };
  return { text: prefix && named === to ? prefix[2] : text, to };
}

/** Seats named in a person's line ("QABot: why?", "what does @APIBot think"), in order of appearance. */
export function mentioned(text: string, nicks: readonly string[]): string[] {
  return nicks
    .map((n) => ({ n, at: text.search(new RegExp(`(^|[^\\w])@?${escape(n)}(?![\\w])`, "i")) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((x) => x.n);
}

/** True when a line is addressed to the whole squad ("all: ...", "squad, ...", "@everyone ..."). */
export function toSquad(text: string): boolean {
  return /^\s*@?(all|everyone|everybody|squad|team|folks|bots|y'?all)\b\s*[:,]/i.test(text) || /(^|[^\w.@])@(all|everyone|squad|team)\b(?![.@\w])/i.test(text);
}

function priority(ask: Ask): number {
  return ask.human ? 2 : ask.text.includes("?") ? 1 : 0;
}

/**
 * The speaking order for one debate round. Everyone gets one regular turn. A seat that is addressed moves
 * to the front; if it already spoke, it gets one short extra turn to answer (`maxExtra` per round), so
 * exchanges go back and forth without anyone talking forever. A person's question can buy one more extra
 * turn per seat per round and goes ahead of the seats' replies; past that it waits for the next pause.
 */
export class Floor {
  private readonly upcoming: string[];
  private readonly urgent: (FloorTurn & { ask: Ask })[] = [];
  private readonly spoken = new Set<string>();
  private readonly extras = new Map<string, number>();

  constructor(order: readonly string[], private readonly maxExtra = 1) {
    this.upcoming = [...order];
  }

  /** One slot per seat: a question can replace a remark, and a person takes precedence over both. */
  address(to: string, ask: Ask): boolean {
    if (to === ask.from) return false;
    const queued = this.urgent.findIndex((t) => t.nick === to);
    const extra = this.spoken.has(to);
    if (queued >= 0) {
      if (priority(this.urgent[queued].ask) >= priority(ask)) return false;
      this.urgent.splice(queued, 1);
    } else if (extra) {
      if ((this.extras.get(to) ?? 0) >= this.maxExtra + (ask.human ? 1 : 0)) return false;
    } else {
      const i = this.upcoming.indexOf(to);
      if (i < 0) return false;
      this.upcoming.splice(i, 1);
    }
    const after = this.urgent.findIndex((t) => priority(t.ask) < priority(ask));
    this.urgent.splice(after < 0 ? this.urgent.length : after, 0, { nick: to, ask, extra });
    return true;
  }

  next(): FloorTurn | undefined {
    const t = this.urgent.shift() ?? (this.upcoming.length ? { nick: this.upcoming.shift()!, extra: false } : undefined);
    if (!t) return undefined;
    if (t.extra) this.extras.set(t.nick, (this.extras.get(t.nick) ?? 0) + 1);
    this.spoken.add(t.nick);
    return t;
  }
}
