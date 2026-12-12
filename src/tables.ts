// Several debates at once: each table is an IRC channel with its own task, squad, ledger and board.
// One IRC connection per nick is shared by every table that seats it (reference-counted), and each
// table builds its own Copilot sessions, so the same squad at two tables never hears the other debate.
import type { MemberConfig } from "./config.ts";
import type { ChannelBot } from "./irc/bot.ts";

export const MAIN_TABLE = "roundtable";
export const TABLE_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const DEFAULT_MAX_TABLES = 3;

/** The channel for a table: the main table keeps the configured channel, others are #rt-<name>. */
export function tableChannel(name: string, mainChannel: string): string {
  return name === MAIN_TABLE ? mainChannel : `#rt-${name}`;
}

export function maxTables(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.ROUNDTABLE_MAX_TABLES);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_MAX_TABLES;
}

/** What the pool needs from one IRC connection (IrcBot in production, a fake in tests). */
export interface Connection {
  readonly nick: string;
  join(channel: string): Promise<void>;
  part(channel: string, msg?: string): void;
  quit(msg?: string): void;
  in(channel: string): ChannelBot;
}

/** Channel moderation done by MediatorBot: voice seated bots, devoice the ones that leave the seats, and mark
 *  veto seats with halfop (%), so any IRC client shows who can block. */
export interface Moderator {
  voice(channel: string, nicks: string[]): void;
  devoice(channel: string, nicks: string[]): void;
  veto?(channel: string, nicks: string[], on: boolean): void;
}

interface Pooled {
  conn: Promise<Connection>;
  ready?: Connection;
  tables: Set<string>;
}

/**
 * One connection per nick, shared by the tables that seat it. A bot joins a table's channel when it's
 * seated there, parts when it leaves the seats, and quits when no table needs it any more.
 */
export class BotPool {
  private readonly pool = new Map<string, Pooled>();
  /** table -> channel and seated nicks (base nicks, as in the squad config). */
  private readonly seats = new Map<string, { channel: string; nicks: Set<string>; vetoes: Set<string>; settled?: boolean }>();

  constructor(
    private readonly connect: (m: MemberConfig) => Promise<Connection>,
    private readonly moderator?: Moderator,
  ) {}

  /** Seats a team at a table: connects newcomers, joins them to the channel and releases those who left. */
  async seat(table: string, channel: string, team: MemberConfig[]): Promise<Map<string, ChannelBot>> {
    const wanted = new Set(team.map((m) => m.nick));
    const vetoes = new Set(team.filter((m) => m.veto).map((m) => m.nick));
    const prev = this.seats.get(table);
    const before = prev?.nicks ?? new Set<string>();
    this.seats.set(table, { channel, nicks: wanted, vetoes });
    const leaving = [...before].filter((n) => !wanted.has(n));
    const live = (n: string) => this.pool.get(n)?.ready?.nick ?? n;
    this.moderator?.devoice(channel, leaving.map(live));
    const lostVeto = [...(prev?.vetoes ?? [])].filter((n) => !vetoes.has(n));
    if (lostVeto.length) this.moderator?.veto?.(channel, lostVeto.map(live), false);
    for (const n of leaving) this.release(n, table, channel);

    const out = new Map<string, ChannelBot>();
    try {
      await Promise.all(
        team.map(async (m) => {
          let p = this.pool.get(m.nick);
          if (!p) {
            const entry: Pooled = { conn: this.connect(m), tables: new Set() };
            entry.conn.then(
              (c) => (entry.ready = c),
              () => this.pool.get(m.nick) === entry && this.pool.delete(m.nick),
            );
            this.pool.set(m.nick, entry);
            p = entry;
          }
          p.tables.add(table);
          const conn = await p.conn;
          await conn.join(channel);
          out.set(m.nick, conn.in(channel));
        }),
      );
    } catch (err) {
      // Leave nobody half-seated: a failed seating releases the whole table.
      this.unseat(table);
      throw err;
    }
    // The table may have closed while bots were connecting.
    const seat = this.seats.get(table);
    if (seat?.nicks !== wanted) throw new Error(`the seats at table ${table} changed while seating`);
    seat.settled = true;
    this.moderator?.voice(channel, [...out.values()].map((b) => b.nick));
    this.markVetoes(channel, seat);
    return out;
  }

  /** Releases every seat at a table (when it closes). */
  unseat(table: string): void {
    const s = this.seats.get(table);
    if (!s) return;
    this.seats.delete(table);
    for (const n of s.nicks) this.release(n, table, s.channel);
  }

  private release(nick: string, table: string, channel: string): void {
    const p = this.pool.get(nick);
    if (!p || !p.tables.delete(table)) return;
    const last = p.tables.size === 0;
    if (last) this.pool.delete(nick);
    void p.conn.then(
      (c) => (last ? c.quit("Not seated at any table") : c.part(channel, "Left the table")),
      () => undefined,
    );
  }

  /** The live IRC nicks seated at the table in this channel (once seating finished). */
  seatedNicks(channel: string): string[] {
    const s = this.settledSeat(channel);
    return s ? [...s.nicks].flatMap((n) => this.pool.get(n)?.ready?.nick ?? []) : [];
  }

  /** A nick joined a channel (reconnect, netsplit, manual rejoin): voice it again if it is seated there. */
  rejoined(channel: string, nick: string): void {
    const n = nick.toLowerCase();
    if (!this.seatedNicks(channel).some((s) => s.toLowerCase() === n)) return;
    this.moderator?.voice(channel, [nick]);
    const seat = this.settledSeat(channel);
    if (seat && [...seat.vetoes].some((v) => this.pool.get(v)?.ready?.nick.toLowerCase() === n)) this.moderator?.veto?.(channel, [nick], true);
  }

  /** The moderator regained ops in a channel: voice everyone seated there. */
  revoice(channel: string): void {
    const nicks = this.seatedNicks(channel);
    if (nicks.length) this.moderator?.voice(channel, nicks);
    const seat = this.settledSeat(channel);
    if (seat) this.markVetoes(channel, seat);
  }

  private markVetoes(channel: string, seat: { vetoes: Set<string> }): void {
    const nicks = [...seat.vetoes].flatMap((n) => this.pool.get(n)?.ready?.nick ?? []);
    if (nicks.length) this.moderator?.veto?.(channel, nicks, true);
  }

  private settledSeat(channel: string) {
    const c = channel.toLowerCase();
    return [...this.seats.values()].find((x) => x.settled && x.channel.toLowerCase() === c);
  }

  /** Tables seating this nick. */
  tablesOf(nick: string): string[] {
    return [...(this.pool.get(nick)?.tables ?? [])];
  }

  /** Is this (live) IRC nick one of the pooled bots? */
  isBot(nick: string): boolean {
    const n = nick.toLowerCase();
    return [...this.pool.values()].some((p) => p.ready?.nick.toLowerCase() === n);
  }

  get size(): number {
    return this.pool.size;
  }

  /** Disconnects every bot (shutdown). */
  quitAll(msg: string): void {
    for (const p of this.pool.values()) void p.conn.then((c) => c.quit(msg), () => undefined);
    this.pool.clear();
    this.seats.clear();
  }
}

/** What the table manager needs from a table (a Roundtable in production). */
export interface TableLike {
  readonly running: boolean;
  close(): Promise<void>;
}

export interface TableEntry<T> {
  name: string;
  channel: string;
  main: boolean;
  table: T;
}

export interface TablesOptions<T> {
  mainChannel: string;
  max: number;
  /** Builds and seats a table; called with the table's name, channel and requested squad. */
  create: (name: string, channel: string, squad?: string) => Promise<T>;
  /** Called after a table is closed (part the mediator, release the bots). */
  dispose?: (entry: TableEntry<T>) => void | Promise<void>;
}

/** The open tables, keyed by name, with the cap and naming rules. */
export class Tables<T extends TableLike> {
  private readonly map = new Map<string, TableEntry<T>>();
  /** Names being opened, so the cap and name checks hold while a table is still seating. */
  private readonly opening = new Set<string>();
  /** Names being closed: reopening one waits until its bots and channel are released. */
  private readonly closing = new Set<string>();
  private readonly openListeners: ((e: TableEntry<T>) => void)[] = [];
  private readonly closeListeners: ((e: TableEntry<T>) => void)[] = [];

  constructor(private readonly opts: TablesOptions<T>) {}

  get max(): number {
    return this.opts.max;
  }

  list(): TableEntry<T>[] {
    return [...this.map.values()];
  }

  get(name: string): TableEntry<T> | undefined {
    return this.map.get(name.toLowerCase());
  }

  byChannel(channel: string): TableEntry<T> | undefined {
    const c = channel.toLowerCase();
    return this.list().find((e) => e.channel.toLowerCase() === c);
  }

  onOpen(fn: (e: TableEntry<T>) => void): void {
    this.openListeners.push(fn);
  }

  onClose(fn: (e: TableEntry<T>) => void): void {
    this.closeListeners.push(fn);
  }

  /** Why a table with this name can't be opened now, or undefined. */
  check(name: string): string | undefined {
    if (!TABLE_NAME.test(name)) return `"${name}" is not a valid table name: use 1-24 lowercase letters, digits or dashes, starting with a letter or digit`;
    if (this.map.has(name) || this.opening.has(name)) return `table ${name} is already open`;
    if (this.closing.has(name)) return `table ${name} is still closing; try again in a moment`;
    if (this.map.size + this.opening.size >= this.opts.max) return `${this.opts.max} tables are open, the most allowed (ROUNDTABLE_MAX_TABLES); close one first`;
    return undefined;
  }

  /** Opens a table. The main table is opened the same way, at start. */
  async open(name: string, squad?: string): Promise<TableEntry<T>> {
    const problem = this.check(name);
    if (problem) throw new Error(problem);
    const channel = tableChannel(name, this.opts.mainChannel);
    this.opening.add(name);
    try {
      const table = await this.opts.create(name, channel, squad);
      const entry: TableEntry<T> = { name, channel, main: name === MAIN_TABLE, table };
      this.map.set(name, entry);
      for (const fn of this.openListeners) fn(entry);
      return entry;
    } finally {
      this.opening.delete(name);
    }
  }

  /** Closes a table: stops its debate, releases its bots and removes it. The main table can't be closed. */
  async close(name: string): Promise<TableEntry<T>> {
    if (name === MAIN_TABLE) throw new Error("the main table can't be closed");
    const entry = this.map.get(name);
    if (!entry) throw new Error(`no table named ${name}`);
    this.map.delete(name);
    this.closing.add(name);
    try {
      await entry.table.close();
    } finally {
      try {
        await this.opts.dispose?.(entry);
        for (const fn of this.closeListeners) fn(entry);
      } finally {
        this.closing.delete(name);
      }
    }
    return entry;
  }
}
