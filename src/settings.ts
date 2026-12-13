import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Same root as config.ts; computed here so config.ts can import this module without a cycle.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Settings changed in the web client, kept on this machine only (.roundtable/settings.json, git-ignored).
 * They sit between roundtable.config.json and environment variables: config < settings < env.
 *
 * Temperaments are a local layer on top of a squad's agents. The plugin's .agent.md says who an agent is,
 * the squad's seating plan can add a brief, and a temperament is how the people running this table want
 * that seat to behave here. Nothing is written back into the plugin.
 */
export interface Settings {
  irc?: {
    host?: string;
    port?: number;
    tls?: boolean;
    channel?: string;
    nickSuffix?: string;
    /** Server password (PASS), for private servers and bouncers. */
    password?: string;
    /** Services account MediatorBot logs in to with SASL, so ChanServ can give it ops on an external network. */
    sasl?: { account: string; password: string };
  };
  debate?: { maxRounds?: number; typingDelay?: boolean; reflect?: boolean; learn?: boolean };
  model?: string | null;
  /** Temperament per nick (lowercased): preset names or the person's own lines. */
  traits?: Record<string, string[]>;
}

export const SETTINGS_PATH = join(ROOT, ".roundtable", "settings.json");

export const MAX_TRAITS = 6;
export const MAX_TRAIT_LENGTH = 140;

/** Suggested temperaments. A saved trait that matches a name is expanded to its line in the prompt. */
export const TRAIT_PRESETS: { name: string; line: string }[] = [
  { name: "Curious", line: "You ask \"what happens if...\" about every flow and probe assumptions before agreeing." },
  { name: "Validates", line: "You want evidence, a user quote or a quick test before you accept a claim." },
  { name: "Skeptical", line: "You challenge optimistic estimates and scope that sneaks in." },
  { name: "Pragmatic", line: "You prefer the simplest thing that can ship this week." },
  { name: "Detail-driven", line: "You catch naming, wording and edge-case mistakes others skim past." },
  { name: "Risk-averse", line: "You weigh what can go wrong before what could go right." },
  { name: "Customer-first", line: "You tie every argument to a real user's need." },
  { name: "Data-driven", line: "You ask how success will be measured before agreeing to build." },
  { name: "No late-Friday changes", line: "You object to risky releases or on-call work late in the week, and plan rollouts for early in the week." },
  { name: "Concise", line: "You keep every message to one or two sentences." },
  { name: "Devil's advocate", line: "You argue the other side when the squad agrees too quickly." },
  { name: "Mentor", line: "You explain trade-offs so newcomers can follow." },
];

/** Settings fields that environment variables override, so the UI can show them as locked. */
export const ENV_FIELDS: Record<string, string> = {
  "irc.host": "IRC_HOST",
  "irc.port": "IRC_PORT",
  "irc.tls": "IRC_TLS",
  "irc.channel": "IRC_CHANNEL",
  "irc.nickSuffix": "IRC_NICK_SUFFIX",
  "irc.password": "IRC_PASSWORD",
  "debate.maxRounds": "ROUNDTABLE_MAX_ROUNDS",
  "debate.typingDelay": "ROUNDTABLE_TYPING",
  "debate.reflect": "ROUNDTABLE_REFLECT",
  "debate.learn": "ROUNDTABLE_LEARN",
  model: "ROUNDTABLE_MODEL",
};

/** Fields whose environment variable is set: field -> variable name. */
export function envLocked(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(Object.entries(ENV_FIELDS).filter(([, v]) => env[v] !== undefined && env[v] !== ""));
}

export function readSettings(path = SETTINGS_PATH): Settings {
  if (!existsSync(path)) return {};
  try {
    return sanitize(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
  } catch {
    return {};
  }
}

export function writeSettings(s: Settings, path = SETTINGS_PATH): Settings {
  const clean = sanitize(s);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(clean, null, 2)}\n`);
  return clean;
}

const str = (v: unknown, max = 200): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
const int = (v: unknown, min: number, max: number): number | undefined => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : undefined;
};
/** Drops undefined keys so saved files stay small and readable. */
const compact = <T extends object>(o: T): T | undefined => {
  const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
  return Object.keys(out).length ? out : undefined;
};

export function cleanTrait(t: unknown): string | undefined {
  // One line, no control characters: it ends up in a system prompt.
  return str(typeof t === "string" ? t.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ") : t, MAX_TRAIT_LENGTH);
}

/** Keeps only known fields with sane values. Anything else in the file or a request is ignored. */
export function sanitize(input: unknown): Settings {
  const s = (input && typeof input === "object" ? input : {}) as Record<string, any>;
  const irc = s.irc && typeof s.irc === "object" ? s.irc : {};
  const channel = str(irc.channel, 50);
  const sasl = irc.sasl && typeof irc.sasl === "object" && str(irc.sasl.account, 60) && typeof irc.sasl.password === "string" && irc.sasl.password
    ? { account: str(irc.sasl.account, 60)!, password: String(irc.sasl.password).slice(0, 200) }
    : undefined;
  const debate = s.debate && typeof s.debate === "object" ? s.debate : {};
  const traits: Record<string, string[]> = {};
  if (s.traits && typeof s.traits === "object") {
    for (const [nick, list] of Object.entries(s.traits)) {
      if (!/^[A-Za-z][\w\-[\]\\`^{}|]{0,29}$/.test(nick) || !Array.isArray(list)) continue;
      const clean = [...new Set(list.map(cleanTrait).filter((t): t is string => !!t))].slice(0, MAX_TRAITS);
      if (clean.length) traits[nick.toLowerCase()] = clean;
    }
  }
  return compact({
    irc: compact({
      host: str(irc.host, 255)?.replace(/\s/g, ""),
      port: int(irc.port, 1, 65535),
      tls: bool(irc.tls),
      channel: channel && /^[#&][^\s,\x07]{1,49}$/.test(channel) ? channel : undefined,
      nickSuffix: typeof irc.nickSuffix === "string" && /^[\w\-[\]\\`^{}|]{0,9}$/.test(irc.nickSuffix) && irc.nickSuffix ? irc.nickSuffix : undefined,
      password: typeof irc.password === "string" && irc.password ? irc.password.slice(0, 200) : undefined,
      sasl,
    }),
    debate: compact({
      maxRounds: int(debate.maxRounds, 1, 6),
      typingDelay: bool(debate.typingDelay),
      reflect: bool(debate.reflect),
      learn: bool(debate.learn),
    }),
    model: s.model === null ? undefined : str(s.model, 80),
    traits: Object.keys(traits).length ? traits : undefined,
  }) ?? {};
}

/** Merges a change from the page into the saved settings. Secrets left out are kept; an empty string clears them. */
export function applyChange(cur: Settings, b: Record<string, any>): Settings {
  const next: Settings = { ...cur };
  if (b.irc && typeof b.irc === "object") {
    const irc: Record<string, unknown> = { ...cur.irc };
    for (const k of ["host", "port", "tls", "channel", "nickSuffix"]) if (k in b.irc) irc[k] = b.irc[k] === "" ? undefined : b.irc[k];
    if (typeof b.irc.password === "string") irc.password = b.irc.password || undefined;
    if (b.irc.sasl === null || b.irc.sasl?.account === "") irc.sasl = undefined;
    else if (b.irc.sasl && typeof b.irc.sasl === "object") {
      const account = String(b.irc.sasl.account ?? "").trim();
      const typed = typeof b.irc.sasl.password === "string" && b.irc.sasl.password ? b.irc.sasl.password : undefined;
      const password = typed ?? (cur.irc?.sasl?.account === account ? cur.irc.sasl.password : undefined);
      if (!password) throw new Error(`enter the password for the ${account} account`);
      irc.sasl = { account, password };
    }
    next.irc = irc as Settings["irc"];
  }
  if (b.debate && typeof b.debate === "object") next.debate = { ...cur.debate, ...b.debate };
  if ("model" in b) next.model = b.model || undefined;
  if (b.traits && typeof b.traits === "object") {
    // Nicks are stored lowercased; an empty list removes the seat's temperament.
    const traits = { ...cur.traits };
    for (const [nick, list] of Object.entries(b.traits as Record<string, unknown>)) {
      if (Array.isArray(list) && list.length) traits[nick.toLowerCase()] = list as string[];
      else delete traits[nick.toLowerCase()];
    }
    next.traits = traits;
  }
  return sanitize(next);
}

/** The temperament section of a seat's system prompt, or "" when none is set for this nick. */
export function traitsPrompt(nick: string, settings: Settings = readSettings()): string {
  const list = settings.traits?.[nick.toLowerCase()];
  if (!list?.length) return "";
  const lines = list.map((t) => {
    const p = TRAIT_PRESETS.find((x) => x.name.toLowerCase() === t.toLowerCase());
    return p ? `- ${p.name}: ${p.line}` : `- ${t}`;
  });
  return `\n\n## Temperament at this table\nThe people running this table asked you to argue with this temperament. It shapes how you argue, not your role, your expertise or the debate rules:\n${lines.join("\n")}`;
}
