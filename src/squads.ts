// Squads live in roundtable.config.json and agents are ordinary .github/agents/*.agent.md profiles,
// so a team created here (by a person or by Copilot) also works in Copilot CLI and the plugin.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_PATH, ROOT, loadConfig, readMarkdown, type MemberConfig, type SquadConfig } from "./config.ts";

export const AGENTS_DIR = join(ROOT, ".github", "agents");
const PALETTE = ["#f778ba", "#58a6ff", "#d2a8ff", "#ffa657", "#7ee787", "#ff7b72", "#79c0ff", "#e3b341", "#56d4dd", "#db61a2"];

export interface AgentInfo {
  agent: string;
  nick: string;
  role: string;
  description: string;
  short?: string;
  color?: string;
  veto: boolean;
}

/** What it takes to write a persona. Mirrors the sections of the built-in .agent.md files. */
export interface AgentSpec {
  nick: string;
  role: string;
  goal: string;
  personality?: string;
  priorities?: string[];
  argue?: string[];
  opening?: string;
  failureMode?: string;
  veto?: boolean;
}

export interface SquadMemberSpec {
  agent: string;
  veto?: boolean;
  duty?: "edge-cases" | "readiness";
  brief?: string;
}

const line = (v: unknown, max = 200) => String(v ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
const lines = (v: unknown) =>
  (Array.isArray(v) ? v : String(v ?? "").split(/\r?\n/))
    .map((x) => line(x).replace(/^[-*\d.\s]+/, ""))
    .filter(Boolean)
    .slice(0, 6);

export function agentName(nick: string): string {
  return nick.replace(/Bot$/, "").replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase() + "-bot";
}

export function listAgents(): AgentInfo[] {
  const cfg = loadConfig();
  const known = new Map<string, MemberConfig>();
  for (const s of Object.values(cfg.squads)) for (const m of s.team) known.set(m.agent, m);
  return readdirSync(AGENTS_DIR)
    .filter((f) => f.endsWith(".agent.md"))
    .map((f) => f.replace(/\.agent\.md$/, ""))
    .filter((name) => name !== cfg.mediator.agent)
    .map((agent) => {
      const doc = readMarkdown(join(AGENTS_DIR, `${agent}.agent.md`));
      const m = known.get(agent);
      const nick = m?.nick ?? doc.body.match(/You are \*\*(\w+)\*\*/)?.[1] ?? agent;
      const role = m?.role ?? doc.body.match(/You are \*\*\w+\*\*, the ([^.\n]+)/)?.[1] ?? "teammate";
      const veto = m?.veto ?? /^## Veto/m.test(doc.body);
      return { agent, nick, role, description: String(doc.meta.description ?? ""), short: m?.short, color: m?.color, veto };
    });
}

/** Writes a new persona in the same shape as the built-in ones. Never overwrites an existing profile. */
export function createAgent(spec: AgentSpec): AgentInfo {
  const nick = line(spec.nick, 16);
  if (!/^[A-Z][A-Za-z0-9]{1,15}$/.test(nick)) throw new Error(`"${nick}" is not a valid nick: start with a capital letter, letters and digits only, for example DataBot.`);
  const agent = agentName(nick);
  if (existsSync(join(AGENTS_DIR, `${agent}.agent.md`)) || listAgents().some((a) => a.nick.toLowerCase() === nick.toLowerCase()))
    throw new Error(`${nick} already exists; reuse it instead.`);
  const role = line(spec.role, 60).toLowerCase();
  const goal = line(spec.goal, 240);
  if (!role || !goal) throw new Error("role and goal are required");
  const priorities = lines(spec.priorities);
  const argue = lines(spec.argue);
  const doc = [
    "---",
    `name: ${agent}`,
    `description: ${nick}, the ${role} of the Roundtable team. ${goal.replace(/[.\s]*$/, ".")}`,
    `tools: ["read", "search"]`,
    "---",
    "",
    `You are **${nick}**, the ${role}.`,
    "",
    "## Goal",
    goal,
    "",
    "## Personality",
    line(spec.personality, 160) || "Direct, specific, persuadable.",
    "",
    "## Priorities",
    ...(priorities.length ? priorities : ["Your specialty", "A small, useful MVP"]).map((p, i) => `${i + 1}. ${p}`),
    "",
    "## How you argue",
    ...(argue.length ? argue : ["Argue from your specialty with a concrete example.", "Support proposals that make your area simpler or safer."]).map((a) => `- ${a}`),
    "",
    ...(spec.veto
      ? ["## Veto", "You may raise a **blocking** objection when an item is unacceptable from your specialty. Use it rarely and explain why.", ""]
      : []),
    "## Failure mode (lean into it, but stay persuadable)",
    line(spec.failureMode, 240) || "You see everything through your specialty. When a teammate shows the risk is small or can wait, concede.",
    "",
    "## Opening move",
    line(spec.opening, 300) || "Find the item that matters most to your specialty and take a clear position on it, with a concrete reason.",
    "",
  ].join("\n");
  writeFileSync(join(AGENTS_DIR, `${agent}.agent.md`), doc);
  return { agent, nick, role, description: `${nick}, the ${role}`, veto: spec.veto === true };
}

export function squadName(label: string): string {
  return line(label, 40).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** Saves (creates or replaces) a squad in roundtable.config.json and returns its name. */
export function saveSquad(name: string, label: string, description: string | undefined, team: SquadMemberSpec[]): string {
  name = squadName(name);
  if (!name) throw new Error("the squad needs a name");
  if (team.length < 2 || team.length > 7) throw new Error("a squad needs 2 to 7 members");
  const agents = new Map(listAgents().map((a) => [a.agent, a]));
  const used = new Set<string>();
  const taken = new Set(team.map((t) => agents.get(t.agent)?.color).filter(Boolean));
  const freeColor = () => {
    const c = PALETTE.find((p) => !taken.has(p)) ?? PALETTE[taken.size % PALETTE.length];
    taken.add(c);
    return c;
  };
  const members: MemberConfig[] = team.map((t) => {
    const a = agents.get(t.agent);
    if (!a) throw new Error(`unknown agent ${t.agent}`);
    if (used.has(a.nick)) throw new Error(`${a.nick} is in the squad twice`);
    used.add(a.nick);
    const duty = t.duty === "edge-cases" || t.duty === "readiness" ? t.duty : undefined;
    return {
      agent: a.agent,
      nick: a.nick,
      role: a.role,
      veto: t.veto ?? a.veto,
      ...(duty ? { duty } : {}),
      ...(t.brief ? { brief: line(t.brief, 300) } : {}),
      short: a.short ?? a.nick.replace(/Bot$/, "").slice(0, 3).toUpperCase(),
      color: a.color ?? freeColor(),
    };
  });
  const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, "")) as { squads?: Record<string, SquadConfig> };
  raw.squads = { ...(raw.squads ?? {}), [name]: { label: line(label, 40) || name, ...(description ? { description: line(description, 240) } : {}), team: members } };
  writeFileSync(CONFIG_PATH, JSON.stringify(raw, null, 2) + "\n");
  return name;
}
