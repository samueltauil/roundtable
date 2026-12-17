import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CopilotClient } from "@microsoft/copilot-sdk";
import type { Config, MemberConfig } from "./config.ts";
import { ROOT, loadConfig, loadSkill, selectSquad } from "./config.ts";
import { TeamAgent, type Phase } from "./agent.ts";
import { fmt, type ChannelBot } from "./irc/bot.ts";
import { Ledger, type Item, type Status, type VoteChoice } from "./ledger.ts";
import { LessonBook, type Lesson } from "./lessons.ts";
import { mediate, type Assignment } from "./mediator.ts";
import { SpecDraft, type GateValue, type SpecState } from "./spec.ts";
import { designSquad, type SquadDesign } from "./squad-designer.ts";
import { Floor, mentioned, resolveNick, toSquad, type Ask } from "./dialogue.ts";
import { Transcript, type Line } from "./transcript.ts";
import { findTemperament, readSettings } from "./settings.ts";
import { SEAT_TEMPERAMENTS_PATH, loadSeatTemperaments, saveSeatTemperaments } from "./seat-temperaments.ts";
import type { Task } from "./task.ts";
import { MAIN_TABLE } from "./tables.ts";

/** Who sat at the table for one run, saved with it (run.json) so runs can be compared later. */
export interface RunSeat {
  nick: string;
  role: string;
  agent: string;
  veto: boolean;
  temperament: { name: string; description: string } | null;
}

export interface RunResult {
  task: Task;
  ledger: Ledger;
  assignments: Assignment[];
  summary: string;
  dir: string;
  spec?: SpecDraft;
}

const STATUS_LABEL: Record<Status, (s: string) => string> = {
  accepted: fmt.green,
  rejected: fmt.red,
  contested: fmt.orange,
  withdrawn: fmt.grey,
  superseded: fmt.grey,
  deferred: fmt.purple,
};

export type BoardPhase = "idle" | "design" | "opening" | "debate" | "vote" | "decision" | "spec" | "done";
export type SeatStance = "support" | "object" | "block" | "conceded" | "none";

/** One entry of an item's debate history: who said what, when, and how they voted. */
export interface HistoryEntry {
  by: string;
  kind: "propose" | "support" | "object" | "concede" | "vote" | "hold";
  text: string;
  round: number;
  choice?: VoteChoice;
  /** Set on reflections: the point that was weighed, and who made it. */
  learned?: { text: string; from?: string };
}

/** A lesson kept during the latest run, for the board. */
export interface LessonNote {
  nick: string;
  text: string;
  source: Lesson["source"];
  seen: number;
  merged: boolean;
}

/** Structured view of the debate for UIs. The ledger stays the source of truth. */
export interface BoardState {
  /** The table (channel) this board belongs to. */
  table: { name: string; channel: string };
  phase: BoardPhase;
  round: number;
  maxRounds: number;
  task?: { title: string; url?: string; ref?: string };
  squad: { name: string; label: string; description?: string };
  members: { nick: string; role: string; veto: boolean; short?: string; color?: string; lessons: number; temperament?: string }[];
  questions: { answering?: string; queued: string[] };
  majority: number;
  mindsChanged: number;
  items: {
    id: string;
    title: string;
    proposer: string;
    replaces?: string;
    replacedBy?: string;
    status: Status;
    support: number;
    object: number;
    stances: Record<string, SeatStance>;
    votes: Record<string, VoteChoice>;
    last?: { by: string; kind: string; text: string };
    history: HistoryEntry[];
  }[];
  assignments: Assignment[];
  summary: string;
  spec?: SpecState;
  /** The latest squad Copilot designed from a request in the channel. */
  design?: SquadDesign;
  /** What the agents learned in the latest run (retro lessons and lessons from the human gate). */
  lessons: LessonNote[];
  /** True while seats are reviewing their positions between debate rounds. */
  reflecting: boolean;
}

/** Connects the IRC bots for a squad (reusing connected ones) and disconnects bots that left the squad. */
export type BotPool = (team: MemberConfig[]) => Promise<Map<string, ChannelBot>>;

let lastChange = 0;

/**
 * Hands out OpenSpec change numbers (001, 002, ...) for the whole process. It counts the specs already in
 * the runs folder and never repeats a number it handed out, so two tables finishing together can't collide.
 */
export function nextChangeNumber(runs = join(ROOT, "runs")): string {
  const onDisk = existsSync(runs) ? readdirSync(runs).filter((d) => existsSync(join(runs, d, "openspec"))).length : 0;
  lastChange = Math.max(lastChange, onDisk) + 1;
  return String(lastChange).padStart(3, "0");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class TableClosed extends Error {
  constructor() {
    super("this table was closed");
  }
}

/** Drives one task from intake to an agreed, assigned MVP. Code owns the flow; agents own the arguments. */
export class Roundtable {
  agents: TeamAgent[] = [];
  roster = "";
  transcript = new Transcript();
  ledger?: Ledger;
  running = false;
  phase: BoardPhase = "idle";
  round = 0;
  task?: Task;
  assignments: Assignment[] = [];
  summary = "";
  spec?: SpecDraft;
  squadDesign?: SquadDesign;
  last?: RunResult;
  /** Per-agent lessons kept across runs. */
  readonly lessonBook: LessonBook;
  private learnedThisRun: LessonNote[] = [];
  private lessonCounts = new Map<string, number>();
  private reflecting = false;
  private stopRequested = false;
  private readonly mentions = new Map<string, number>();
  /** The current debate round's speaking order, while one runs. */
  private floor?: Floor;
  /** People's questions to seats that wait for the next point where the seat can answer. */
  private readonly asks: { nick: string; ask: Ask }[] = [];
  private answering?: string;
  private squadPick = 0;
  /** Temperaments attached to seats at this table (lowercased nick to catalog name), for the seated squad. */
  private temperaments = new Map<string, string>();
  /** Where seat temperaments are saved, per table and squad. */
  temperamentsFile = SEAT_TEMPERAMENTS_PATH;
  private idleAnswers: Promise<void> = Promise.resolve();
  private readonly sinks: ((l: Line) => void)[] = [];
  private readonly stateListeners: ((s: BoardState) => void)[] = [];
  /** Set once the table is closed; nothing new starts here after that. */
  closed = false;
  /** The run or squad design in progress, so closing can wait for it to wind down. */
  private current?: Promise<unknown>;
  readonly table: { name: string; channel: string };

  constructor(
    private cfg: Config,
    private readonly client: CopilotClient,
    readonly mediator: ChannelBot,
    private readonly botPool: BotPool,
    lessonBook = new LessonBook(),
    table?: { name: string; channel: string },
  ) {
    this.lessonBook = lessonBook;
    this.table = table ?? { name: MAIN_TABLE, channel: cfg.irc.channel };
  }

  /**
   * Closes the table. It goes silent at once (nothing more reaches the channel, no more state updates),
   * in-flight Copilot turns are aborted and their sessions disconnected, and any debate stops at the next
   * step (no vote, spec or retro). Waits (up to 15 s) for the run to wind down.
   */
  async close(): Promise<void> {
    this.closed = true;
    this.stopRequested = true;
    this.mediator.mute();
    for (const a of this.agents) a.bot.mute();
    const busy = this.current;
    await Promise.all(this.agents.map((a) => a.stop()));
    if (busy) await Promise.race([busy.catch(() => undefined), sleep(15000)]);
    await Promise.race([this.idleAnswers, sleep(15000)]);
    await Promise.all(this.agents.map((a) => a.stop()));
  }

  private checkOpen(): void {
    if (this.closed) throw new TableClosed();
  }

  private get topicName(): string {
    return this.table.name === MAIN_TABLE ? "roundtable" : `roundtable/${this.table.name}`;
  }

  private get learning(): boolean {
    return this.cfg.debate.learn !== false;
  }

  get squad(): string {
    return this.cfg.squad;
  }

  /**
   * Loads the squad (re-reading the config, so squads and agents edited in the web client apply),
   * connects its bots and builds one agent per member. Defaults to the current squad.
   */
  async useSquad(name = this.cfg.squad): Promise<void> {
    if (this.running) throw new Error("a debate is running; switch squads after it ends");
    this.checkOpen();
    const cfg = selectSquad(loadConfig(), name);
    const bots = await this.botPool(cfg.team);
    this.checkOpen();
    // Each squad keeps its own seat temperaments at this table, so seating it again brings them back.
    this.temperaments = loadSeatTemperaments(this.table.name, cfg.squad, this.temperamentsFile);
    this.cfg = cfg;
    this.roster = cfg.team
      .map((m) => `- ${m.nick}: ${m.role}${m.veto ? " (holds a veto)" : ""}`)
      .concat(`- ${cfg.mediator.nick}: moderator (runs the process, does not vote)`)
      .join("\n");
    this.agents = cfg.team.map(
      (m) =>
        new TeamAgent(
          m,
          bots.get(m.nick)!,
          cfg,
          this.roster,
          (item, from, by) => this.statusChanged(item, from, by),
          () => this.emit(),
        ),
    );
    for (const a of this.agents) {
      a.temperament = this.temperaments.get(a.nick.toLowerCase());
      a.lessons = this.learning ? this.lessonBook : undefined;
      a.onLesson = (nick, l, merged) => this.noteLesson(nick, l, merged);
    }
    this.countLessons();
    this.emit();
  }

  /**
   * Attaches a catalog temperament to one seat at this table, or clears it (no name). The seat's next Copilot
   * session picks it up, so it applies from the next debate. Returns the seat's nick and the catalog name.
   */
  setTemperament(nick: string, name?: string): { nick: string; temperament?: string } {
    const agent = this.agents.find((a) => a.nick.toLowerCase() === nick.toLowerCase());
    if (!agent) throw new Error(`${nick} is not in this squad`);
    const t = name?.trim() ? findTemperament(name) : undefined;
    if (name?.trim() && !t) throw new Error(`there is no temperament named "${name.trim()}" in the catalog (see !temper)`);
    if (t) this.temperaments.set(agent.nick.toLowerCase(), t.name);
    else this.temperaments.delete(agent.nick.toLowerCase());
    agent.temperament = t?.name;
    saveSeatTemperaments(this.table.name, this.cfg.squad, this.temperaments, this.temperamentsFile);
    this.emit();
    return { nick: agent.nick, temperament: t?.name };
  }

  private countLessons(): void {
    this.lessonCounts = new Map(this.cfg.team.map((m) => [m.nick, this.lessonBook.load(m).length]));
  }

  private noteLesson(nick: string, l: Lesson, merged: boolean): void {
    this.learnedThisRun.push({ nick, text: l.text, source: l.source, seen: l.seen, merged });
    this.countLessons();
    this.emit();
  }

  /** A member's lessons, by nick (case-insensitive) in the current squad. */
  lessonsOf(nick: string): { nick: string; lessons: Lesson[] } | undefined {
    const m = this.cfg.team.find((t) => t.nick.toLowerCase() === nick.toLowerCase());
    return m && { nick: m.nick, lessons: this.lessonBook.load(m) };
  }

  /** Forgets one lesson (1-based) or all of a member's lessons. */
  forgetLessons(nick: string, n?: number): number | undefined {
    const m = this.cfg.team.find((t) => t.nick.toLowerCase() === nick.toLowerCase());
    if (!m) return undefined;
    const removed = this.lessonBook.forget(m, n);
    this.countLessons();
    this.emit();
    return removed;
  }

  onState(fn: (s: BoardState) => void): void {
    this.stateListeners.push(fn);
  }

  emit(): void {
    if (this.closed) return;
    const s = this.state();
    for (const fn of this.stateListeners) fn(s);
  }

  state(): BoardState {
    const l = this.ledger;
    const settings = this.temperaments.size ? readSettings() : undefined;
    const temperamentOf = (nick: string) => {
      const name = this.temperaments.get(nick.toLowerCase());
      return name && settings ? findTemperament(name, settings)?.name : undefined;
    };
    const members = this.cfg.team.map((m) => ({ nick: m.nick, role: m.role, veto: m.veto, short: m.short, color: m.color, lessons: this.lessonCounts.get(m.nick) ?? 0, temperament: temperamentOf(m.nick) }));
    const items = l
      ? [...l.items.values()].map((i) => {
          const c = l.counts(i);
          const stances: Record<string, SeatStance> = {};
          for (const m of members) {
            const p = i.positions.get(m.nick);
            if (p) stances[m.nick] = p.stance === "support" ? "support" : p.blocking ? "block" : "object";
            else stances[m.nick] = i.args.some((a) => a.by === m.nick && a.kind === "concede") ? "conceded" : "none";
          }
          const last = [...i.args].reverse().find((a) => a.kind !== "vote" && a.kind !== "hold") ?? i.args.at(-1);
          const replacedBy = [...l.items.values()].find((x) => x.replaces === i.id && x.status === "accepted")?.id;
          return {
            id: i.id,
            title: i.title,
            proposer: i.proposer,
            replaces: i.replaces,
            replacedBy,
            status: i.status,
            support: c.support,
            object: c.object,
            stances,
            votes: Object.fromEntries([...i.votes].map(([w, v]) => [w, v.choice])),
            last: last && { by: last.by, kind: last.kind, text: last.text },
            history: i.args.map((a) => ({ by: a.by, kind: a.kind, text: a.text, round: a.round, choice: a.choice, learned: a.learned })),
          };
        })
      : [];
    const t = this.task;
    return {
      table: { ...this.table },
      phase: this.phase,
      round: this.round,
      maxRounds: this.cfg.debate.maxRounds,
      squad: { name: this.cfg.squad, label: this.cfg.squads[this.cfg.squad]?.label ?? this.cfg.squad, description: this.cfg.squads[this.cfg.squad]?.description },
      task: t && {
        title: t.title,
        url: t.source.kind === "issue" ? t.source.url : undefined,
        ref: t.source.kind === "issue" ? `${t.source.repo}#${t.source.number}` : undefined,
      },
      members,
      questions: { answering: this.answering, queued: this.asks.map((q) => q.nick) },
      majority: l?.majority ?? Math.floor(members.length / 2) + 1,
      mindsChanged: l?.mindsChanged ?? 0,
      items,
      assignments: this.assignments,
      summary: this.summary,
      spec: this.spec?.state(),
      design: this.squadDesign,
      lessons: this.learnedThisRun,
      reflecting: this.reflecting,
    };
  }

  /**
   * Copilot designs a squad from a request like "a squad with a data engineer and a skeptical CFO",
   * saves it (new members become .agent.md profiles) and switches to it for the next task.
   */
  designSquad(request: string, by: string): Promise<SquadDesign> {
    return this.track(this.designSquadNow(request, by));
  }

  private async track<T>(p: Promise<T>): Promise<T> {
    this.current = p;
    try {
      return await p;
    } finally {
      if (this.current === p) this.current = undefined;
    }
  }

  private async designSquadNow(request: string, by: string): Promise<SquadDesign> {
    this.checkOpen();
    if (this.running) throw new Error("a debate or squad design is already running");
    this.running = true;
    const before = this.phase;
    this.task = undefined;
    this.ledger = undefined;
    this.assignments = [];
    this.summary = "";
    this.spec = undefined;
    this.squadDesign = { request, requestedBy: by, members: [] };
    this.phase = "design";
    this.mediator.topic(`${this.topicName} | Designing a squad for ${by} | !task <idea> when it's ready`);
    this.announce(`${fmt.bold("New squad")} requested by ${by}: ${request}. Designing it now; new members become .github/agents profiles.`);
    this.emit();
    let design: SquadDesign;
    try {
      design = await designSquad(this.client, this.cfg, this.mediator, request, by, (d) => {
        this.squadDesign = d;
        this.emit();
      });
    } finally {
      this.running = false;
    }
    if (design.error || !design.squad) {
      this.phase = before === "design" ? "idle" : before;
      this.announce(`${fmt.red("Could not build that squad")}: ${design.error ?? "no squad was saved"}. Try describing the roles again.`);
      this.emit();
      return design;
    }
    await this.useSquad(design.squad);
    this.phase = "idle";
    this.setTopic(`Squad ${design.label}`, "idle");
    const vetoes = design.members.filter((m) => m.veto).map((m) => m.nick);
    this.announce(
      `${fmt.bold(`Squad "${design.label}" is ready`)}: ${design.description ?? ""} ${this.ledgerMajorityText()}${vetoes.length ? ` Vetoes: ${vetoes.join(", ")}.` : ""} Give it a task with ${fmt.bold("!task <idea>")}.`,
    );
    this.announce(
      fmt.grey(`It's saved on this machine only, as a Copilot plugin in .roundtable/local/${design.squad}. To keep it, install it in Copilot CLI from that folder or propose it to a marketplace from Squads > Local squads in the web client.`),
    );
    return design;
  }

  private ledgerMajorityText(): string {
    const n = this.cfg.team.length;
    return `${Math.floor(n / 2) + 1} of ${n} is a majority.`;
  }

  private announce(text: string): void {
    this.transcript.add(this.cfg.mediator.nick, text, "mediator");
    void this.mediator.say(text);
  }

  private statusChanged(item: Item, from: Status, by: string): void {
    const c = this.ledger!.counts(item);
    const label = STATUS_LABEL[item.status](item.status.toUpperCase());
    const detail = item.status === "withdrawn" ? `by ${by}` : `${c.support} for, ${c.object} against`;
    this.announce(`${fmt.bold(item.id)} "${item.title}" is now ${label} ${fmt.grey(`(${detail}; was ${from})`)}`);
  }

  private setTopic(label: string, phase: BoardPhase = this.phase): void {
    this.phase = phase;
    const l = this.ledger;
    const tally = l
      ? `${l.byStatus("accepted").length} accepted, ${l.contested().length} contested, minds changed: ${l.mindsChanged}`
      : "waiting for a task";
    this.mediator.topic(`${this.topicName} | ${label} | ${tally} | !task <idea> or !issue owner/repo#N`);
    this.emit();
  }

  /**
   * Human chat is fed to the agents. A seat named in it ("QABot: why?") answers soon: next on the floor during
   * a debate round, at the next pause between phases otherwise, and right away between runs. A line addressed
   * to the squad ("all: ...") is answered by one seat, taking turns.
   */
  humanSaid(nick: string, text: string): void {
    if (this.closed || this.phase === "design") return;
    const line = this.transcript.add(nick, text, "human");
    const nicks = this.agents.map((a) => a.nick);
    // A chosen recipient takes precedence over nicks mentioned in the question itself.
    const direct = resolveNick(text.match(/^([^\s:]+):\s/)?.[1], nicks);
    let to = direct ? [direct] : mentioned(text, nicks).slice(0, 2);
    if (nicks.length && (/^all:\s/i.test(text) || (!to.length && toSquad(text)))) to = [nicks[this.squadPick++ % nicks.length]];
    if (!to.length) return;
    for (const n of to) {
      this.mentions.set(n, (this.mentions.get(n) ?? 0) + 2);
      this.asks.push({ nick: n, ask: { from: nick, text: line.text, human: true } });
    }
    this.emit();
    if (!this.running) this.answerWhenIdle();
  }

  /** Subscribe to every channel line of every run (used for the console log). */
  onLine(fn: (l: Line) => void): void {
    this.sinks.push(fn);
  }

  requestStop(): void {
    this.stopRequested = true;
  }

  board(): string[] {
    if (!this.ledger || this.ledger.items.size === 0) return ["The ledger is empty."];
    return [...this.ledger.items.values()].map((i) => {
      const c = this.ledger!.counts(i);
      return `${fmt.bold(i.id)} ${STATUS_LABEL[i.status](i.status.padEnd(10))} "${i.title}" ${fmt.grey(`${c.support}+/${c.object}-${c.blocking.length ? " BLOCKED" : ""} by ${i.proposer}`)}`;
    });
  }

  private taskBrief(task: Task): string {
    const src = task.source.kind === "issue" ? ` (GitHub issue ${task.source.repo}#${task.source.number})` : "";
    return `TASK${src}: ${task.title}${task.body ? `\n\nDetails:\n${task.body}` : ""}`;
  }

  /** Agents with open pressure on them (objections to their items, mentions) speak first. */
  private speakingOrder(): TeamAgent[] {
    const pressure = new Map<string, number>(this.agents.map((a) => [a.nick, this.mentions.get(a.nick) ?? 0]));
    for (const item of this.ledger!.contested()) {
      const c = this.ledger!.counts(item);
      pressure.set(item.proposer, (pressure.get(item.proposer) ?? 0) + c.object);
      for (const [who, p] of item.positions) if (p.stance === "object") pressure.set(who, (pressure.get(who) ?? 0) + 1);
    }
    this.mentions.clear();
    return [...this.agents].sort((a, b) => (pressure.get(b.nick) ?? 0) - (pressure.get(a.nick) ?? 0) || Math.random() - 0.5);
  }

  private async turn(agent: TeamAgent, phase: Phase, instructions: string): Promise<number> {
    if (this.closed) return 0;
    const news = Transcript.render(this.transcript.since(agent.nick));
    const prompt = `${instructions}\n\nNew in the channel since your last turn (answer people by nick with reply_to; lines starting "${agent.nick}:" are addressed to you):\n${news}\n\nLedger:\n${this.ledger!.snapshot()}`;
    const mark = this.transcript.lines.length;
    const n = await agent.turn(phase, prompt);
    // A seat that is answered gets to answer back: on the floor during a round, earlier in the next one otherwise.
    for (const l of this.transcript.lines.slice(mark)) {
      if (l.nick !== agent.nick || !l.to || !this.agents.some((a) => a.nick === l.to)) continue;
      if (!this.floor?.address(l.to, { from: l.nick, text: l.text })) this.mentions.set(l.to, (this.mentions.get(l.to) ?? 0) + 1);
    }
    return n;
  }

  private static askText(ask: Ask, closed: boolean): string {
    const who = ask.human ? `${ask.from} (a person in the channel)` : ask.from;
    return `${who} addressed you: "${ask.text}"\nAnswer ${ask.from} directly first, in character, with reply_to=${ask.from}. ${
      closed ? "The debate is closed, so answer with say." : "Use say for an answer, or support, object or concede if they changed or confirmed your stance."
    }${ask.human ? " Answer only this person's quoted question now; other questions from people have separate turns." : ""} Do not repeat earlier arguments.`;
  }

  /** A short turn for a seat to answer someone, outside its regular turn. */
  private reply(agent: TeamAgent, ask: Ask): Promise<number> {
    const closed = this.ledger?.closed ?? true;
    return this.turn(agent, "reply", `${Roundtable.askText(ask, closed)} At most 2 actions, then stop.`);
  }

  /** Keep the question queued until the seat actually takes the floor. */
  private async answerNext(debatePrompt?: string): Promise<void> {
    const { nick, ask } = this.asks.shift()!;
    const agent = this.agents.find((a) => a.nick === nick);
    if (!agent) {
      this.announce(`${ask.from}: ${nick} is no longer seated. Please ask the current squad.`);
      this.emit();
      return;
    }
    this.answering = nick;
    this.emit();
    try {
      if (!this.running) await this.idleReply(agent, ask);
      else if (debatePrompt) await this.turn(agent, "debate", debatePrompt);
      else await this.reply(agent, ask);
    } finally {
      this.answering = undefined;
      this.emit();
    }
  }

  /** Keep the existing one reply per seat per pause, without skipping older questions. */
  private async answerHumans(): Promise<void> {
    const answered = new Set<string>();
    while (!this.closed && this.asks.length && !answered.has(this.asks[0].nick)) {
      answered.add(this.asks[0].nick);
      await this.answerNext();
    }
  }

  /** Between runs a seat has no session, so it opens one just to answer, then leaves. */
  private async idleReply(agent: TeamAgent, ask: Ask): Promise<void> {
    const ledger = this.ledger ??
      new Ledger({ members: this.cfg.team.map((m) => m.nick), vetoHolders: this.cfg.team.filter((m) => m.veto).map((m) => m.nick), maxItems: this.cfg.debate.maxItems });
    const context = this.task ? `The squad last debated: ${this.task.title}.${this.summary ? ` Decision: ${this.summary}` : ""}` : "No debate has run at this table yet.";
    try {
      await agent.start(this.client, ledger, this.transcript);
      if (this.closed) return;
      await agent.turn(
        "reply",
        `${context}\n\n${Roundtable.askText(ask, true)} One short say, then stop.\n\nRecent channel:\n${Transcript.render(this.transcript.lines.slice(-15))}${
          this.ledger ? `\n\nLedger:\n${this.ledger.snapshot()}` : ""
        }`,
      );
    } finally {
      await agent.stop();
    }
  }

  private answerWhenIdle(): void {
    this.idleAnswers = this.idleAnswers.then(async () => {
      while (!this.running && !this.closed && this.asks.length) {
        await this.answerNext().catch((err) => console.error(`[${this.table.name}] answering failed: ${(err as Error).message}`));
      }
    });
  }

  run(task: Task): Promise<RunResult> {
    return this.track(this.runNow(task));
  }

  private async runNow(task: Task): Promise<RunResult> {
    this.checkOpen();
    if (this.running) throw new Error("a debate is already running");
    await this.useSquad();
    this.running = true;
    this.stopRequested = false;
    await this.idleAnswers;
    this.mentions.clear();
    this.transcript = new Transcript();
    for (const fn of this.sinks) this.transcript.onLine(fn);
    const cfg = this.cfg;
    const ledger = new Ledger({
      members: cfg.team.map((m) => m.nick),
      vetoHolders: cfg.team.filter((m) => m.veto).map((m) => m.nick),
      maxItems: cfg.debate.maxItems,
    });
    this.ledger = ledger;
    this.task = task;
    this.round = 0;
    this.assignments = [];
    this.summary = "";
    this.spec = undefined;
    this.learnedThisRun = [];
    for (const a of this.agents) {
      a.spec = undefined;
      a.taskTitle = task.title;
    }
    const startedAt = new Date();
    const dir = this.runDir(task, startedAt);
    this.writeRunInfo(dir, task, startedAt);

    try {
      // Intake
      const src = task.source.kind === "issue" ? ` from ${fmt.bold(`${task.source.repo}#${task.source.number}`)}` : "";
      this.announce(`New task${src}: ${fmt.bold(task.title)}`);
      if (task.source.kind === "issue") this.announce(fmt.grey(task.source.url));
      const vetoes = cfg.team.filter((m) => m.veto).map((m) => m.nick);
      this.announce(
        `Squad: ${fmt.bold(cfg.squads[cfg.squad]?.label ?? cfg.squad)} (${cfg.team.map((m) => m.nick).join(", ")}). Rules: propose, support, object, concede. ${cfg.debate.maxRounds} rounds max, then we vote; ${ledger.majority} of ${cfg.team.length} is a majority. ${vetoes.length ? `${vetoes.join(" and ")} hold${vetoes.length === 1 ? "s" : ""} a veto.` : "Nobody holds a veto."}`,
      );
      this.setTopic("Opening", "opening");
      await Promise.all(this.agents.map((a) => a.start(this.client, ledger, this.transcript)));

      // Opening: everyone at once, like a real channel
      ledger.round = 1;
      this.round = 1;
      this.announce(fmt.bold("Round 1: opening takes. Go."));
      await Promise.all(
        this.agents.map((a) =>
          this.turn(
            a,
            "opening",
            `${this.taskBrief(task)}\n\nOpening round: everyone answers at the same time. From your specialty, give your first take. Propose up to 2 MVP scope items, or support/object to items already on the ledger. You may add one short say.`,
          ),
        ),
      );
      await this.answerHumans();

      // Debate: sequential, highest pressure first
      for (let round = 2; round <= cfg.debate.maxRounds + 1 && !this.stopRequested; round++) {
        const contested = ledger.contested();
        if (contested.length === 0) {
          this.announce("No contested items left. Consensus reached without a vote.");
          break;
        }
        ledger.round = round;
        this.round = round - 1;
        const order = this.speakingOrder();
        this.setTopic(`Debate round ${round - 1}/${cfg.debate.maxRounds}`, "debate");
        this.announce(
          `${fmt.bold(`Debate round ${round - 1}/${cfg.debate.maxRounds}.`)} Contested: ${contested.map((i) => `${i.id} "${i.title}"`).join(", ")}. Floor: ${order.map((a) => a.nick).join(" > ")}`,
        );
        const before = ledger.revision;
        // Addressed seats answer in the same round (see Floor), so exchanges go back and forth.
        const floor = new Floor(order.map((a) => a.nick));
        this.floor = floor;
        try {
          while (!this.stopRequested && !this.closed) {
            const next = this.asks[0];
            if (next) floor.address(next.nick, next.ask);
            const t = floor.next();
            if (!t) break;
            const items = ledger.contested().map((i) => i.id).join(", ") || "none";
            const prompt = `${t.ask ? `${Roundtable.askText(t.ask, false)}\n\n` : ""}Debate round ${round - 1} of ${cfg.debate.maxRounds}. Contested items: ${items}. This is a conversation: answer the teammate whose point you are responding to by nick with reply_to, and ask them a pointed question if you need one answered. Support, object, concede when convinced, or propose a smaller alternative with replaces. Do not repeat arguments. If you have nothing new, call pass.`;
            if (t.ask?.human) await this.answerNext(t.extra ? undefined : prompt);
            else {
              const agent = this.agents.find((a) => a.nick === t.nick)!;
              if (t.extra && t.ask) await this.reply(agent, t.ask);
              else await this.turn(agent, "debate", prompt);
            }
          }
        } finally {
          this.floor = undefined;
        }
        if (!this.stopRequested) await this.reflect(round - 1);
        await this.answerHumans();
        if (ledger.revision === before) {
          this.announce("Arguments are repeating and nobody is moving. Calling the vote.");
          break;
        }
      }
      if (this.stopRequested) this.announce("Moderator stop requested. Calling the vote.");

      // Vote
      this.checkOpen();
      const toVote = ledger.contested();
      if (toVote.length) {
        this.setTopic("Vote", "vote");
        this.announce(`${fmt.bold("Vote:")} ${toVote.map((i) => `${i.id} "${i.title}"`).join(", ")}. in / out / defer. Majority wins; an open veto caps it at defer.`);
        await Promise.all(
          this.agents.map((a) =>
            this.turn(a, "vote", `Vote phase. For EACH of these contested items call vote(item, in|out|defer, reason): ${toVote.map((i) => i.id).join(", ")}. Then stop.`),
          ),
        );
      }
      ledger.close();
      await this.answerHumans();
      this.emit();

      // Decision
      this.checkOpen();
      this.setTopic("Decision", "decision");
      const accepted = ledger.byStatus("accepted");
      const parked = [...ledger.byStatus("deferred"), ...ledger.byStatus("rejected"), ...ledger.byStatus("superseded"), ...ledger.byStatus("withdrawn")];
      this.announce(`${fmt.green(fmt.bold("MVP"))}: ${accepted.map((i) => `${i.id} ${i.title}`).join(" | ") || "nothing agreed"}`);
      if (parked.length) this.announce(`${fmt.grey("Not now")}: ${parked.map((i) => `${i.id} ${i.title} (${i.status})`).join(" | ")}`);
      this.announce(`Minds changed during the debate: ${fmt.bold(String(ledger.mindsChanged))}`);
      await this.mediator.drain();
      const { assignments, summary } = await mediate(this.client, cfg, this.mediator, ledger, this.transcript, this.roster, task.title, (a, s) => {
        this.assignments = [...a];
        this.summary = s;
        this.emit();
      });
      this.assignments = assignments;
      this.summary = summary;

      // Spec: owners draft OpenSpec requirements and scenarios, QA and Review challenge, a person opens the gate
      this.checkOpen();
      if (assignments.length) await this.specify(task, ledger, assignments, summary, dir);

      // Retro: each seat may keep one lesson for its next debate
      this.checkOpen();
      await this.answerHumans();
      if (this.learning) await this.retro(ledger);
      await this.answerHumans();

      this.setTopic(this.spec ? "Waiting for the Ready to build gate" : "Done", "done");
      const recordPath = this.writeRecord(task, ledger, assignments, summary, dir);
      this.announce(`Decision record saved: ${fmt.grey(recordPath)}${task.source.kind === "issue" ? ". Type !publish to post it on the issue." : ""}`);
      if (this.spec) {
        const rec = this.spec.gate.recommendation;
        this.announce(
          `${fmt.bold("Ready to build is a human gate.")} ${rec ? `${rec.by} recommends ${rec.value === "ready" ? fmt.green("READY") : fmt.red("NOT READY")}. ` : ""}A person decides: type ${fmt.bold("!ready")} or ${fmt.bold("!notready <reason>")}.`,
        );
      }
      await this.mediator.drain();
      this.last = { task, ledger, assignments, summary, dir, spec: this.spec };
      return this.last;
    } finally {
      await Promise.all(this.agents.map((a) => a.stop()));
      this.running = false;
      if (this.asks.length) this.answerWhenIdle();
    }
  }

  /**
   * Between rounds, every seat facing new counter-arguments reviews its positions: hold with a reason,
   * switch, or concede. What was weighed is recorded on the ledger, so the board can show why minds changed.
   */
  private async reflect(round: number): Promise<void> {
    if (this.cfg.debate.reflect === false) return;
    const ledger = this.ledger!;
    const work = this.agents.map((a) => ({ a, ch: ledger.challenges(a.nick) })).filter((x) => x.ch.length);
    if (!work.length) return;
    this.reflecting = true;
    this.setTopic(`Reflection after round ${round}`, "debate");
    this.announce(
      `${fmt.bold("Reflection:")} ${work.map((x) => x.a.nick).join(", ")} review${work.length === 1 ? "s" : ""} their positions against the new points. Hold with a reason, or change your mind.`,
    );
    try {
      await Promise.all(
        work.map(({ a, ch }) =>
          this.turn(
            a,
            "reflect",
            `Reflection after debate round ${round}. Teammates made points against your positions that you have not answered yet:\n${ch
              .map(
                (c) =>
                  `${c.item.id} "${c.item.title}" (you are ${c.stance === "support" ? "FOR" : "AGAINST"} it${c.item.proposer === a.nick ? "; you proposed it" : ""}):\n${c.against
                    .map((x) => `  - ${x.by} (${x.kind}): ${x.text}`)
                    .join("\n")}`,
              )
              .join(
                "\n",
              )}\n\nFor each item above, call reflect once. Weigh the point honestly from your specialty. If it shows a cost, risk or user need you had not considered, switch or concede and name what you learned. If your reason still stands, hold and say exactly why their point does not outweigh it. Don't hold out of pride, and don't switch just to be agreeable. Then stop.`,
          ),
        ),
      );
    } finally {
      this.reflecting = false;
      this.emit();
    }
  }

  /** After the run, each seat looks back at its own path through the debate and may keep one lesson. */
  private async retro(ledger: Ledger): Promise<void> {
    const outcome = [...ledger.items.values()].map((i) => `${i.id} "${i.title}" by ${i.proposer}: ${i.status}`).join("\n");
    const rec = this.spec?.gate.recommendation;
    const gate = rec ? `\nReadiness: ${rec.by} recommended ${rec.value.toUpperCase()} (${rec.reasons}).` : "";
    const questions = this.spec?.questions.length ? `\nOpen questions raised in the spec: ${this.spec.questions.map((q) => q.text).join(" | ")}` : "";
    this.setTopic("Retro: lessons for next time");
    this.announce(`${fmt.bold("Retro:")} each seat looks back at its own arguments and may keep one lesson for the next debate.`);
    await Promise.all(
      this.agents.map((a) => {
        const path = [...ledger.items.values()]
          .map((i) => {
            const mine = i.args.filter((x) => x.by === a.nick);
            if (!mine.length) return "";
            const steps = mine.map((x) => `${x.kind}${x.choice ? ` ${x.choice}` : ""}${x.learned ? ` after weighing ${x.learned.from ?? "a point"}: "${x.learned.text}"` : ""}`);
            return `${i.id} (${i.status}): ${steps.join(" -> ")}`;
          })
          .filter(Boolean)
          .join("\n");
        const known = this.lessonBook.load(a.member);
        return a.turn(
          "retro",
          `Retro. The debate is over.\n\nOutcome:\n${outcome}${gate}${questions}\n\nYour path:\n${path || "(you took no positions)"}\n\nYour lessons so far:\n${
            known.map((l) => `- ${l.text}`).join("\n") || "(none yet)"
          }\n\nLook back from your specialty: an argument that didn't land, a point you only saw when a teammate raised it, a check that would have saved a round, a position you held too long or gave up too fast. If that gives you a NEW reusable rule for future debates, call learn once. If you have nothing new, or it repeats a lesson you already have, call pass.`,
        );
      }),
    );
  }

  private async specify(task: Task, ledger: Ledger, assignments: Assignment[], summary: string, dir: string): Promise<void> {
    const prefix = nextChangeNumber();
    const why = [task.title, task.body ? task.body.replace(/\s+/g, " ").slice(0, 600) : "", task.source.kind === "issue" ? `Source: ${task.source.url}` : ""]
      .filter(Boolean)
      .join(" ");
    const spec = new SpecDraft(prefix, task.title, why.length >= 60 ? why : `${why}. Requested in ${this.table.channel}; the squad debated scope before writing any code.`, summary, assignments, ledger);
    this.spec = spec;
    for (const a of this.agents) a.spec = spec;
    const skill = loadSkill("spec-writing");
    this.setTopic("Spec", "spec");
    const review = this.reviewer("readiness");
    const qa = this.reviewer("edge-cases", review);
    if (review) review.canRecommend = true;
    this.announce(
      `${fmt.bold("Spec:")} owners turn the MVP into OpenSpec requirements with GIVEN/WHEN/THEN scenarios.${qa ? ` ${qa.nick} adds edge cases.` : ""}${review ? ` ${review.nick} checks readiness.` : ""} AI drafts; a person opens the Ready to build gate.`,
    );

    const owners = this.agents.filter((a) => spec.requirements.some((r) => r.owner === a.nick));
    await Promise.all(
      owners.map((a) => {
        const mine = spec.requirements.filter((r) => r.owner === a.nick).map((r) => `${r.id} (${r.item}) "${r.title}"; first step: ${r.firstStep}`);
        return this.turn(
          a,
          "spec",
          `${skill}\n\n${this.taskBrief(task)}\n\nThe squad decided: ${summary}\n\nYou own:\n${mine.map((m) => `- ${m}`).join("\n")}\n\nCall specify once for EACH item you own. You may add one short say in character. Then stop.`,
        );
      }),
    );
    for (const r of spec.pending()) this.announce(`${fmt.orange(r.id)} "${r.title}" has no agreed scenarios yet. It stays out of the spec until ${r.owner} writes them.`);

    const drafted = () =>
      spec
        .specified()
        .map((r) => `${r.id} (${r.item}, owner ${r.owner}): ${r.text}\n${r.scenarios.map((s) => `  ${s.id}${s.edge ? " [edge]" : ""} ${s.name}: GIVEN ${s.given} WHEN ${s.when} THEN ${s.then}`).join("\n")}`)
        .join("\n");
    this.setTopic("Spec review", "spec");
    if (qa && spec.specified().length) {
      await this.turn(
        qa,
        "review",
        `${skill}\n\nDrafted requirements:\n${drafted()}\n\nYou are the edge-case reviewer (the QABot section of the skill applies to you). Call edge_case for the two or three requirements most likely to break (at most one each). You may add one short say. Then stop.`,
      );
    }
    if (review) {
      await this.turn(
        review,
        "review",
        `${skill}\n\nDrafted requirements:\n${drafted() || "(none were specified)"}\n\nYou are the readiness reviewer (the ReviewBot section of the skill applies to you). Call question for up to three material open questions or unconfirmed capabilities, then call recommend once. Then stop.`,
      );
    }

    spec.write(dir, this.measureOwner());
    const v = await spec.validate(dir);
    const scenarios = spec.specified().reduce((n, r) => n + r.scenarios.length, 0);
    this.announce(
      `${v.openspec.ok ? fmt.green("PASS") : fmt.red("FAIL")} openspec validate ${spec.change} --strict | ${v.gherkin.ok ? fmt.green("PASS") : fmt.red("FAIL")} Gherkin parses: ${v.gherkin.scenarios} scenarios | ${spec.specified().length} requirements, ${scenarios} scenarios, ${spec.questions.length} open questions`,
    );
    if (!v.openspec.ok) this.announce(fmt.grey(v.openspec.output.split("\n").slice(0, 2).join(" ")));
    this.announce(fmt.grey(`Not proven yet: behavior. The scenarios have no step definitions, so nothing runs green until someone builds it. Files: ${relative(ROOT, dir)}`));
    this.emit();
  }

  /** The Ready to build gate. Only people call this (from the channel), never an agent. */
  decideGate(nick: string, value: GateValue, reason: string): string {
    const spec = this.spec;
    const last = this.last;
    if (!spec || !spec.dir || !last) return this.running ? "The spec is not written yet. Wait for the validation line." : "There is no spec to decide on yet.";
    spec.decide(nick, value, reason);
    spec.write(spec.dir, this.measureOwner());
    this.writeRecord(last.task, last.ledger, last.assignments, last.summary, last.dir);
    this.setTopic(`Gate: ${value === "ready" ? "ready to build" : "not ready"} (${nick})`, "done");
    const d = spec.gate.decision!;
    this.announce(`${fmt.bold("Ready to build:")} ${value === "ready" ? fmt.green("READY") : fmt.red("NOT READY")} decided by ${fmt.bold(nick)}. ${d.reason} ${fmt.grey("(recorded in readiness.md)")}`);
    this.learnFromGate(nick, value, d.reason);
    return "OK";
  }

  /** A person overruling the readiness recommendation is the strongest feedback a reviewer gets: keep it. */
  private learnFromGate(nick: string, value: GateValue, reason: string): void {
    const rec = this.spec?.gate.recommendation;
    if (!this.learning || !rec || rec.value === value) return;
    const m = this.cfg.team.find((t) => t.nick === rec.by);
    if (!m) return;
    const text =
      value === "ready"
        ? `Weigh whether a blocker really stops the first slice; ${nick} shipped a spec I called not ready: ${reason}`
        : `Before recommending READY, check for what ${nick} caught: ${reason}`;
    const { lesson, merged } = this.lessonBook.add(m, { text: text.slice(0, 240), source: "gate", task: this.last?.task.title ?? "" });
    this.noteLesson(m.nick, lesson, merged);
    this.announce(`${fmt.purple("LESSON")} for ${fmt.bold(m.nick)}, from ${nick} at the gate: ${lesson.text}`);
  }

  /** Text to publish on the issue: the decision plus the spec, reflecting the current gate. */
  record(): string | undefined {
    const l = this.last;
    return l && this.renderRecord(l.task, l.ledger, l.assignments, l.summary, l.dir);
  }

  /** Spec reviewers: an explicit duty wins, then the role, then a veto holder. */
  private reviewer(duty: "edge-cases" | "readiness", avoid?: TeamAgent): TeamAgent | undefined {
    const role = duty === "edge-cases" ? /qa|quality|test/i : /review/i;
    const pool = this.agents.filter((a) => a !== avoid);
    const vetoes = pool.filter((a) => a.member.veto);
    return (
      this.agents.find((a) => a.member.duty === duty) ??
      pool.find((a) => !a.member.duty && role.test(a.member.role)) ??
      (duty === "readiness" ? vetoes.at(-1) : vetoes.find((a) => a.member.duty !== "readiness")) ??
      (duty === "readiness" ? pool.at(-1) : undefined)
    );
  }

  private measureOwner(): string {
    return this.cfg.team.find((m) => /product/i.test(m.role))?.nick ?? this.cfg.team[0].nick;
  }

  private runDir(task: Task, startedAt: Date): string {
    const slug = task.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "task";
    const stamp = startedAt.toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const dir = join(ROOT, "runs", `${stamp}-${slug}`);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** The seats of this run, with the temperament each one argued with. */
  private runSeats(): RunSeat[] {
    const settings = readSettings();
    return this.cfg.team.map((m) => {
      const name = this.temperaments.get(m.nick.toLowerCase());
      const t = name ? findTemperament(name, settings) : undefined;
      return { nick: m.nick, role: m.role, agent: m.agent, veto: m.veto, temperament: t ? { name: t.name, description: t.description } : null };
    });
  }

  private writeRunInfo(dir: string, task: Task, startedAt: Date): void {
    const info = {
      table: this.table.name,
      squad: { name: this.cfg.squad, label: this.cfg.squads[this.cfg.squad]?.label ?? this.cfg.squad },
      task: { title: task.title, source: task.source },
      startedAt: startedAt.toISOString(),
      model: this.cfg.model ?? null,
      seats: this.runSeats(),
    };
    writeFileSync(join(dir, "run.json"), `${JSON.stringify(info, null, 2)}\n`);
  }

  private static readSeats(dir: string): RunSeat[] {
    try {
      return JSON.parse(readFileSync(join(dir, "run.json"), "utf8")).seats ?? [];
    } catch {
      return [];
    }
  }

  private writeRecord(task: Task, ledger: Ledger, assignments: Assignment[], summary: string, dir: string): string {
    const recordPath = join(dir, "decision.md");
    writeFileSync(recordPath, this.renderRecord(task, ledger, assignments, summary, dir));
    writeFileSync(join(dir, "transcript.jsonl"), this.transcript.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return recordPath;
  }

  private static temperamentLine(seats: RunSeat[]): string[] {
    const on = seats.filter((x) => x.temperament);
    return on.length ? [`Temperaments: ${on.map((x) => `${x.nick} ${x.temperament!.name}`).join(", ")}  `] : [];
  }

  private renderRecord(task: Task, ledger: Ledger, assignments: Assignment[], summary: string, dir: string): string {
    const section = (status: Status) =>
      ledger
        .byStatus(status)
        .map((i) => {
          const c = ledger.counts(i);
          const votes = [...i.votes].map(([w, v]) => `${w}: ${v.choice}`).join(", ");
          return `- **${i.id} ${i.title}** (proposed by ${i.proposer}; ${c.support} for, ${c.object} against${votes ? `; votes: ${votes}` : ""})`;
        })
        .join("\n") || "- none";
    const src = task.source.kind === "issue" ? `[${task.source.repo}#${task.source.number}](${task.source.url})` : "channel request";
    const record = [
      `## roundtable decision: ${task.title}`,
      ``,
      `Source: ${src}  `,
      `Squad: ${this.cfg.team.map((m) => m.nick).join(", ")}  `,
      ...Roundtable.temperamentLine(Roundtable.readSeats(dir)),
      `Minds changed during debate: ${ledger.mindsChanged}`,
      ``,
      `### Summary`,
      summary,
      ``,
      `### MVP (accepted)`,
      section("accepted"),
      ``,
      `### Owners`,
      assignments.map((a) => `- **${a.item} ${a.title}** -> ${a.owner}: ${a.firstStep}`).join("\n") || "- none",
      ``,
      `### Deferred`,
      section("deferred"),
      ``,
      `### Rejected, superseded or withdrawn`,
      [section("rejected"), section("superseded"), section("withdrawn")].filter((s) => s !== "- none").join("\n") || "- none",
      ``,
      ...this.specSection(dir),
      `<sub>Reached by a squad of GitHub Copilot SDK agents debating in IRC. Personas: .github/agents/*.agent.md</sub>`,
    ].join("\n");
    return record;
  }

  private specSection(dir: string): string[] {
    const spec = this.spec;
    if (!spec || spec.dir !== dir) return [];
    const g = spec.gate;
    const v = spec.validation;
    const gate = g.decision
      ? `**${g.decision.value}**, decided by ${g.decision.by}: ${g.decision.reason}`
      : `**pending**, waiting for a person${g.recommendation ? ` (${g.recommendation.by} recommends ${g.recommendation.value}: ${g.recommendation.reasons})` : ""}`;
    return [
      `### Spec: OpenSpec change \`${spec.change}\``,
      ``,
      `Ready to build: ${gate}  `,
      v
        ? `Validation: \`openspec validate --strict\` ${v.openspec.ok ? "passed" : "failed"}; Gherkin ${v.gherkin.ok ? `parses (${v.gherkin.scenarios} scenarios)` : "failed"}. Behavior is not proven yet: no step definitions exist.`
        : `Validation: not run`,
      ``,
      ...spec.requirements.map((r) =>
        r.text
          ? `- **${r.id}** ${r.text} (${r.owner}; scenarios ${r.scenarios.map((s) => `\`${s.id}\`${s.edge ? " edge case" : ""}`).join(", ")})`
          : `- **${r.id}** ${r.title} (${r.owner}): spec pending`,
      ),
      ``,
      ...(spec.questions.length ? [`Open questions:`, ...spec.questions.map((q) => `- ${q.kind === "capability" ? "Unconfirmed capability: " : ""}${q.text} (who can confirm: ${q.confirmer})`), ``] : []),
      `<details><summary>Gherkin feature</summary>`,
      ``,
      "```gherkin",
      spec.feature().trimEnd(),
      "```",
      ``,
      `</details>`,
      ``,
    ];
  }
}
