import { execFile } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AstBuilder, GherkinClassicTokenMatcher, Parser } from "@cucumber/gherkin";
import { IdGenerator } from "@cucumber/messages";
import { ROOT } from "./config.ts";
import type { Ledger } from "./ledger.ts";
import type { Assignment } from "./mediator.ts";

/**
 * Turns an agreed roundtable decision into an OpenSpec change plus a Gherkin feature, following the
 * spec-driven delivery loop: AI drafts requirements and scenarios, people decide at the Ready to build gate.
 * Files are rendered by code from structured tool calls, so their shape is always valid.
 */

export interface Scenario {
  id: string;
  name: string;
  given: string;
  when: string;
  then: string;
  by: string;
  edge: boolean;
}

export interface Requirement {
  id: string;
  story: number;
  item: string;
  title: string;
  owner: string;
  firstStep: string;
  text: string;
  scenarios: Scenario[];
}

export interface OpenQuestion {
  by: string;
  text: string;
  kind: "question" | "capability";
  confirmer: string;
}

export type GateValue = "ready" | "not ready";

export interface Gate {
  recommendation?: { by: string; value: GateValue; reasons: string };
  decision?: { by: string; value: GateValue; reason: string; at: string };
}

export interface Validation {
  openspec: { ok: boolean; output: string };
  gherkin: { ok: boolean; scenarios: number; error?: string };
}

export interface NonGoal {
  item: string;
  title: string;
  status: string;
  why: string;
}

/** Serializable view for the board UI. */
export interface SpecState {
  prefix: string;
  change: string;
  capability: string;
  why: string;
  requirements: Requirement[];
  nonGoals: NonGoal[];
  questions: OpenQuestion[];
  gate: Gate;
  validation?: Validation;
  feature: string;
  files: string[];
  dir?: string;
}

export type SpecResult = { ok: true; text: string } | { ok: false; error: string };

const MODAL = /\b(MUST|SHALL)\b/;
const LEAD = /^\s*(given|when|then|and)\b[:\s]*/i;

export function slugify(s: string, words = 5): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(" ")
      .filter((w) => w && !["a", "an", "the", "and", "or", "of", "to", "for", "with", "where", "that", "can", "we"].includes(w))
      .slice(0, words)
      .join("-") || "task"
  );
}

const oneLine = (s: unknown, n = 400) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const ARTICLE = /^(A|An|The|Both|Two|Three|One|No|All|Any|Each|Every|It|Its|This|That|These|Those|There|Exactly|Only)\b/;
/** Strips a leading Given/When/Then and lowercases a leading article so "Given An open poll" reads "Given an open poll". */
const step = (s: unknown) =>
  oneLine(s)
    .replace(LEAD, "")
    .replace(/[.]+$/, "")
    .replace(ARTICLE, (w) => w.toLowerCase());

export class SpecDraft {
  readonly requirements: Requirement[];
  readonly nonGoals: NonGoal[];
  readonly questions: OpenQuestion[] = [];
  readonly gate: Gate = {};
  validation?: Validation;
  dir?: string;
  readonly change: string;
  readonly capability: string;

  constructor(
    readonly prefix: string,
    readonly taskTitle: string,
    readonly why: string,
    readonly summary: string,
    assignments: Assignment[],
    ledger: Ledger,
  ) {
    this.capability = slugify(taskTitle, 4);
    this.change = `add-${this.capability}`;
    this.requirements = assignments.map((a, i) => ({
      id: `${prefix}-FR-${String(i + 1).padStart(3, "0")}`,
      story: i + 1,
      item: a.item,
      title: a.title,
      owner: a.owner,
      firstStep: a.firstStep,
      text: "",
      scenarios: [],
    }));
    this.nonGoals = [...ledger.items.values()]
      .filter((i) => i.status !== "accepted")
      .map((i) => {
        const last = [...i.args].reverse().find((a) => a.kind === "object" || a.kind === "concede" || a.kind === "vote");
        return { item: i.id, title: i.title, status: i.status, why: last ? `${last.by}: ${oneLine(last.text, 200)}` : "not taken up" };
      });
  }

  /** Finds a requirement by FR id, ledger item id (I4) or story number. */
  find(ref: string): Requirement | undefined {
    const r = String(ref ?? "").trim().toUpperCase();
    return this.requirements.find((q) => q.id.toUpperCase() === r || q.item === r || q.id.toUpperCase().endsWith(r));
  }

  private scenario(req: Requirement, by: string, s: { name: string; given: string; when: string; then: string }, edge: boolean): Scenario | string {
    const sc = { name: oneLine(s.name, 80), given: step(s.given), when: step(s.when), then: step(s.then) };
    if (sc.name.length < 4) return "scenario name is missing";
    for (const k of ["given", "when", "then"] as const) if (sc[k].length < 6) return `scenario "${sc.name}" needs a concrete ${k.toUpperCase()}`;
    return { id: `${this.prefix}-US${req.story}-AS${req.scenarios.length + 1}`, ...sc, by, edge };
  }

  /** Owner drafts the requirement statement and its first scenarios. */
  specify(by: string, ref: string, text: string, scenarios: { name: string; given: string; when: string; then: string }[]): SpecResult {
    const req = this.find(ref);
    if (!req) return { ok: false, error: `unknown requirement ${ref}; yours are ${this.requirements.filter((r) => r.owner === by).map((r) => `${r.item}`).join(", ")}` };
    if (req.owner !== by) return { ok: false, error: `${req.item} is owned by ${req.owner}` };
    const t = oneLine(text, 300);
    if (!MODAL.test(t)) return { ok: false, error: "the requirement must state one rule with MUST or SHALL in capitals, e.g. 'System MUST ...'" };
    if (!scenarios?.length) return { ok: false, error: "add at least one scenario with GIVEN, WHEN and THEN" };
    const before = req.scenarios.filter((s) => s.edge);
    req.scenarios = [];
    for (const s of scenarios.slice(0, 2)) {
      const sc = this.scenario(req, by, s, false);
      if (typeof sc === "string") return { ok: false, error: sc };
      req.scenarios.push(sc);
    }
    for (const e of before) req.scenarios.push({ ...e, id: `${this.prefix}-US${req.story}-AS${req.scenarios.length + 1}` });
    req.text = t;
    return { ok: true, text: `${req.id}: ${t}` };
  }

  /** Anyone (typically QABot) adds an exception or edge-case scenario to an existing requirement. */
  addEdgeCase(by: string, ref: string, s: { name: string; given: string; when: string; then: string }): SpecResult {
    const req = this.find(ref);
    if (!req) return { ok: false, error: `unknown requirement ${ref}` };
    if (req.scenarios.filter((x) => x.edge).length >= 2) return { ok: false, error: `${req.id} already has two edge cases` };
    const sc = this.scenario(req, by, s, true);
    if (typeof sc === "string") return { ok: false, error: sc };
    req.scenarios.push(sc);
    return { ok: true, text: sc.id };
  }

  ask(by: string, text: string, kind: OpenQuestion["kind"], confirmer: string): SpecResult {
    if (this.questions.length >= 6) return { ok: false, error: "enough open questions recorded" };
    const t = oneLine(text, 240);
    if (t.length < 10) return { ok: false, error: "question is too short" };
    this.questions.push({ by, text: t, kind, confirmer: oneLine(confirmer, 60) || "unassigned" });
    return { ok: true, text: t };
  }

  recommend(by: string, value: GateValue, reasons: string): SpecResult {
    this.gate.recommendation = { by, value, reasons: oneLine(reasons, 600) };
    return { ok: true, text: value };
  }

  /** The human gate. Only a person (not an agent) should call this. */
  decide(by: string, value: GateValue, reason: string): void {
    this.gate.decision = { by, value, reason: oneLine(reason, 300) || (value === "ready" ? "Accepted the drafted spec as ready to build." : "Open items must be resolved first."), at: new Date().toISOString() };
  }

  /** Requirements with an agreed statement and at least one scenario; the rest stay out of the delta. */
  specified(): Requirement[] {
    return this.requirements.filter((r) => r.text && r.scenarios.length);
  }

  pending(): Requirement[] {
    return this.requirements.filter((r) => !r.text || !r.scenarios.length);
  }

  proposal(): string {
    const why = `${this.why}\n\nThe squad agreed in #roundtable: ${this.summary || "see the requirements below."}`;
    return [
      `# Proposal: ${this.taskTitle}`,
      ``,
      `## Why`,
      ``,
      why,
      ``,
      `## What Changes`,
      ``,
      ...this.requirements.map((r) => `- ${r.id} ${r.title} (owner: ${r.owner})${r.text ? "" : " — spec pending"}`),
      ``,
      `## Non-goals`,
      ``,
      ...(this.nonGoals.length ? this.nonGoals.map((n) => `- ${n.title} (${n.item}, ${n.status}). ${n.why}`) : ["- None recorded: the squad accepted everything it proposed."]),
      ``,
      `## Approval`,
      ``,
      `Drafted by AI agents in #roundtable. It records no human approval: the Ready to build decision is in readiness.md and is made by a person.`,
      ``,
    ].join("\n");
  }

  spec(): string {
    const reqs = this.specified();
    return [
      `# ${this.taskTitle}`,
      ``,
      `## Purpose`,
      `Requirements and acceptance scenarios agreed by the roundtable squad for: ${this.taskTitle}.`,
      ``,
      `## ADDED Requirements`,
      ``,
      ...reqs.flatMap((r) => [
        `### Requirement: ${r.id} ${r.title}`,
        r.text,
        ``,
        ...r.scenarios.flatMap((s) => [`#### Scenario: ${s.id} ${s.name}`, `- GIVEN ${s.given}`, `- WHEN ${s.when}`, `- THEN ${s.then}`, ``]),
      ]),
    ].join("\n");
  }

  tasks(): string {
    const out = [`# Tasks`, ``];
    this.requirements.forEach((r, i) => {
      const ids = r.scenarios.map((s) => s.id).join(", ");
      out.push(`## ${i + 1}. ${r.id} ${r.title} (${r.owner})`, ``, `- [ ] ${i + 1}.1 ${r.firstStep}`);
      out.push(ids ? `- [ ] ${i + 1}.2 Write step definitions so ${ids} pass` : `- [ ] ${i + 1}.2 Write the requirement and scenarios (spec pending)`, ``);
    });
    out.push(`## ${this.requirements.length + 1}. Gates`, ``, `- [${this.gate.decision ? "x" : " "}] Ready to build decided by a person (readiness.md)`, `- [ ] Plan approved before any code is written`, ``);
    return out.join("\n");
  }

  readiness(measureOwner: string): string {
    const caps = this.questions.filter((q) => q.kind === "capability");
    const qs = this.questions.filter((q) => q.kind === "question");
    const edges = this.requirements.flatMap((r) => r.scenarios.filter((s) => s.edge).map((s) => `${s.id}: given ${s.given}, when ${s.when}, then ${s.then}`));
    const rec = this.gate.recommendation;
    const d = this.gate.decision;
    const missing = [
      ...this.questions.map((q) => `${q.text} (owner: ${q.confirmer}; next action: confirm and record evidence)`),
      ...this.pending().map((r) => `${r.id} has no agreed scenarios yet (owner: ${r.owner}; next action: write them)`),
    ];
    return [
      `# Readiness record`,
      ``,
      `> Drafted by the roundtable agents. \`unconfirmed\` means no person has confirmed it yet: an AI draft is not confirmation.`,
      ``,
      `## Capability confirmation`,
      ``,
      `| Capability we assume exists | Who can confirm it (role) | Evidence or status |`,
      `| --- | --- | --- |`,
      ...(caps.length ? caps.map((c) => `| ${c.text.replace(/\|/g, "/")} | ${c.confirmer} | unconfirmed |`) : [`| None raised by the squad | readiness reviewer | unconfirmed |`]),
      ``,
      `## Open questions`,
      ``,
      ...(qs.length ? qs.map((q) => `- ${q.text} (raised by ${q.by}; who can answer: ${q.confirmer})`) : ["- None raised."]),
      ``,
      `## Edge cases`,
      ``,
      ...(edges.length ? edges.map((e) => `- ${e}`) : ["- None yet: no edge-case scenarios were added."]),
      ``,
      `## Decision`,
      ``,
      `> Ready to build is a human gate. The agents can only recommend.`,
      ``,
      rec ? `Recommendation from ${rec.by}: ${rec.value}. ${rec.reasons}` : `No recommendation from the agents.`,
      ``,
      `**Decision:** ${d ? d.value : "pending (waiting for a person)"}`,
      ``,
      `**Reasons:** ${d ? d.reason : ""}`,
      ``,
      `**Decided by (roles):** ${d ? `${d.by} (human, in #roundtable)` : ""}`,
      ``,
      `**Missing confirmation or data, owner and next action:**`,
      ``,
      ...(missing.length ? missing.map((m) => `- ${m}`) : ["- None recorded."]),
      ``,
      `## Measures`,
      ``,
      `> Never invent a baseline. Unknown values are a collection task, not zero.`,
      ``,
      `| What is counted | Baseline period | Source | Owner | Available by |`,
      `| --- | --- | --- | --- | --- |`,
      `| Clarification round-trips per requirement before build | unknown — owner to provide | Issue and channel history | ${measureOwner} | unknown — owner to provide |`,
      ``,
    ].join("\n");
  }

  feature(): string {
    const reqs = this.specified();
    const lines = [`@${this.prefix}`, `Feature: ${this.taskTitle}`];
    if (this.summary) lines.push(`  ${oneLine(this.summary, 1000)}`);
    for (const r of reqs) {
      for (const s of r.scenarios) {
        lines.push(``, `  @${s.id} @${r.id}${s.edge ? " @edge-case" : ""}`, `  Scenario: ${s.name}`, `    Given ${s.given}`, `    When ${s.when}`, `    Then ${s.then}`);
      }
    }
    return lines.join("\n") + "\n";
  }

  paths(dir: string) {
    const change = join(dir, "openspec", "changes", this.change);
    return {
      proposal: join(change, "proposal.md"),
      spec: join(change, "specs", this.capability, "spec.md"),
      tasks: join(change, "tasks.md"),
      readiness: join(change, "readiness.md"),
      feature: join(dir, "features", `${this.capability}.feature`),
    };
  }

  write(dir: string, measureOwner: string): string[] {
    this.dir = dir;
    const p = this.paths(dir);
    const files: [string, string][] = [
      [p.proposal, this.proposal()],
      [p.spec, this.spec()],
      [p.tasks, this.tasks()],
      [p.readiness, this.readiness(measureOwner)],
      [p.feature, this.feature()],
    ];
    for (const [f, body] of files) {
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, body);
    }
    return files.map(([f]) => f);
  }

  /** Runs the pinned OpenSpec CLI in strict mode and parses the feature with the official Gherkin parser. */
  async validate(dir: string): Promise<Validation> {
    const openspec = await runOpenSpec(dir, this.change);
    let gherkin: Validation["gherkin"];
    try {
      const doc = new Parser(new AstBuilder(IdGenerator.uuid()), new GherkinClassicTokenMatcher()).parse(this.feature());
      const scenarios = doc.feature?.children.filter((c) => c.scenario).length ?? 0;
      gherkin = { ok: scenarios > 0, scenarios, error: scenarios ? undefined : "no scenarios" };
    } catch (err) {
      gherkin = { ok: false, scenarios: 0, error: (err as Error).message.split("\n")[0] };
    }
    this.validation = { openspec, gherkin };
    return this.validation;
  }

  state(): SpecState {
    return {
      prefix: this.prefix,
      change: this.change,
      capability: this.capability,
      why: this.why,
      requirements: this.requirements,
      nonGoals: this.nonGoals,
      questions: this.questions,
      gate: this.gate,
      validation: this.validation,
      feature: this.feature(),
      files: this.dir ? Object.values(this.paths(this.dir)) : [],
      dir: this.dir,
    };
  }
}

function runOpenSpec(cwd: string, change: string): Promise<Validation["openspec"]> {
  const bin = join(ROOT, "node_modules", "@fission-ai", "openspec", "bin", "openspec.js");
  if (!existsSync(bin)) return Promise.resolve({ ok: false, output: "OpenSpec CLI is not installed (run npm install)" });
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [bin, "validate", change, "--type", "change", "--strict", "--no-interactive"],
      { cwd, timeout: 60_000, env: { ...process.env, NO_COLOR: "1", OPENSPEC_TELEMETRY: "0" } },
      (err, stdout, stderr) => {
        const output = `${stdout}\n${stderr}`.replace(/\x1b\[[0-9;]*m/g, "").trim();
        resolve({ ok: !err, output: output.split("\n").slice(0, 12).join("\n") });
      },
    );
  });
}
