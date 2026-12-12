// A repository can bring its own squad: its Copilot custom agents (.github/agents/*.agent.md) take seats
// at the table, optionally arranged by a .github/roundtable.json squad file. Profiles are cached under
// .roundtable/repos/<owner>__<repo>/ and the squad is registered in .roundtable/squads.json.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import YAML from "yaml";
import { ROOT, REPO_SQUADS_PATH, loadConfig, persona, type MemberConfig, type SquadConfig } from "./config.ts";

const run = promisify(execFile);
const AGENT_DIRS = [".github/agents", "agents"];
export const PALETTE = ["#79c0ff", "#56d4dd", "#e3b341", "#ff7b72", "#db61a2", "#a5d6ff", "#7ee787", "#ffa657"];

export interface RepoSquadFile {
  label?: string;
  description?: string;
  seats: { agent: string; veto?: boolean; duty?: "edge-cases" | "readiness"; brief?: string }[];
}

export interface RepoAgent {
  name: string;
  path: string;
  description: string;
  hidden: boolean;
  file: string;
}

export async function gh(path: string): Promise<unknown> {
  const { stdout } = await run("gh", ["api", path], { maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function ghFile(repo: string, path: string): Promise<string | undefined> {
  try {
    const f = (await gh(`repos/${repo}/contents/${path}`)) as { content?: string };
    return f.content ? Buffer.from(f.content, "base64").toString("utf8") : undefined;
  } catch {
    return undefined;
  }
}

export function frontmatter(text: string): Record<string, unknown> {
  const m = text.replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---/);
  try {
    return m ? ((YAML.parse(m[1]) ?? {}) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** "system-net-review" -> SystemNetReview; unique against `taken`. */
export function repoNick(name: string, taken: Set<string>): string {
  let base = name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join("")
    .slice(0, 20);
  if (!/^[A-Z]/.test(base)) base = `Agent${base}`;
  let nick = base;
  for (let i = 2; taken.has(nick.toLowerCase()); i++) nick = `${base.slice(0, 18)}${i}`;
  taken.add(nick.toLowerCase());
  return nick;
}

export function repoRole(name: string): string {
  return name.replace(/[-_]+/g, " ").replace(/\breview$/i, "reviewer").toLowerCase();
}

export const initials = (nick: string) => (nick.match(/[A-Z0-9]/g) ?? [nick[0]]).join("").slice(0, 3) || nick.slice(0, 2).toUpperCase();

/** Fetches a repository's custom agents and registers a squad named after the repo. */
export async function loadRepoSquad(repo: string, pick?: string[]): Promise<{ name: string; squad: SquadConfig; skipped: string[] }> {
  repo = repo.trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$|\/$/g, "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`not a repository: ${repo} (use owner/repo)`);

  let dir = "";
  let listing: { name: string; path: string; type: string }[] = [];
  for (const d of AGENT_DIRS) {
    try {
      listing = ((await gh(`repos/${repo}/contents/${d}`)) as typeof listing).filter((f) => f.type === "file" && f.name.endsWith(".agent.md"));
      if (listing.length) {
        dir = d;
        break;
      }
    } catch (err) {
      const msg = (err as { stderr?: string }).stderr ?? (err as Error).message;
      if (/SAML|403|401/.test(msg)) throw new Error(`can't read ${repo}: ${msg.split("\n")[0].slice(0, 160)}`);
    }
  }
  if (!listing.length) throw new Error(`${repo} has no custom agents in ${AGENT_DIRS.join(" or ")}`);

  const cache = join(ROOT, ".roundtable", "repos", repo.replace("/", "__"));
  mkdirSync(cache, { recursive: true });
  const agents: RepoAgent[] = [];
  for (const f of listing.slice(0, 20)) {
    const text = await ghFile(repo, f.path);
    if (!text) continue;
    const fm = frontmatter(text);
    const name = String(fm.name ?? f.name.replace(/\.agent\.md$/, ""));
    const file = join(cache, f.name);
    writeFileSync(file, text);
    agents.push({ name, path: f.path, description: String(fm.description ?? ""), hidden: fm["disable-model-invocation"] === true, file });
  }

  const squadText = await ghFile(repo, ".github/roundtable.json");
  const squadFile = squadText ? seatingPlan(JSON.parse(squadText) as RepoSquadFile) : undefined;
  const cfg = loadConfig();
  const taken = new Set<string>([cfg.mediator.nick.toLowerCase(), ...cfg.personas.map((m) => m.nick.toLowerCase())]);
  const skipped: string[] = [];
  const color = (i: number) => PALETTE[i % PALETTE.length];
  const fromRepo = (a: RepoAgent, i: number, opts: Partial<MemberConfig> = {}): MemberConfig => {
    const nick = repoNick(a.name, taken);
    const role = repoRole(a.name);
    return {
      agent: a.name,
      profile: relative(ROOT, a.file).replace(/\\/g, "/"),
      nick,
      role,
      veto: opts.veto ?? /review|secur|safety|legal|complian/i.test(`${a.name} ${a.description}`),
      ...(opts.duty ? { duty: opts.duty } : {}),
      brief: opts.brief ?? `You are ${repo}'s own ${a.name} agent (${a.path}). Argue from that expertise and the repository's conventions.`,
      short: initials(nick),
      color: color(i),
    };
  };

  let team: MemberConfig[];
  if (squadFile?.seats?.length) {
    team = planSeats(squadFile, agents, (a, i, t) => fromRepo(a, i, t), ".github/roundtable.json");
  } else {
    const chosen = pick?.length
      ? pick.map((p) => agents.find((a) => a.name === p) ?? (() => { throw new Error(`${repo} has no agent ${p}; agents: ${agents.map((a) => a.name).join(", ")}`); })())
      : agents.filter((a) => {
          if (a.hidden) skipped.push(a.name);
          return !a.hidden;
        });
    if (!pick?.length && chosen.length > 6)
      throw new Error(`${repo} has ${chosen.length} agents; pick up to 6, for example: !squad ${repo} ${chosen.slice(0, 3).map((a) => a.name).join(",")}`);
    team = autoSquad(chosen.map((a, i) => fromRepo(a, i)));
  }
  if (team.length < 2 || team.length > 7) throw new Error(`a squad needs 2 to 7 members; ${repo} gives ${team.length}`);

  const squad: SquadConfig = {
    label: squadFile?.label ?? `${repo} squad`,
    description:
      squadFile?.description ??
      `${repo}'s own Copilot agents (${team.filter((m) => m.profile).map((m) => m.agent).join(", ")})${team.some((m) => !m.profile) ? ` plus ${team.filter((m) => !m.profile).map((m) => m.nick).join(", ")}` : ""}.`,
    source: { repo, dir, squadFile: !!squadFile },
    team,
  };
  registerSquad(repo, squad);
  return { name: repo, squad, skipped };
}

/** Seating plans used to call the seats array `team`; still read those. */
export function seatingPlan<T extends { seats?: unknown[] }>(plan: T & { team?: unknown[] }): T {
  if (plan.seats === undefined && Array.isArray(plan.team)) {
    const { team, ...rest } = plan;
    return { ...rest, seats: team } as unknown as T;
  }
  return plan;
}

type PlanEntry = RepoSquadFile["seats"][number] & Partial<Pick<MemberConfig, "nick" | "role" | "short" | "color">>;

/** A seating plan: each entry names one of the package's agents, or a built-in roundtable persona such as pm-bot. */
export function planSeats(
  plan: { seats: PlanEntry[] },
  agents: { name: string; path: string }[],
  seat: (a: RepoAgent, i: number, entry: PlanEntry) => MemberConfig,
  where: string,
): MemberConfig[] {
  const cfg = loadConfig();
  const team = plan.seats.map((t, i) => {
    const a = agents.find((x) => x.name === t.agent || x.path.endsWith(`/${t.agent}.agent.md`));
    if (a) return seat(a as RepoAgent, i, t);
    const b = persona(cfg, t.agent);
    if (!b) throw new Error(`${where}: unknown agent ${t.agent} (not in the package, and not a built-in persona)`);
    return { ...b, ...(t.veto !== undefined ? { veto: t.veto } : {}), ...(t.duty ? { duty: t.duty } : {}), ...(t.brief ? { brief: t.brief } : {}) };
  });
  const nicks = team.map((m) => m.nick.toLowerCase());
  const dup = nicks.find((n, i) => nicks.indexOf(n) !== i);
  if (dup) throw new Error(`${where}: two seats share the nick ${dup}`);
  return team;
}

/** No plan: keep a voice for user value, at least three seats so a majority means something, and at most two vetoes. */
export function autoSquad(team: MemberConfig[]): MemberConfig[] {
  const cfg = loadConfig();
  const fill = (agent: string) => {
    const p = persona(cfg, agent);
    if (p && !team.some((m) => m.nick === p.nick)) team.push(p);
  };
  if (!team.some((m) => /product/i.test(m.role))) fill("pm-bot");
  for (const a of ["api-bot", "qa-bot"]) if (team.length < 3) fill(a);
  let vetoes = 0;
  for (const m of team) if (m.veto && ++vetoes > 2) m.veto = false;
  return team;
}

/** Stores an external squad (from a repository or a marketplace plugin) next to the built-in ones. */
export function registerSquad(key: string, squad: SquadConfig): void {
  mkdirSync(join(ROOT, ".roundtable"), { recursive: true });
  const all = existsSync(REPO_SQUADS_PATH) ? (JSON.parse(readFileSync(REPO_SQUADS_PATH, "utf8")) as Record<string, SquadConfig>) : {};
  all[key] = squad;
  writeFileSync(REPO_SQUADS_PATH, JSON.stringify(all, null, 2) + "\n");
}

/** Removes an external squad. Returns false when it wasn't registered. */
export function unregisterSquad(key: string): boolean {
  if (!existsSync(REPO_SQUADS_PATH)) return false;
  const all = JSON.parse(readFileSync(REPO_SQUADS_PATH, "utf8")) as Record<string, SquadConfig>;
  if (!all[key]) return false;
  delete all[key];
  writeFileSync(REPO_SQUADS_PATH, JSON.stringify(all, null, 2) + "\n");
  return true;
}
