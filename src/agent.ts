import { CopilotClient, defineTool, approveAll, type Tool } from "@microsoft/copilot-sdk";
import type { Config, MemberConfig } from "./config.ts";
import { temperamentPrompt } from "./settings.ts";
import { ROOT, loadAgent, loadSkill, loadTeamInstructions, loadTeamSkills } from "./config.ts";
import type { ChannelBot } from "./irc/bot.ts";
import { fmt } from "./irc/bot.ts";
import type { Item, Ledger, LedgerResult, Status, VoteChoice } from "./ledger.ts";
import type { Lesson, LessonBook } from "./lessons.ts";
import type { SpecDraft, SpecResult } from "./spec.ts";
import type { Transcript } from "./transcript.ts";
import { addressedSay, resolveNick } from "./dialogue.ts";

export type Phase = "opening" | "debate" | "reply" | "reflect" | "vote" | "commit" | "spec" | "review" | "retro";
type Session = Awaited<ReturnType<CopilotClient["createSession"]>>;

/** Collapses whitespace and trims to `n` chars, preferring to cut at a sentence boundary. */
export function clamp(s: unknown, n = 300): string {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > n * 0.5 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}...`;
}

export function systemPrompt(nick: string, role: string, agentBody: string, extra: string, roster: string): Record<string, unknown> {
  return {
    mode: "customize",
    sections: {
      identity: {
        action: "replace",
        content: `You are ${nick}, the ${role} in an AI software squad that collaborates in the IRC channel #roundtable.\n\n${agentBody}`,
      },
      tone: { action: "replace", content: loadTeamInstructions() },
      code_change_rules: { action: "remove" },
      environment_context: { action: "remove" },
    },
    content: `${extra}\n\n# Your teammates\n${roster}\n\n# Channel mechanics\nYou communicate ONLY by calling tools. Plain-text replies are invisible to everyone, so never answer in plain text. Item ids look like I1, I2. Keep every text argument to one or two short sentences.`,
  };
}

interface TurnState {
  phase: Phase;
  actions: number;
  proposals: number;
}

/** A debating squad member: one independent Copilot SDK session plus one IRC connection. */
export class TeamAgent {
  private session?: Session;
  private state: TurnState = { phase: "opening", actions: 0, proposals: 0 };
  /** The OpenSpec draft the squad writes after the decision; set by the roundtable before the spec phase. */
  spec?: SpecDraft;
  /** Set on the one member who reviews readiness in the spec phase. */
  canRecommend = false;
  /** Where this agent keeps what it learns across runs; undefined turns learning off. */
  lessons?: LessonBook;
  /** The catalog temperament attached to this seat at this table, if any. */
  temperament?: string;
  /** The task being debated, for labeling lessons. */
  taskTitle = "";
  /** Called when the agent keeps a lesson during the retro. */
  onLesson: (nick: string, lesson: Lesson, merged: boolean) => void = () => undefined;
  readonly nick: string;

  constructor(
    readonly member: MemberConfig,
    readonly bot: ChannelBot,
    private readonly cfg: Config,
    private readonly roster: string,
    private readonly onStatusChange: (item: Item, from: Status, by: string) => void,
    private readonly onAction: () => void = () => undefined,
  ) {
    this.nick = member.nick;
  }

  async start(client: CopilotClient, ledger: Ledger, transcript: Transcript): Promise<void> {
    const profile = loadAgent(this.member.agent, this.member.profile);
    // Repository agents can be long review checklists; keep the start, which carries the persona.
    if (profile.body.length > 6000) profile.body = `${profile.body.slice(0, 6000)}\n\n(Profile trimmed for the debate.)`;
    const protocol = loadSkill("debate-protocol");
    const veto = this.member.veto
      ? "\n\nYou hold a VETO: you may set blocking=true on an objection. Use it rarely."
      : "\n\nYou do not hold a veto; never set blocking=true.";
    const brief = this.member.brief ? `\n\nIn this squad, the person who formed the squad asked you to: ${this.member.brief}` : "";
    // Read on every start, so a temperament attached in the web client or with !temper applies from the next debate.
    const temperament = temperamentPrompt(this.temperament);
    const learned = this.lessons?.prompt(this.member) ?? "";
    const skills = loadTeamSkills(this.cfg.squads[this.cfg.squad]?.skills);
    this.session = await client.createSession({
      clientName: "roundtable",
      model: profile.model ?? this.cfg.model ?? undefined,
      workingDirectory: ROOT,
      systemMessage: systemPrompt(this.nick, this.member.role, profile.body, protocol + veto + brief + temperament + skills + learned, this.roster) as never,
      tools: { availableTools: ["custom:*"], definitions: this.tools(ledger, transcript) },
      permissions: { onRequest: approveAll },
    });
  }

  private budget(kind: "action" | "proposal"): string | undefined {
    const caps: Partial<Record<Phase, number>> = { spec: 5, review: 5, reflect: 3, retro: 1, reply: 2 };
    const max = caps[this.state.phase] ?? this.cfg.debate.actionsPerTurn;
    if (this.state.actions >= max) return `Turn budget of ${max} actions used. Stop calling tools now.`;
    if (kind === "proposal") {
      const maxProposals = this.state.phase === "opening" ? 2 : this.state.phase === "reply" ? 0 : 1;
      if (this.state.proposals >= maxProposals) return `You may propose at most ${maxProposals} item(s) this turn.`;
    }
    return undefined;
  }

  private allowed(tool: string): string | undefined {
    if (!this.session) return "the table closed; stop calling tools";
    const byPhase: Record<Phase, string[]> = {
      opening: ["say", "propose", "support", "object", "concede", "pass"],
      debate: ["say", "propose", "support", "object", "concede", "pass"],
      reply: ["say", "support", "object", "concede", "pass"],
      reflect: ["reflect", "pass"],
      vote: ["vote", "say", "pass"],
      commit: ["say", "pass"],
      spec: ["specify", "say", "pass"],
      review: ["edge_case", "question", "recommend", "say", "pass"],
      retro: ["learn", "pass"],
    };
    return byPhase[this.state.phase].includes(tool) ? undefined : `${tool} is not allowed in the ${this.state.phase} phase`;
  }

  /** Posts a line; addressed lines start with "Nick: ", which IRC clients highlight for that nick. */
  private post(text: string, transcript: Transcript, to?: string): void {
    if (!this.session) return; // stopped: the table closed
    const line = to ? `${to}: ${text}` : text;
    transcript.add(this.nick, line, "agent", to);
    void this.bot.say(line);
  }

  /** The teammate or person a reply_to names, if they are at the table or spoke in the channel. */
  private addressee(raw: unknown, transcript: Transcript): string | undefined {
    const known = [...this.cfg.team.map((m) => m.nick), this.cfg.mediator.nick, ...transcript.lines.filter((l) => l.kind === "human").map((l) => l.nick)];
    const to = resolveNick(raw, known);
    return to === this.nick ? undefined : to;
  }

  private apply(ledger: Ledger, transcript: Transcript, tool: string, render: (item: Item) => string, act: () => LedgerResult, to?: unknown): string {
    const denied = this.allowed(tool) ?? this.budget(tool === "propose" ? "proposal" : "action");
    if (denied) return `REJECTED: ${denied}`;
    const before = new Map([...ledger.items.values()].map((i) => [i.id, i.status]));
    const r = act();
    if (!r.ok) return `REJECTED: ${r.error}`;
    this.state.actions++;
    if (tool === "propose") this.state.proposals++;
    this.post(render(r.item), transcript, this.addressee(to, transcript));
    for (const item of ledger.items.values()) {
      const from = before.get(item.id);
      if (from && from !== item.status) this.onStatusChange(item, from, this.nick);
    }
    this.onAction();
    return `OK${r.note ? ` (${r.note})` : ""}. Ledger now:\n${ledger.snapshot()}`;
  }

  private specTool(tool: string, transcript: Transcript, act: (spec: SpecDraft) => SpecResult, render: (text: string) => string | string[]): string {
    const denied = this.allowed(tool) ?? this.budget("action");
    if (denied) return `REJECTED: ${denied}`;
    if (!this.spec) return "REJECTED: there is no spec draft yet";
    const r = act(this.spec);
    if (!r.ok) return `REJECTED: ${r.error}. Fix it and call ${tool} again.`;
    this.state.actions++;
    for (const line of [render(r.text)].flat()) this.post(line, transcript);
    this.onAction();
    return "OK";
  }

  private tools(ledger: Ledger, transcript: Transcript): Tool<any>[] {
    const me = this.nick;
    const itemParam = { type: "string", description: "Ledger item id, e.g. I2" };
    const reasonParam = { type: "string", description: "One short sentence from your specialty" };
    const replyParam = {
      type: "string",
      description: "Optional nick of the teammate or person whose point you are answering; your line is addressed to them ('QABot: ...')",
    };
    const scenarioProps = {
      name: { type: "string", description: "Short behavior name, e.g. 'Stale save is refused'" },
      given: { type: "string", description: "Concrete starting state with fictional example data" },
      when: { type: "string", description: "The one action or event" },
      then: { type: "string", description: "The observable outcome a test can check" },
    };
    const sayScenario = (s: { name: string; given: string; when: string; then: string }) =>
      `"${clamp(s.name, 60)}": ${fmt.bold("GIVEN")} ${clamp(s.given, 120)} ${fmt.bold("WHEN")} ${clamp(s.when, 120)} ${fmt.bold("THEN")} ${clamp(s.then, 120)}`;
    return [
      defineTool("specify", {
        description:
          "Write the OpenSpec requirement for an item you own: one rule using MUST or SHALL, plus one or two GIVEN/WHEN/THEN scenarios. Calling it again replaces your earlier draft.",
        parameters: {
          type: "object",
          properties: {
            item: { type: "string", description: "Your item id (I4) or requirement id (001-FR-002)" },
            requirement: { type: "string", description: "One sentence: 'System MUST ...' or 'System SHALL ...'" },
            scenarios: { type: "array", minItems: 1, maxItems: 2, items: { type: "object", properties: scenarioProps, required: ["name", "given", "when", "then"] } },
          },
          required: ["item", "requirement", "scenarios"],
        },
        skipPermission: true,
        handler: ({ item, requirement, scenarios }: { item: string; requirement: string; scenarios: { name: string; given: string; when: string; then: string }[] }) =>
          this.specTool(
            "specify",
            transcript,
            (s) => s.specify(me, item, requirement, scenarios),
            (text) => {
              const req = this.spec!.find(item)!;
              return [
                `${fmt.blue("SPEC")} ${fmt.bold(req.id)} ${fmt.grey(`(${req.item})`)}: ${text.replace(/^\S+: /, "").replace(/\b(MUST|SHALL)\b/, (m) => fmt.bold(m))}`,
                ...req.scenarios.filter((x) => !x.edge).map((sc) => `${fmt.purple("SCENARIO")} ${fmt.bold(sc.id)} ${sayScenario(sc)}`),
              ];
            },
          ),
      }),
      defineTool("edge_case", {
        description: "Add one exception or edge-case scenario (empty, conflicting, unexpected or failing input) to a teammate's requirement.",
        parameters: {
          type: "object",
          properties: { requirement: { type: "string", description: "Requirement id (001-FR-002) or item id (I4)" }, ...scenarioProps },
          required: ["requirement", "name", "given", "when", "then"],
        },
        skipPermission: true,
        handler: (a: { requirement: string; name: string; given: string; when: string; then: string }) =>
          this.specTool(
            "edge_case",
            transcript,
            (s) => s.addEdgeCase(me, a.requirement, a),
            (id) => `${fmt.orange("EDGE CASE")} ${fmt.bold(id)} ${sayScenario(a)}`,
          ),
      }),
      defineTool("question", {
        description:
          "Record an open question, or an assumed capability (a field, API, queue, service or data source) that a named person must confirm before anyone builds.",
        parameters: {
          type: "object",
          properties: {
            text: { type: "string", description: "The question or the assumed capability, one sentence" },
            kind: { type: "string", enum: ["question", "capability"] },
            who_can_confirm: { type: "string", description: "Role or teammate who can answer or confirm it" },
          },
          required: ["text", "kind", "who_can_confirm"],
        },
        skipPermission: true,
        handler: ({ text, kind, who_can_confirm }: { text: string; kind: "question" | "capability"; who_can_confirm: string }) =>
          this.specTool(
            "question",
            transcript,
            (s) => s.ask(me, text, kind, who_can_confirm),
            (t) => `${fmt.orange(kind === "capability" ? "UNCONFIRMED" : "QUESTION")} ${t} ${fmt.grey(`(who can confirm: ${clamp(who_can_confirm, 40)})`)}`,
          ),
      }),
      defineTool("recommend", {
        description: "Readiness reviewer only: recommend whether the spec is ready to build. A person makes the final call; you only recommend.",
        parameters: {
          type: "object",
          properties: { decision: { type: "string", enum: ["ready", "not ready"] }, reasons: { type: "string", description: "Name the blockers, or why it is safe" } },
          required: ["decision", "reasons"],
        },
        skipPermission: true,
        handler: ({ decision, reasons }: { decision: "ready" | "not ready"; reasons: string }) => {
          if (!this.canRecommend) return "REJECTED: only the readiness reviewer recommends on the Ready to build gate";
          return this.specTool(
            "recommend",
            transcript,
            (s) => s.recommend(me, decision, reasons),
            (v) => `${fmt.bold("GATE")} I recommend ${v === "ready" ? fmt.green("READY TO BUILD") : fmt.red("NOT READY")}: ${clamp(reasons, 600)} ${fmt.grey("(a person decides: !ready or !notready <reason>)")}`,
          );
        },
      }),
      defineTool("say", {
        description: "Say one short line in the channel. Use reply_to to ask a teammate a question or answer someone; their nick is added for you.",
        parameters: { type: "object", properties: { text: { type: "string" }, reply_to: replyParam }, required: ["text"] },
        skipPermission: true,
        handler: ({ text, reply_to }: { text: string; reply_to?: string }) => {
          const denied = this.allowed("say") ?? this.budget("action");
          if (denied) return `REJECTED: ${denied}`;
          this.state.actions++;
          const line = addressedSay(clamp(text), ledger.members, me, this.addressee(reply_to, transcript));
          this.post(line.text, transcript, line.to);
          return "OK";
        },
      }),
      defineTool("propose", {
        description: "Put a new scope item on the ledger. Use `replaces` to offer a smaller alternative to an existing item.",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "Short scope item title, at most 8 words" },
            reason: reasonParam,
            replaces: { type: "string", description: "Optional id of the item this replaces" },
            reply_to: replyParam,
          },
          required: ["title", "reason"],
        },
        skipPermission: true,
        handler: ({ title, reason, replaces, reply_to }: { title: string; reason: string; replaces?: string; reply_to?: string }) =>
          this.apply(
            ledger,
            transcript,
            "propose",
            (i) =>
              `${fmt.blue("PROPOSE")} ${fmt.bold(i.id)} "${i.title}"${i.replaces ? ` ${fmt.grey(`(instead of ${i.replaces})`)}` : ""}: ${clamp(reason)}`,
            () => ledger.propose(me, clamp(title, 80), clamp(reason), replaces || undefined),
            reply_to,
          ),
      }),
      defineTool("support", {
        description: "Back a ledger item with a new reason.",
        parameters: { type: "object", properties: { item: itemParam, reason: reasonParam, reply_to: replyParam }, required: ["item", "reason"] },
        skipPermission: true,
        handler: ({ item, reason, reply_to }: { item: string; reason: string; reply_to?: string }) =>
          this.apply(
            ledger,
            transcript,
            "support",
            (i) => `${fmt.green("+1")} ${fmt.bold(i.id)}: ${clamp(reason)}`,
            () => ledger.support(me, item, clamp(reason)),
            reply_to,
          ),
      }),
      defineTool("object", {
        description: "Oppose a ledger item with a new reason. Veto holders may set blocking=true.",
        parameters: {
          type: "object",
          properties: { item: itemParam, reason: reasonParam, blocking: { type: "boolean", description: "Veto holders only" }, reply_to: replyParam },
          required: ["item", "reason"],
        },
        skipPermission: true,
        handler: ({ item, reason, blocking, reply_to }: { item: string; reason: string; blocking?: boolean; reply_to?: string }) =>
          this.apply(
            ledger,
            transcript,
            "object",
            (i) => `${blocking ? fmt.red("BLOCK") : fmt.red("-1")} ${fmt.bold(i.id)}: ${clamp(reason)}`,
            () => ledger.object(me, item, clamp(reason), Boolean(blocking)),
            reply_to,
          ),
      }),
      defineTool("concede", {
        description: "Withdraw your objection because a teammate convinced you. If it is your own proposal, this withdraws the item.",
        parameters: {
          type: "object",
          properties: { item: itemParam, reason: reasonParam, convinced_by: { type: "string", description: "Nick of the teammate who convinced you" } },
          required: ["item", "reason"],
        },
        skipPermission: true,
        handler: ({ item, reason, convinced_by }: { item: string; reason: string; convinced_by?: string }) =>
          this.apply(
            ledger,
            transcript,
            "concede",
            (i) =>
              `${fmt.orange("CONCEDE")} ${fmt.bold(i.id)}${this.addressee(convinced_by, transcript) ? " (fair point)" : convinced_by ? ` (fair point, ${clamp(convinced_by, 30)})` : ""}: ${clamp(reason)}`,
            () => ledger.concede(me, item, clamp(reason)),
            convinced_by,
          ),
      }),
      defineTool("vote", {
        description: "Final ballot on a contested item during the vote phase.",
        parameters: {
          type: "object",
          properties: { item: itemParam, choice: { type: "string", enum: ["in", "out", "defer"] }, reason: reasonParam },
          required: ["item", "choice", "reason"],
        },
        skipPermission: true,
        handler: ({ item, choice, reason }: { item: string; choice: VoteChoice; reason: string }) => {
          const denied = this.allowed("vote");
          if (denied) return `REJECTED: ${denied}`;
          const r = ledger.vote(me, item, choice, clamp(reason));
          if (!r.ok) return `REJECTED: ${r.error}`;
          this.post(`${fmt.purple("VOTE")} ${fmt.bold(r.item.id)} ${fmt.bold(choice.toUpperCase())}: ${clamp(reason)}`, transcript);
          this.onAction();
          return "OK";
        },
      }),
      defineTool("reflect", {
        description:
          "Reflection: review one of your positions against a new point a teammate made. hold keeps your stance (say why their point doesn't change it), switch flips your stance, concede withdraws your objection or your own proposal.",
        parameters: {
          type: "object",
          properties: {
            item: itemParam,
            verdict: { type: "string", enum: ["hold", "switch", "concede"] },
            heard: { type: "string", description: "The strongest new point you weighed, in your own words, one short sentence" },
            from: { type: "string", description: "Nick of the teammate who made that point" },
            reason: { type: "string", description: "Why you hold, or what changed your mind, one short sentence" },
          },
          required: ["item", "verdict", "heard", "reason"],
        },
        skipPermission: true,
        handler: ({ item, verdict, heard, from, reason }: { item: string; verdict: "hold" | "switch" | "concede"; heard: string; from?: string; reason: string }) => {
          const learned = { text: clamp(heard, 200), from: from ? clamp(from, 30) : undefined };
          const credit = `${fmt.grey(`(weighed ${learned.from ? `${learned.from}'s point` : "the point"}: ${learned.text})`)}`;
          if (verdict === "hold")
            return this.apply(ledger, transcript, "reflect", (i) => `${fmt.grey("HOLD")} ${fmt.bold(i.id)}: ${clamp(reason)} ${credit}`, () => ledger.hold(me, item, clamp(reason), learned), learned.from);
          if (verdict === "concede")
            return this.apply(ledger, transcript, "reflect", (i) => `${fmt.orange("RETHINK")} ${fmt.bold(i.id)} ${fmt.bold("CONCEDE")}: ${clamp(reason)} ${credit}`, () =>
              ledger.concede(me, item, clamp(reason), learned),
              learned.from,
            );
          const pos = ledger.items.get(item.trim().toUpperCase())?.positions.get(me);
          if (!pos) return `REJECTED: you have no stance on ${item} to switch; use hold or concede`;
          const to = pos.stance === "support" ? "object" : "support";
          return this.apply(ledger, transcript, "reflect", (i) => `${fmt.orange("RETHINK")} ${fmt.bold(i.id)} ${fmt.bold(to === "support" ? "FOR" : "AGAINST")}: ${clamp(reason)} ${credit}`, () =>
            to === "support" ? ledger.support(me, item, clamp(reason), learned) : ledger.object(me, item, clamp(reason), false, learned),
            learned.from,
          );
        },
      }),
      defineTool("learn", {
        description:
          "Retro: keep ONE lesson for your future debates, a reusable rule about how you argue or what you check, learned from this run. Not a fact about this task.",
        parameters: {
          type: "object",
          properties: {
            lesson: { type: "string", description: "One imperative sentence, e.g. 'Ask who maintains a blocklist before backing one.'" },
            because: { type: "string", description: "What in this run taught it, one short sentence" },
          },
          required: ["lesson", "because"],
        },
        skipPermission: true,
        handler: ({ lesson, because }: { lesson: string; because: string }) => {
          const denied = this.allowed("learn") ?? this.budget("action");
          if (denied) return `REJECTED: ${denied}`;
          if (!this.lessons) return "REJECTED: learning is turned off";
          const text = clamp(lesson, 200);
          if (text.length < 20) return "REJECTED: write a full sentence";
          if (/\bI\d+\b|\d{3}-(FR|US)/.test(text)) return "REJECTED: make it a reusable rule; item and requirement ids won't mean anything next time";
          const { lesson: kept, merged } = this.lessons.add(this.member, { text, source: "retro", task: this.taskTitle });
          this.state.actions++;
          this.post(`${fmt.purple("LESSON")} ${kept.text} ${fmt.grey(`(${merged ? `confirmed again, seen ${kept.seen} times` : clamp(because, 160)})`)}`, transcript);
          this.onLesson(this.nick, kept, merged);
          this.onAction();
          return "OK";
        },
      }),
      defineTool("pass", {
        description: "End your turn without adding anything.",
        parameters: { type: "object", properties: {} },
        skipPermission: true,
        isTerminal: true,
        handler: () => "OK",
      }),
    ];
  }

  /** Runs one turn. Returns the number of channel actions the agent took. */
  async turn(phase: Phase, prompt: string): Promise<number> {
    if (!this.session) throw new Error(`${this.nick} has not started`);
    this.state = { phase, actions: 0, proposals: 0 };
    try {
      await this.session.sendAndWait({ prompt }, this.cfg.debate.turnTimeoutSeconds * 1000);
    } catch (err) {
      console.error(`[${this.nick}] turn failed: ${(err as Error).message}`);
      // No session means the table closed under this turn; say nothing.
      if (this.session) void this.bot.say("is thinking too long and yields the floor", "action");
    }
    await this.bot.drain();
    return this.state.actions;
  }

  /** Aborts a turn in flight (its late tool calls are refused) and disconnects the session. */
  async stop(): Promise<void> {
    const s = this.session;
    this.session = undefined;
    await s?.abort().catch(() => undefined);
    await s?.disconnect().catch(() => undefined);
  }
}
