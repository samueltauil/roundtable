// Teams Copilot designs here exist only on this machine until someone decides what to do with them.
// Each one is saved as a team plugin in .roundtable/local/<name>/, with the same layout the roundtable-squads
// marketplace uses (plugin.json, roundtable.json, agents/), so it can be installed in Copilot CLI as is,
// or proposed to a marketplace as a pull request.
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { ROOT, loadConfig, type LocalTeamSource, type MemberConfig, type SquadConfig } from "./config.ts";
import { registerSquad, unregisterSquad } from "./repo-squad.ts";
import { isPinned, listMarketplaces, localReader, readSquadPlugin, type MarketplaceEntry } from "./marketplace.ts";

export const LOCAL_DIR = join(ROOT, ".roundtable", "local");
const BUILT_IN = join(ROOT, ".github", "agents");
const rel = (p: string) => relative(ROOT, p).replace(/\\/g, "/");
const SEAT_FIELDS = ["agent", "nick", "role", "veto", "duty", "brief", "short", "color"] as const;

export function localAgentsDirs(): string[] {
  if (!existsSync(LOCAL_DIR)) return [];
  return readdirSync(LOCAL_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => join(LOCAL_DIR, d.name, "agents"))
    .filter(existsSync);
}

/** The local teams, newest first. */
export function localTeams(): [string, SquadConfig & { source: { local: LocalTeamSource } }][] {
  return Object.entries(loadConfig().squads)
    .filter((e): e is [string, SquadConfig & { source: { local: LocalTeamSource } }] => !!e[1].source?.local)
    .sort((a, b) => b[1].source.local.createdAt.localeCompare(a[1].source.local.createdAt));
}

/**
 * Writes a team as a self-contained plugin and registers it. Built-in personas are copied in (marketplace
 * plugins carry every persona they seat) but keep loading from .github/agents while the team is local.
 */
export function saveLocalTeam(name: string, squad: SquadConfig, meta: Partial<LocalTeamSource> = {}): SquadConfig {
  const dir = join(LOCAL_DIR, name);
  const agents = join(dir, "agents");
  mkdirSync(agents, { recursive: true });
  const personas = new Set(loadConfig().personas.map((p) => p.agent));
  const team: MemberConfig[] = squad.team.map((m) => {
    const from = m.profile ? join(ROOT, m.profile) : join(BUILT_IN, `${m.agent}.agent.md`);
    const to = join(agents, `${m.agent}.agent.md`);
    if (!existsSync(from)) throw new Error(`missing agent profile for ${m.nick}: ${rel(from)}`);
    if (resolve(from) !== resolve(to)) copyFileSync(from, to);
    const builtIn = !m.profile && personas.has(m.agent);
    const { profile: _, ...rest } = m;
    return builtIn ? rest : { ...rest, profile: rel(to) };
  });
  const description = squad.description ?? `${squad.label}: ${team.map((m) => m.nick).join(", ")}.`;
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify(
      {
        name,
        description,
        version: "1.0.0",
        author: { name: meta.requestedBy ?? "Roundtable" },
        license: "MIT",
        keywords: ["roundtable-squad", "copilot-designed"],
        category: "squad",
      },
      null,
      2,
    ) + "\n",
  );
  const seats = team.map((m) => Object.fromEntries(SEAT_FIELDS.filter((f) => m[f] !== undefined && m[f] !== false).map((f) => [f, m[f]])));
  writeFileSync(join(dir, "roundtable.json"), JSON.stringify({ label: squad.label, description, team: seats }, null, 2) + "\n");
  const prev = loadConfig().squads[name]?.source?.local;
  const saved: SquadConfig = {
    ...squad,
    description,
    team,
    source: { local: { ...prev, ...meta, dir: rel(dir), createdAt: prev?.createdAt ?? meta.createdAt ?? new Date().toISOString() } },
  };
  registerSquad(name, saved);
  return saved;
}

/** Teams designed before local plugins existed had no source; turn them into local team plugins. */
export function adoptLegacyTeams(): string[] {
  const adopted: string[] = [];
  for (const [name, sq] of Object.entries(loadConfig().squads)) {
    if (sq.source || name.includes("@") || name.includes("/") || name === "starter") continue;
    try {
      saveLocalTeam(name, sq);
      adopted.push(name);
    } catch (err) {
      console.error(`[roundtable] could not keep ${name} as a local team: ${(err as Error).message}`);
    }
  }
  return adopted;
}

export function deleteLocalTeam(name: string): void {
  const sq = loadConfig().squads[name];
  if (!sq?.source?.local) throw new Error(`${name} is not a local team`);
  rmSync(join(LOCAL_DIR, name), { recursive: true, force: true });
  unregisterSquad(name);
}

/* ---------- Proposing a local team to a marketplace ---------- */

function ghApi<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  return new Promise((resolveP, reject) => {
    const child = execFile("gh", ["api", "-X", method, path, ...(body ? ["--input", "-"] : [])], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim().split("\n")[0]));
      try {
        resolveP((stdout.trim() ? JSON.parse(stdout) : {}) as T);
      } catch {
        resolveP({} as T);
      }
    });
    if (body) child.stdin!.end(JSON.stringify(body));
  });
}
const exists = (path: string) => ghApi("GET", path).then(() => true, () => false);

/** GitHub marketplaces a team can be proposed to, the default (pinned) ones first. */
export async function contributionTargets(): Promise<{ name: string; repo: string; pinned: boolean }[]> {
  return (await listMarketplaces())
    .filter((m): m is MarketplaceEntry & { from: { kind: "github"; repo: string } } => m.from.kind === "github")
    .map((m) => ({ name: m.name, repo: m.from.repo, pinned: isPinned(m) }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));
}

export interface ContributionPlan {
  team: string;
  marketplace: string;
  repo: string;
  base: string;
  /** owner/repo the branch is pushed to: the marketplace itself, or your fork of it. */
  head: string;
  fork: boolean;
  branch: string;
  title: string;
  files: string[];
  /** Set when this team was already proposed; the same branch and pull request are updated. */
  existing?: { url: string; number: number };
}

/** Reads a local team's plugin files (paths relative to the plugin folder). */
function pluginFiles(name: string): Map<string, string> {
  const dir = join(LOCAL_DIR, name);
  const files = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else files.set(relative(dir, p).replace(/\\/g, "/"), readFileSync(p, "utf8"));
    }
  };
  walk(dir);
  return files;
}

/** Checks the team reads back as a marketplace plugin, the same way an install would. */
async function verifyPlugin(name: string): Promise<void> {
  const cache = mkdtempSync(join(tmpdir(), "rt-local-"));
  try {
    await readSquadPlugin(localReader(join(LOCAL_DIR, name)), `${name}@local`, cache);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

/** Works out where a pull request would go, without changing anything. */
export async function planContribution(name: string, marketplace?: string): Promise<ContributionPlan> {
  const sq = loadConfig().squads[name];
  const local = sq?.source?.local;
  if (!local) throw new Error(`${name} is not a local team`);
  if (!existsSync(join(LOCAL_DIR, name, "roundtable.json"))) saveLocalTeam(name, sq);
  await verifyPlugin(name);
  const targets = await contributionTargets();
  const target = marketplace ? targets.find((t) => t.name === marketplace) : targets[0];
  if (!target) throw new Error(marketplace ? `${marketplace} is not a GitHub marketplace` : "add a GitHub marketplace first, for example samueltauil/roundtable-squads");
  const [me, repo] = await Promise.all([
    ghApi<{ login: string }>("GET", "user").catch(() => {
      throw new Error("the GitHub CLI isn't signed in; run gh auth login");
    }),
    ghApi<{ default_branch: string; permissions?: { push?: boolean } }>("GET", `repos/${target.repo}`),
  ]);
  const fork = !repo.permissions?.push;
  const head = fork ? `${me.login}/${target.repo.split("/")[1]}` : target.repo;
  const same = local.contribution?.repo === target.repo ? local.contribution : undefined;
  if (!same && (await exists(`repos/${target.repo}/contents/plugins/${name}?ref=${repo.default_branch}`)))
    throw new Error(`${target.name} already has a team called ${name}; rename this one first`);
  return {
    team: name,
    marketplace: target.name,
    repo: target.repo,
    base: repo.default_branch,
    head,
    fork,
    branch: same?.branch ?? `add-team-${name}`,
    title: `Add the ${sq.label} team`,
    files: [...[...pluginFiles(name).keys()].map((f) => `plugins/${name}/${f}`), ".github/plugin/marketplace.json"],
    ...(same ? { existing: { url: same.url, number: same.number } } : {}),
  };
}

function prBody(name: string, sq: SquadConfig): string {
  const local = sq.source!.local!;
  const seat = (m: MemberConfig) => `| ${m.nick} | ${m.role} | ${m.veto ? "yes" : ""} | ${m.duty ?? ""} | ${(m.brief ?? "").replace(/\|/g, "/")} |`;
  return [
    `This adds **${sq.label}** (\`plugins/${name}\`), a team designed in Roundtable.`,
    "",
    sq.description ?? "",
    "",
    ...(local.request ? [`It was asked for as:`, "", `> ${local.request.replace(/\n/g, "\n> ")}`, ""] : []),
    "| Seat | Role | Veto | Duty | Brief |",
    "|---|---|---|---|---|",
    ...sq.team.map(seat),
    "",
    "The plugin carries every persona it seats, and `marketplace.json` is regenerated the same way `npm run marketplace` does it.",
    "",
    `Try it with \`!squad ${name}@<this marketplace>\` in Roundtable, or \`copilot plugin install\` from \`plugins/${name}\`.`,
  ].join("\n");
}

/** A marketplace catalog with `slug`'s entry added or replaced, exactly as the template's generate-marketplace.mjs builds it. */
export function withTeamEntry<T extends { plugins: { source: unknown }[] }>(catalog: T, slug: string, manifest: Record<string, unknown>): T {
  const entry: Record<string, unknown> = { name: manifest.name ?? slug, source: `./plugins/${slug}` };
  for (const f of ["description", "version", "author", "homepage", "repository", "license", "keywords", "category", "tags"]) if (manifest[f] !== undefined) entry[f] = manifest[f];
  const key = (p: { source: unknown }) => String(p.source).replace(/^\.\/plugins\//, "");
  const plugins = [...catalog.plugins.filter((p) => key(p) !== slug), entry as T["plugins"][number]].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return { ...catalog, plugins };
}

/** Opens (or updates) a pull request that adds a local team to a GitHub marketplace. */
export async function contributeTeam(name: string, marketplace?: string): Promise<{ url: string; number: number; updated: boolean }> {
  const plan = await planContribution(name, marketplace);
  const sq = loadConfig().squads[name];
  if (plan.fork) {
    if (!(await exists(`repos/${plan.head}`))) {
      await ghApi("POST", `repos/${plan.repo}/forks`, { default_branch_only: true });
      for (let i = 0; i < 15 && !(await exists(`repos/${plan.head}`)); i++) await new Promise((r) => setTimeout(r, 2000));
    }
    await ghApi("POST", `repos/${plan.head}/merge-upstream`, { branch: plan.base }).catch(() => undefined);
  }
  const baseSha = (await ghApi<{ object: { sha: string } }>("GET", `repos/${plan.repo}/git/ref/heads/${plan.base}`)).object.sha;
  const baseTree = (await ghApi<{ tree: { sha: string } }>("GET", `repos/${plan.repo}/git/commits/${baseSha}`)).tree.sha;

  // marketplace.json, regenerated like scripts/generate-marketplace.mjs: entries sorted by plugin folder.
  const catFile = await ghApi<{ content: string }>("GET", `repos/${plan.repo}/contents/.github/plugin/marketplace.json?ref=${plan.base}`);
  const catalog = withTeamEntry(
    JSON.parse(Buffer.from(catFile.content, "base64").toString("utf8")),
    name,
    JSON.parse(readFileSync(join(LOCAL_DIR, name, "plugin.json"), "utf8")),
  );

  const tree = [
    ...[...pluginFiles(name)].map(([path, content]) => ({ path: `plugins/${name}/${path}`, mode: "100644", type: "blob", content })),
    { path: ".github/plugin/marketplace.json", mode: "100644", type: "blob", content: JSON.stringify(catalog, null, 2) + "\n" },
  ];
  const newTree = await ghApi<{ sha: string }>("POST", `repos/${plan.head}/git/trees`, { base_tree: baseTree, tree });
  const commit = await ghApi<{ sha: string }>("POST", `repos/${plan.head}/git/commits`, {
    message: `${plan.title}\n\n${sq.description ?? ""}`.trim(),
    tree: newTree.sha,
    parents: [baseSha],
  });
  if (await exists(`repos/${plan.head}/git/ref/heads/${plan.branch}`)) await ghApi("PATCH", `repos/${plan.head}/git/refs/heads/${plan.branch}`, { sha: commit.sha, force: true });
  else await ghApi("POST", `repos/${plan.head}/git/refs`, { ref: `refs/heads/${plan.branch}`, sha: commit.sha });

  const headRef = plan.fork ? `${plan.head.split("/")[0]}:${plan.branch}` : plan.branch;
  const open = await ghApi<{ html_url: string; number: number }[]>("GET", `repos/${plan.repo}/pulls?state=open&head=${encodeURIComponent(`${plan.head.split("/")[0]}:${plan.branch}`)}`);
  const pr = open[0] ?? (await ghApi<{ html_url: string; number: number }>("POST", `repos/${plan.repo}/pulls`, { title: plan.title, head: headRef, base: plan.base, body: prBody(name, sq), maintainer_can_modify: true }));
  const contribution = { repo: plan.repo, url: pr.html_url, number: pr.number, branch: plan.branch, at: new Date().toISOString() };
  registerSquad(name, { ...sq, source: { local: { ...sq.source!.local!, contribution } } });
  return { url: pr.html_url, number: pr.number, updated: !!open[0] };
}

/** open, merged or closed, for a team that was proposed. */
export async function contributionState(name: string): Promise<"open" | "merged" | "closed" | undefined> {
  const c = loadConfig().squads[name]?.source?.local?.contribution;
  if (!c) return undefined;
  const pr = await ghApi<{ state: string; merged: boolean }>("GET", `repos/${c.repo}/pulls/${c.number}`);
  return pr.merged ? "merged" : pr.state === "open" ? "open" : "closed";
}
