// Deterministic consensus ledger. The LLM agents only *propose* stances through tools;
// this module alone decides what is accepted, rejected or deferred.

export type Stance = "support" | "object";
export type Status = "contested" | "accepted" | "rejected" | "withdrawn" | "superseded" | "deferred";
export type VoteChoice = "in" | "out" | "defer";

export interface Argument {
  by: string;
  kind: "propose" | "support" | "object" | "concede" | "vote" | "hold";
  text: string;
  round: number;
  /** Set on vote arguments. */
  choice?: VoteChoice;
  /** Set when the argument came from a reflection: the new point the author weighed, and who made it. */
  learned?: { text: string; from?: string };
}

/** What a reflection weighed before a stance was kept or changed. */
export type Learned = { text: string; from?: string };

export interface Position {
  stance: Stance;
  blocking: boolean;
}

export interface Item {
  id: string;
  title: string;
  proposer: string;
  replaces?: string;
  status: Status;
  positions: Map<string, Position>;
  votes: Map<string, { choice: VoteChoice; reason: string }>;
  args: Argument[];
}

export type LedgerResult<T = Item> = { ok: true; item: T; note?: string } | { ok: false; error: string };

export interface LedgerOptions {
  members: string[];
  vetoHolders?: string[];
  maxItems?: number;
  duplicateThreshold?: number;
}

const OPEN: Status[] = ["contested", "accepted", "rejected"];
const STOPWORDS = new Set(
  "the a an and or but to of in on for with is are be it this that we our you your they them as at by from not no yes can will would should could just only more less than so if then also too very i me my its it's let's lets".split(
    " ",
  ),
);

export function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w))
      .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)),
  );
}

export function similarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

export class Ledger {
  readonly members: string[];
  readonly vetoHolders: Set<string>;
  readonly items = new Map<string, Item>();
  round = 0;
  mindsChanged = 0;
  /** Increments on every accepted action; used to detect a stalled debate. */
  revision = 0;
  closed = false;
  private readonly maxItems: number;
  private readonly dupThreshold: number;
  private nextId = 1;

  constructor(opts: LedgerOptions) {
    this.members = opts.members;
    this.vetoHolders = new Set(opts.vetoHolders ?? []);
    this.maxItems = opts.maxItems ?? 8;
    this.dupThreshold = opts.duplicateThreshold ?? 0.6;
  }

  get majority(): number {
    return Math.floor(this.members.length / 2) + 1;
  }

  private member(by: string): string | undefined {
    if (!this.members.includes(by)) return `${by} is not a debating member`;
    if (this.closed) return "the debate is closed";
    return undefined;
  }

  private openItem(id: string): Item | string {
    const item = this.items.get(id.trim().toUpperCase());
    if (!item) return `unknown item ${id}; valid ids: ${[...this.items.keys()].join(", ") || "none yet"}`;
    if (!OPEN.includes(item.status)) return `${item.id} is ${item.status}; it can no longer be debated`;
    return item;
  }

  private duplicateArgument(item: Item, text: string): Argument | undefined {
    return item.args.find((a) => a.kind !== "vote" && similarity(a.text, text) >= this.dupThreshold);
  }

  private record(item: Item, arg: Omit<Argument, "round">): void {
    item.args.push({ ...arg, round: this.round });
    this.revision++;
    this.evaluate(item);
  }

  propose(by: string, title: string, reason: string, replaces?: string): LedgerResult {
    const err = this.member(by);
    if (err) return { ok: false, error: err };
    title = title.trim();
    if (!title) return { ok: false, error: "title is required" };
    if (!reason.trim()) return { ok: false, error: "a reason is required" };
    const openCount = [...this.items.values()].filter((i) => OPEN.includes(i.status)).length;
    if (openCount >= this.maxItems)
      return { ok: false, error: `the ledger is full (${this.maxItems} open items); support or object to existing items instead` };
    for (const existing of this.items.values()) {
      if (OPEN.includes(existing.status) && similarity(existing.title, title) >= 0.7)
        return { ok: false, error: `already on the ledger as ${existing.id} "${existing.title}" (by ${existing.proposer}); support or object to it instead` };
    }
    let replacedId: string | undefined;
    if (replaces) {
      const target = this.openItem(replaces);
      if (typeof target === "string") return { ok: false, error: target };
      replacedId = target.id;
    }
    const item: Item = {
      id: `I${this.nextId++}`,
      title,
      proposer: by,
      replaces: replacedId,
      status: "contested",
      positions: new Map([[by, { stance: "support", blocking: false }]]),
      votes: new Map(),
      args: [],
    };
    this.items.set(item.id, item);
    this.record(item, { by, kind: "propose", text: reason });
    return { ok: true, item };
  }

  support(by: string, id: string, reason: string, learned?: Learned): LedgerResult {
    return this.take(by, id, "support", reason, false, learned);
  }

  object(by: string, id: string, reason: string, blocking = false, learned?: Learned): LedgerResult {
    if (blocking && !this.vetoHolders.has(by))
      return { ok: false, error: `${by} does not hold a veto; object without blocking` };
    return this.take(by, id, "object", reason, blocking, learned);
  }

  /** A reflection that keeps the current stance: records what was weighed and why it didn't change anything. */
  hold(by: string, id: string, reason: string, learned: Learned): LedgerResult {
    const err = this.member(by);
    if (err) return { ok: false, error: err };
    const item = this.openItem(id);
    if (typeof item === "string") return { ok: false, error: item };
    if (!item.positions.has(by)) return { ok: false, error: `${by} has no position on ${item.id} to hold` };
    if (!reason.trim()) return { ok: false, error: "a reason is required" };
    item.args.push({ by, kind: "hold", text: reason, round: this.round, learned });
    return { ok: true, item };
  }

  private take(by: string, id: string, stance: Stance, reason: string, blocking: boolean, learned?: Learned): LedgerResult {
    const err = this.member(by);
    if (err) return { ok: false, error: err };
    const item = this.openItem(id);
    if (typeof item === "string") return { ok: false, error: item };
    if (!reason.trim()) return { ok: false, error: "a reason is required" };
    const dup = this.duplicateArgument(item, reason);
    if (dup) return { ok: false, error: `that argument was already made on ${item.id} by ${dup.by}; bring a new one or pass` };
    const prev = item.positions.get(by);
    let note: string | undefined;
    if (prev && prev.stance !== stance) {
      this.mindsChanged++;
      note = "changed position";
    }
    item.positions.set(by, { stance, blocking });
    this.record(item, { by, kind: stance, text: reason, learned });
    return { ok: true, item, note };
  }

  /** Withdraw your objection (or, as proposer, your item) because someone convinced you. */
  concede(by: string, id: string, reason: string, learned?: Learned): LedgerResult {
    const err = this.member(by);
    if (err) return { ok: false, error: err };
    const item = this.openItem(id);
    if (typeof item === "string") return { ok: false, error: item };
    const pos = item.positions.get(by);
    if (by === item.proposer) {
      item.positions.delete(by);
      this.mindsChanged++;
      item.status = "withdrawn";
      item.args.push({ by, kind: "concede", text: reason, round: this.round, learned });
      this.revision++;
      return { ok: true, item, note: "withdrew own proposal" };
    }
    if (!pos || pos.stance !== "object") return { ok: false, error: `${by} has no objection on ${item.id} to concede; use support instead` };
    item.positions.delete(by);
    this.mindsChanged++;
    this.record(item, { by, kind: "concede", text: reason, learned });
    return { ok: true, item, note: "withdrew objection" };
  }

  vote(by: string, id: string, choice: VoteChoice, reason: string): LedgerResult {
    if (!this.members.includes(by)) return { ok: false, error: `${by} is not a debating member` };
    if (this.closed) return { ok: false, error: "voting is closed" };
    const item = this.items.get(id.trim().toUpperCase());
    if (!item) return { ok: false, error: `unknown item ${id}` };
    if (item.status !== "contested") return { ok: false, error: `${item.id} is not up for a vote (${item.status})` };
    item.votes.set(by, { choice, reason });
    item.args.push({ by, kind: "vote", text: reason, round: this.round, choice });
    this.revision++;
    return { ok: true, item };
  }

  counts(item: Item): { support: number; object: number; blocking: string[] } {
    let support = 0;
    let object = 0;
    const blocking: string[] = [];
    for (const [who, p] of item.positions) {
      if (p.stance === "support") support++;
      else {
        object++;
        if (p.blocking) blocking.push(who);
      }
    }
    return { support, object, blocking };
  }

  private evaluate(item: Item): void {
    if (!OPEN.includes(item.status)) return;
    const { support, object } = this.counts(item);
    if (support >= this.majority && object === 0) item.status = "accepted";
    else if (object >= this.majority && support <= 1) item.status = "rejected";
    else item.status = "contested";
  }

  contested(): Item[] {
    return [...this.items.values()].filter((i) => i.status === "contested");
  }

  /** Resolve votes, vetoes and replacements. Call once after the vote phase. */
  close(): void {
    for (const item of this.items.values()) {
      if (item.status !== "contested") continue;
      const tally = { in: 0, out: 0, defer: 0 };
      for (const v of item.votes.values()) tally[v.choice]++;
      let status: Status = tally.in >= this.majority ? "accepted" : tally.out >= this.majority ? "rejected" : "deferred";
      if (status === "accepted") {
        const vetoed = this.counts(item).blocking.some((who) => item.votes.get(who)?.choice !== "in");
        if (vetoed) status = "deferred";
      }
      item.status = status;
    }
    for (const item of this.items.values()) {
      if (item.status === "accepted" && item.replaces) {
        const replaced = this.items.get(item.replaces);
        if (replaced && replaced.status !== "withdrawn") replaced.status = "superseded";
      }
    }
    this.closed = true;
  }

  byStatus(status: Status): Item[] {
    return [...this.items.values()].filter((i) => i.status === status);
  }

  /** Compact, model-friendly view of the ledger. */
  /**
   * New counter-arguments `by` has not answered yet: on each contested item where `by` holds a stance,
   * the opposing arguments teammates made after `by` last spoke on it. This is what a reflection reviews.
   */
  challenges(by: string): { item: Item; stance: Stance; against: Argument[] }[] {
    const out: { item: Item; stance: Stance; against: Argument[] }[] = [];
    for (const item of this.contested()) {
      const pos = item.positions.get(by);
      if (!pos) continue;
      const lastMine = item.args.map((a) => a.by).lastIndexOf(by);
      const opposing = pos.stance === "support" ? ["object"] : ["support", "propose"];
      const against = item.args.slice(lastMine + 1).filter((a) => a.by !== by && opposing.includes(a.kind));
      if (against.length) out.push({ item, stance: pos.stance, against });
    }
    return out;
  }

  snapshot(): string {
    if (this.items.size === 0) return "(ledger is empty)";
    return [...this.items.values()]
      .map((i) => {
        const sup = [...i.positions].filter(([, p]) => p.stance === "support").map(([w]) => w);
        const obj = [...i.positions].filter(([, p]) => p.stance === "object").map(([w, p]) => (p.blocking ? `${w}(BLOCKING)` : w));
        const rep = i.replaces ? ` replaces ${i.replaces};` : "";
        return `${i.id} [${i.status}] "${i.title}" by ${i.proposer};${rep} for: ${sup.join(", ") || "-"}; against: ${obj.join(", ") || "-"}`;
      })
      .join("\n");
  }
}
