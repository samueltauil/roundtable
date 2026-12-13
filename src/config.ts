import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { readSettings } from "./settings.ts";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export interface MemberConfig {
  agent: string;
  nick: string;
  role: string;
  veto: boolean;
  /** Spec-phase duty: who adds edge cases and who recommends Ready to build. Guessed from the role when unset. */
  duty?: "edge-cases" | "readiness";
  /** Avatar label and color for UIs. */
  short?: string;
  color?: string;
  /** Squad-specific behavior layered on top of the shared .agent.md profile (for example "fights for simplicity"). */
  brief?: string;
  /** Path (relative to the roundtable root) of a profile outside .github/agents, for example one fetched from another repo. */
  profile?: string;
}

/** Set on a squad Copilot designed here: it lives only on this machine until it's shared. */
export interface LocalSquadSource {
  /** ROOT-relative folder holding the squad as a plugin (plugin.json, roundtable.json, agents/). */
  dir: string;
  createdAt: string;
  /** What was asked for, and by whom. */
  request?: string;
  requestedBy?: string;
  /** The pull request that proposed it to a marketplace. */
  contribution?: { repo: string; url: string; number: number; branch: string; at: string };
}

/** A named squad. Pick one per task with !squad, ROUNDTABLE_SQUAD or the web client. */
export interface SquadConfig {
  label: string;
  description?: string;
  /** Set when the squad came from another repository's custom agents, or from a marketplace plugin. */
  source?: { repo?: string; dir?: string; squadFile?: boolean; plugin?: string; version?: string; catalogVersion?: string; local?: LocalSquadSource };
  /** Skills the whole squad shares (ROOT-relative SKILL.md paths), e.g. the skills packaged with a plugin. */
  skills?: string[];
  team: MemberConfig[];
}

export interface Config {
  irc: { host: string; port: number; tls: boolean; channel: string; nickSuffix: string; password?: string; sasl?: { account: string; password: string } };
  debate: {
    maxRounds: number;
    maxItems: number;
    actionsPerTurn: number;
    turnTimeoutSeconds: number;
    typingDelay: boolean;
    /** Seats review their positions against new counter-arguments between rounds (default on). */
    reflect?: boolean;
    /** Agents keep lessons across runs, from their own retro and from the human gate (default on). */
    learn?: boolean;
  };
  model: string | null;
  mediator: { agent: string; nick: string };
  /**
   * Seat defaults for the persona library in .github/agents. They fill seats in repository squads, can be
   * named in seating plans, and are reused by the squad designer. Squads themselves come from marketplaces.
   */
  personas: MemberConfig[];
  /** Active squad: plugin@marketplace for a marketplace squad, owner/repo for a repository squad. */
  squad: string;
  /** Installed squads (cached in .roundtable/squads.json), keyed by plugin@marketplace, owner/repo or a designed name. */
  squads: Record<string, SquadConfig>;
  /** Marketplaces offered by default (pinned): owner/repo[#ref] or a local folder with .github/plugin/marketplace.json. */
  marketplaces?: string[];
  /** The active squad's members (resolved from squads; empty until the default squad is installed). */
  team: MemberConfig[];
}

export const CONFIG_PATH = join(ROOT, "roundtable.config.json");
/** Installed squads: from marketplaces, repositories and the squad designer (cache, not committed). */
export const REPO_SQUADS_PATH = join(ROOT, ".roundtable", "squads.json");

const profilePath = (m: MemberConfig) => (m.profile ? join(ROOT, m.profile) : join(ROOT, ".github", "agents", `${m.agent}.agent.md`));

/** Switches the active squad. Throws if it doesn't exist or uses a missing agent profile. */
export function selectSquad(cfg: Config, name: string): Config {
  const squad = cfg.squads[name];
  if (!squad) throw new Error(`unknown squad "${name}"; squads: ${Object.keys(cfg.squads).join(", ")}`);
  if (squad.team.length < 2) throw new Error(`squad "${name}" needs at least 2 members`);
  for (const m of squad.team) {
    if (!existsSync(profilePath(m))) throw new Error(`squad "${name}": missing agent profile ${m.profile ?? `${m.agent}.agent.md`}`);
  }
  return { ...cfg, squad: name, team: squad.team };
}

export function loadConfig(): Config {
  const cfg = JSON.parse(readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, "")) as Config;
  cfg.personas ??= [];
  cfg.squads = {};
  if (existsSync(REPO_SQUADS_PATH)) {
    try {
      Object.assign(cfg.squads, JSON.parse(readFileSync(REPO_SQUADS_PATH, "utf8")));
    } catch {
      // a broken cache only loses installed squads; they can be installed again
    }
  }
  // Settings saved from the web client sit between the config file and environment variables.
  const saved = readSettings();
  Object.assign(cfg.irc, saved.irc ?? {});
  Object.assign(cfg.debate, saved.debate ?? {});
  if (saved.model) cfg.model = saved.model;
  const env = process.env;
  if (env.IRC_HOST) cfg.irc.host = env.IRC_HOST;
  if (env.IRC_PORT) cfg.irc.port = Number(env.IRC_PORT);
  if (env.IRC_TLS) cfg.irc.tls = env.IRC_TLS === "1" || env.IRC_TLS === "true";
  if (env.IRC_CHANNEL) cfg.irc.channel = env.IRC_CHANNEL;
  if (env.IRC_NICK_SUFFIX) cfg.irc.nickSuffix = env.IRC_NICK_SUFFIX;
  if (env.IRC_PASSWORD) cfg.irc.password = env.IRC_PASSWORD;
  if (env.ROUNDTABLE_MODEL) cfg.model = env.ROUNDTABLE_MODEL;
  if (env.ROUNDTABLE_MAX_ROUNDS) cfg.debate.maxRounds = Number(env.ROUNDTABLE_MAX_ROUNDS);
  if (env.ROUNDTABLE_TYPING) cfg.debate.typingDelay = env.ROUNDTABLE_TYPING !== "0";
  if (env.ROUNDTABLE_REFLECT) cfg.debate.reflect = env.ROUNDTABLE_REFLECT !== "0";
  if (env.ROUNDTABLE_LEARN) cfg.debate.learn = env.ROUNDTABLE_LEARN !== "0";
  cfg.squad = env.ROUNDTABLE_SQUAD ?? cfg.squad;
  // The default squad may not be installed yet (main.ts installs it on start); seat nobody until then.
  if (!cfg.squads[cfg.squad]) return { ...cfg, team: [] };
  try {
    return selectSquad(cfg, cfg.squad);
  } catch {
    return { ...cfg, team: [] };
  }
}

/** The library persona with this agent name, as a seat. */
export function persona(cfg: Config, agent: string): MemberConfig | undefined {
  const p = cfg.personas.find((m) => m.agent === agent);
  return p && { ...p };
}

export interface MarkdownDoc {
  meta: Record<string, unknown>;
  body: string;
}

export function readMarkdown(path: string): MarkdownDoc {
  const raw = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: raw.trim() };
  return { meta: (YAML.parse(m[1]) ?? {}) as Record<string, unknown>, body: m[2].trim() };
}

/** Loads the same customization files Copilot CLI, VS Code and the cloud agent use. */
export function loadAgent(name: string, profile?: string): MarkdownDoc & { model?: string } {
  const path = profile ? join(ROOT, profile) : join(ROOT, ".github", "agents", `${name}.agent.md`);
  if (!existsSync(path)) throw new Error(`missing agent profile ${path}`);
  const doc = readMarkdown(path);
  return { ...doc, model: typeof doc.meta.model === "string" ? doc.meta.model : undefined };
}

export function loadSkill(name: string): string {
  return readMarkdown(join(ROOT, ".github", "skills", name, "SKILL.md")).body;
}

/**
 * The squad's shared skills as one prompt section. Each skill keeps its name and description, and its
 * body is trimmed so a large skill pack can't crowd out the persona and the debate protocol.
 */
export function loadTeamSkills(paths: string[] | undefined, perSkill = 1500, total = 5000): string {
  let out = "";
  for (const p of paths ?? []) {
    const abs = join(ROOT, p);
    if (!existsSync(abs)) continue;
    const doc = readMarkdown(abs);
    const name = String(doc.meta.name ?? p.split("/").at(-2) ?? "skill");
    const body = doc.body.length > perSkill ? `${doc.body.slice(0, perSkill)}\n(trimmed)` : doc.body;
    const part = `\n\n### Skill: ${name}${doc.meta.description ? `\n${String(doc.meta.description)}` : ""}\n${body}`;
    if (out.length + part.length > total) break;
    out += part;
  }
  return out ? `\n\n## Squad skills\nYour squad ships these skills. Apply them where they bear on the task, and cite them by name when you do.${out}` : "";
}

export function loadTeamInstructions(): string {
  return readFileSync(join(ROOT, ".github", "copilot-instructions.md"), "utf8").trim();
}
