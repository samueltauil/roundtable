// Squads Copilot designs here exist only on this machine until someone decides what to do with them.
// Each one is saved as a squad plugin in .roundtable/local/<name>/, with the same layout the roundtable-squads
// marketplace uses (plugin.json, roundtable.json, agents/), so it can be installed in Copilot CLI as is,
// or proposed to a marketplace as a pull request.
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, relative, resolve } from "node:path";
import { ROOT, loadConfig, type LocalSquadSource, type MemberConfig, type SquadConfig } from "./config.ts";
import { registerSquad, unregisterSquad } from "./repo-squad.ts";
import { MANIFEST_FILES, MARKETPLACE_FILES, isPinned, listMarketplaces, localReader, parseSource, readSquadPlugin, safePath, type MarketplaceEntry } from "./marketplace.ts";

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

/** The local squads, newest first. */
export function localSquads(): [string, SquadConfig & { source: { local: LocalSquadSource } }][] {
  return Object.entries(loadConfig().squads)
    .filter((e): e is [string, SquadConfig & { source: { local: LocalSquadSource } }] => !!e[1].source?.local)
    .sort((a, b) => b[1].source.local.createdAt.localeCompare(a[1].source.local.createdAt));
}

/**
 * Writes a squad as a self-contained plugin and registers it. Built-in personas are copied in (marketplace
 * plugins carry every persona they seat) but keep loading from .github/agents while the squad is local.
 */
export function saveLocalSquad(name: string, squad: SquadConfig, meta: Partial<LocalSquadSource> = {}): SquadConfig {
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
        author: { name: meta.requestedBy ?? "roundtable" },
        license: "MIT",
        keywords: ["roundtable-squad", "copilot-designed"],
        category: "squad",
      },
      null,
      2,
    ) + "\n",
  );
  const seats = team.map((m) => Object.fromEntries(SEAT_FIELDS.filter((f) => m[f] !== undefined && m[f] !== false).map((f) => [f, m[f]])));
  writeFileSync(join(dir, "roundtable.json"), JSON.stringify({ label: squad.label, description, seats }, null, 2) + "\n");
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

/** Squads designed before local plugins existed had no source; turn them into local squad plugins. */
export function adoptLegacySquads(): string[] {
  const adopted: string[] = [];
  for (const [name, sq] of Object.entries(loadConfig().squads)) {
    if (sq.source || name.includes("@") || name.includes("/") || name === "starter") continue;
    try {
      saveLocalSquad(name, sq);
      adopted.push(name);
    } catch (err) {
      console.error(`[roundtable] could not keep ${name} as a local squad: ${(err as Error).message}`);
    }
  }
  return adopted;
}

export function deleteLocalSquad(name: string): void {
  const sq = loadConfig().squads[name];
  if (!sq?.source?.local) throw new Error(`${name} is not a local squad`);
  rmSync(join(LOCAL_DIR, name), { recursive: true, force: true });
  unregisterSquad(name);
}

/* ---------- Proposing a local team to a marketplace ----------
 * Works for any GitHub marketplace, not just ones you own: it follows the target's own layout (catalog file,
 * plugin folder, source style, manifest location, ordering, indentation) read from its catalog and an existing
 * plugin, pushes a branch to the repo when you can, or to your fork of it when you can't (or when rules block
 * the branch), and fills in the repo's pull request template.
 */

/** A GitHub REST call through the GitHub CLI. Injected in tests. */
export type GitHubApi = <T = any>(method: string, path: string, body?: unknown) => Promise<T>;

export const ghApi: GitHubApi = <T,>(method: string, path: string, body?: unknown) =>
  new Promise<T>((resolveP, reject) => {
    const child = execFile("gh", ["api", "-X", method, path, ...(body ? ["--input", "-"] : [])], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || err.message).trim().split("\n")[0];
        const org = path.match(/^repos\/([^/]+)\//)?.[1];
        return reject(new Error(/SAML/i.test(msg) ? `${org ?? "this organization"} requires SAML single sign-on: authorize your GitHub CLI token for it (gh auth refresh, or Configure SSO on the token at github.com/settings/tokens), then try again` : msg));
      }
      try {
        resolveP((stdout.trim() ? JSON.parse(stdout) : {}) as T);
      } catch {
        resolveP({} as T);
      }
    });
    if (body) child.stdin!.end(JSON.stringify(body));
  });

const enc = encodeURIComponent;
const contents = (repo: string, path: string, ref: string) => `repos/${repo}/contents/${path.split("/").map(enc).join("/")}?ref=${enc(ref)}`;
const exists = (api: GitHubApi, path: string) => api("GET", path).then(() => true, () => false);
async function readText(api: GitHubApi, repo: string, path: string, ref: string): Promise<string | undefined> {
  try {
    const f = await api<{ content?: string }>("GET", contents(repo, path, ref));
    return typeof f.content === "string" ? Buffer.from(f.content, "base64").toString("utf8") : undefined;
  } catch {
    return undefined;
  }
}

/** GitHub marketplaces a squad can be proposed to, the default (pinned) ones first. */
export async function contributionTargets(): Promise<{ name: string; repo: string; ref?: string; pinned: boolean }[]> {
  return (await listMarketplaces())
    .filter((m): m is MarketplaceEntry & { from: { kind: "github"; repo: string; ref?: string } } => m.from.kind === "github")
    .map((m) => ({ name: m.name, repo: m.from.repo, ...(m.from.ref ? { ref: m.from.ref } : {}), pinned: isPinned(m) }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));
}

/** How a marketplace lays out its plugins, inferred from its catalog. */
export interface CatalogLayout {
  /** Folder that holds the plugins, for example "plugins" ("" for the repo root). */
  pluginsDir: string;
  /** How entries write `source`: "./plugins/x", "plugins/x", or just "x" under metadata.pluginRoot. */
  sourceStyle: "dot" | "plain" | "name";
  /** How entries are ordered: by plugin folder (like the template's generator), by name, or as written. */
  order: "source" | "name" | "append";
  indent: string;
  finalNewline: boolean;
  names: string[];
  /** One existing local plugin folder, to see where its manifest lives. */
  sibling?: string;
}

const tryPath = (s: string) => {
  try {
    return safePath(s);
  } catch {
    return undefined;
  }
};
const isSorted = (keys: string[]) => keys.every((k, i) => i === 0 || keys[i - 1] <= k);

export function catalogLayout(raw: string): CatalogLayout {
  const cat = JSON.parse(raw.replace(/^\uFEFF/, "")) as { plugins?: { name?: string; source?: unknown }[]; metadata?: { pluginRoot?: string } };
  const plugins = Array.isArray(cat.plugins) ? cat.plugins : [];
  const root = typeof cat.metadata?.pluginRoot === "string" ? tryPath(cat.metadata.pluginRoot) ?? "" : "";
  const sources = plugins.map((p) => p.source).filter((s): s is string => typeof s === "string");
  const bare = sources.filter((s) => !s.includes("/"));
  const resolved = sources.map((s) => (!s.includes("/") && root ? posix.join(root, s) : tryPath(s))).filter((s): s is string => !!s);
  const dirs = new Map<string, number>();
  for (const r of resolved) dirs.set(posix.dirname(r), (dirs.get(posix.dirname(r)) ?? 0) + 1);
  const top = [...dirs].sort((a, b) => b[1] - a[1])[0]?.[0];
  const pluginsDir = top === undefined ? root || "plugins" : top === "." ? "" : top;
  const sourceStyle = root && bare.length * 2 > sources.length ? "name" : sources.length && sources.filter((s) => s.startsWith("./")).length * 2 < sources.length ? "plain" : "dot";
  const keys = plugins.map((p) => (typeof p.source === "string" ? posix.basename(tryPath(p.source) ?? p.source) : `\uffff${p.name}`));
  const names = plugins.map((p) => String(p.name ?? ""));
  const order = plugins.length < 2 || isSorted(keys) ? "source" : isSorted(names) ? "name" : "append";
  const indent = raw.match(/\n([ \t]+)"/)?.[1] ?? "  ";
  return { pluginsDir, sourceStyle, order, indent, finalNewline: /\n$/.test(raw), names, sibling: resolved.find((r) => posix.dirname(r) === (pluginsDir || ".")) };
}

/** The catalog with `slug`'s entry added (or replaced), written in the marketplace's own style. */
export function addSquadToCatalog(raw: string, layout: CatalogLayout, slug: string, manifest: Record<string, unknown>): string {
  const cat = JSON.parse(raw.replace(/^\uFEFF/, "")) as { plugins: Record<string, unknown>[] };
  const path = layout.pluginsDir ? `${layout.pluginsDir}/${slug}` : slug;
  const source = layout.sourceStyle === "name" ? slug : layout.sourceStyle === "plain" ? path : `./${path}`;
  const name = String(manifest.name ?? slug);
  const entry: Record<string, unknown> = { name, source };
  for (const f of ["description", "version", "author", "homepage", "repository", "license", "keywords", "category", "tags"]) if (manifest[f] !== undefined) entry[f] = manifest[f];
  const key = (p: Record<string, unknown>) => (typeof p.source === "string" ? posix.basename(tryPath(p.source) ?? p.source) : `\uffff${p.name}`);
  const rest = (cat.plugins ?? []).filter((p) => p.name !== name && !(typeof p.source === "string" && tryPath(p.source) === tryPath(source)));
  const at = layout.order === "append" ? rest.length : rest.findIndex((p) => (layout.order === "name" ? String(p.name) > name : key(p) > slug));
  rest.splice(at < 0 ? rest.length : at, 0, entry);
  return JSON.stringify({ ...cat, plugins: rest }, null, layout.indent) + (layout.finalNewline ? "\n" : "");
}

export interface ContributionPlan {
  team: string;
  marketplace: string;
  repo: string;
  base: string;
  /** "push": a branch on the marketplace repo; "fork": a branch on your fork (created if needed). */
  via: "push" | "fork";
  /** owner/repo the branch goes to; for a fork that doesn't exist yet, the name GitHub will most likely give it. */
  head: string;
  forkExists?: boolean;
  branch: string;
  title: string;
  catalog: string;
  pluginDir: string;
  manifest: string;
  files: string[];
  contributing?: string;
  template?: string;
  /** Set when this squad was already proposed; the same branch and pull request are updated. */
  existing?: { url: string; number: number };
}

/** Reads a local squad's plugin files (paths relative to the plugin folder). */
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

/** The squad's files as they'll be written in the marketplace, with the manifest where its plugins keep theirs. */
function placedFiles(name: string, plan: Pick<ContributionPlan, "pluginDir" | "manifest">): Map<string, string> {
  const out = new Map<string, string>();
  for (const [path, text] of pluginFiles(name)) {
    if (path !== "plugin.json") out.set(`${plan.pluginDir}/${path}`, text);
    else {
      const m = JSON.parse(text);
      // Claude-style manifests don't take a category; the catalog entry still carries it.
      if (plan.manifest.startsWith(".claude-plugin/")) delete m.category;
      out.set(`${plan.pluginDir}/${plan.manifest}`, JSON.stringify(m, null, 2) + "\n");
    }
  }
  return out;
}

/** Checks the squad reads back as a marketplace plugin, the same way an install would. */
async function verifyPlugin(name: string): Promise<void> {
  const cache = mkdtempSync(join(tmpdir(), "rt-local-"));
  try {
    await readSquadPlugin(localReader(join(LOCAL_DIR, name)), `${name}@local`, cache);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

const TEMPLATES = [".github/pull_request_template.md", ".github/PULL_REQUEST_TEMPLATE.md", "pull_request_template.md", "PULL_REQUEST_TEMPLATE.md", "docs/pull_request_template.md"];
const CONTRIBUTING = [".github/CONTRIBUTING.md", "CONTRIBUTING.md", "docs/CONTRIBUTING.md"];

interface Target {
  plan: ContributionPlan;
  catalogRaw: string;
  layout: CatalogLayout;
  defaultBranch: string;
  me: string;
}

async function resolveTarget(name: string, marketplace: string | undefined, api: GitHubApi): Promise<Target> {
  const sq = loadConfig().squads[name];
  const local = sq?.source?.local;
  if (!local) throw new Error(`${name} is not a local squad`);
  if (!existsSync(join(LOCAL_DIR, name, "roundtable.json"))) saveLocalSquad(name, sq);
  await verifyPlugin(name);
  // Any GitHub marketplace works: a registered one by name, or owner/repo[#branch] directly.
  const direct = marketplace?.includes("/") ? parseSource(marketplace) : undefined;
  const target =
    direct?.kind === "github"
      ? { name: direct.repo, repo: direct.repo, ref: direct.ref }
      : await contributionTargets().then((targets) => (marketplace ? targets.find((t) => t.name === marketplace) : targets[0]));
  if (!target) throw new Error(marketplace ? `${marketplace} is not a GitHub marketplace` : "add a GitHub marketplace first, for example samueltauil/roundtable-squads");
  const [me, repo] = await Promise.all([
    api<{ login: string }>("GET", "user").catch(() => {
      throw new Error("the GitHub CLI isn't signed in; run gh auth login");
    }),
    api<{ default_branch: string; archived?: boolean; allow_forking?: boolean; permissions?: { push?: boolean } }>("GET", `repos/${target.repo}`),
  ]);
  if (repo.archived) throw new Error(`${target.repo} is archived, so it can't take pull requests`);
  // A marketplace added as owner/repo#branch takes contributions on that branch.
  const base = target.ref && (await exists(api, `repos/${target.repo}/branches/${enc(target.ref)}`)) ? target.ref : repo.default_branch;
  let via: "push" | "fork" = repo.permissions?.push ? "push" : "fork";
  if (via === "fork" && repo.allow_forking === false) throw new Error(`you can't push to ${target.repo} and it doesn't allow forks, so there's no way to open a pull request from here`);

  let catalogPath = "", catalogRaw = "";
  for (const f of MARKETPLACE_FILES) {
    const t = await readText(api, target.repo, f, base);
    if (t) [catalogPath, catalogRaw] = [f, t];
    if (t) break;
  }
  if (!catalogRaw) throw new Error(`${target.repo} has no ${MARKETPLACE_FILES.join(" or ")} on ${base}`);
  const layout = catalogLayout(catalogRaw);
  const pluginDir = layout.pluginsDir ? `${layout.pluginsDir}/${name}` : name;
  const same = local.contribution?.repo === target.repo ? local.contribution : undefined;
  if (!same && (layout.names.includes(name) || (await exists(api, contents(target.repo, pluginDir, base)))))
    throw new Error(`${target.name} already has a plugin called ${name}; rename this squad first`);

  let manifest = catalogPath.startsWith(".claude-plugin/") ? ".claude-plugin/plugin.json" : "plugin.json";
  if (layout.sibling)
    for (const f of MANIFEST_FILES)
      if (await exists(api, contents(target.repo, `${layout.sibling}/${f}`, base))) {
        manifest = f;
        break;
      }

  let head = target.repo, forkExists: boolean | undefined;
  if (via === "fork") {
    const guess = `${me.login}/${target.repo.split("/")[1]}`;
    const mine = await api<{ fork?: boolean; parent?: { full_name: string }; full_name: string }>("GET", `repos/${guess}`).catch(() => undefined);
    forkExists = !!mine?.fork && mine.parent?.full_name === target.repo;
    head = forkExists ? mine!.full_name : guess;
  }
  let template: string | undefined, contributing: string | undefined;
  for (const f of TEMPLATES) if ((template = await readText(api, target.repo, f, base))) break;
  for (const f of CONTRIBUTING)
    if (await exists(api, contents(target.repo, f, base))) {
      contributing = `https://github.com/${target.repo}/blob/${base}/${f}`;
      break;
    }

  const plan: ContributionPlan = {
    team: name,
    marketplace: target.name,
    repo: target.repo,
    base,
    via,
    head,
    ...(forkExists !== undefined ? { forkExists } : {}),
    branch: same?.branch ?? `add-squad-${name}`,
    title: `Add the ${sq.label} squad`,
    catalog: catalogPath,
    pluginDir,
    manifest,
    files: [],
    ...(contributing ? { contributing } : {}),
    ...(template ? { template } : {}),
    ...(same ? { existing: { url: same.url, number: same.number } } : {}),
  };
  plan.files = [...placedFiles(name, plan).keys(), catalogPath];
  return { plan, catalogRaw, layout, defaultBranch: repo.default_branch, me: me.login };
}

/** Works out where a pull request would go and what it would change, without changing anything. */
export async function planContribution(name: string, marketplace?: string, api: GitHubApi = ghApi): Promise<ContributionPlan> {
  return (await resolveTarget(name, marketplace, api)).plan;
}

function prBody(name: string, sq: SquadConfig, plan: ContributionPlan): string {
  const local = sq.source!.local!;
  const seat = (m: MemberConfig) => `| ${m.nick} | ${m.role} | ${m.veto ? "yes" : ""} | ${m.duty ?? ""} | ${(m.brief ?? "").replace(/\|/g, "/")} |`;
  return [
    `This adds **${sq.label}** (\`${plan.pluginDir}\`), a squad designed in [roundtable](https://github.com/samueltauil/roundtable) where Copilot agents debate a task and agree on an MVP.`,
    "",
    sq.description ?? "",
    "",
    ...(local.request ? [`It was asked for as:`, "", `> ${local.request.replace(/\n/g, "\n> ")}`, ""] : []),
    "| Seat | Role | Veto | Duty | Brief |",
    "|---|---|---|---|---|",
    ...sq.team.map(seat),
    "",
    `It's an ordinary Copilot plugin: the agents are in \`agents/\`, and the seating plan roundtable uses is in \`roundtable.json\`, which other tools ignore. The entry in \`${plan.catalog}\` follows the existing ones.`,
    ...(plan.template ? ["", "---", "", plan.template.trim()] : []),
  ].join("\n");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Opens (or updates) a pull request that adds a local squad to a GitHub marketplace. */
export async function contributeSquad(name: string, marketplace?: string, api: GitHubApi = ghApi, wait = sleep): Promise<{ url: string; number: number; updated: boolean; head: string }> {
  const { plan, catalogRaw, layout, defaultBranch } = await resolveTarget(name, marketplace, api);
  const sq = loadConfig().squads[name];
  const baseSha = (await api<{ object: { sha: string } }>("GET", `repos/${plan.repo}/git/ref/heads/${enc(plan.base)}`)).object.sha;
  const baseTree = (await api<{ tree: { sha: string } }>("GET", `repos/${plan.repo}/git/commits/${baseSha}`)).tree.sha;
  const manifest = JSON.parse(readFileSync(join(LOCAL_DIR, name, "plugin.json"), "utf8"));
  const tree = [
    ...[...placedFiles(name, plan)].map(([path, content]) => ({ path, mode: "100644", type: "blob", content })),
    { path: plan.catalog, mode: "100644", type: "blob", content: addSquadToCatalog(catalogRaw, layout, name, manifest) },
  ];

  // Writes the commit and points the branch at it. Only a branch this squad already used is moved.
  const writeBranch = async (head: string): Promise<string> => {
    const t = await api<{ sha: string }>("POST", `repos/${head}/git/trees`, { base_tree: baseTree, tree });
    const commit = await api<{ sha: string }>("POST", `repos/${head}/git/commits`, { message: `${plan.title}\n\n${sq.description ?? ""}`.trim(), tree: t.sha, parents: [baseSha] });
    let branch = plan.branch;
    if (await exists(api, `repos/${head}/git/ref/heads/${branch}`)) {
      if (plan.existing) {
        await api("PATCH", `repos/${head}/git/refs/heads/${branch}`, { sha: commit.sha, force: true });
        return branch;
      }
      branch = `${branch}-${Date.now().toString(36).slice(-4)}`;
    }
    await api("POST", `repos/${head}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha });
    return branch;
  };

  let head = plan.repo, branch: string;
  try {
    if (plan.via !== "push") throw new Error("no push access");
    branch = await writeBranch(head);
  } catch (pushErr) {
    // No push access, or rules on the repo refuse new branches: go through a fork, like a person would.
    const fork = await api<{ full_name: string; default_branch?: string }>("POST", `repos/${plan.repo}/forks`, { default_branch_only: plan.base === defaultBranch });
    head = fork.full_name;
    for (let i = 0; i < 20 && !(await exists(api, `repos/${head}/git/ref/heads/${enc(fork.default_branch ?? defaultBranch)}`)); i++) await wait(1500);
    await api("POST", `repos/${head}/merge-upstream`, { branch: plan.base }).catch(() => undefined);
    try {
      branch = await writeBranch(head);
    } catch (err) {
      const why = plan.via === "push" ? ` (pushing to ${plan.repo} failed too: ${(pushErr as Error).message})` : "";
      throw new Error(`couldn't write to your fork ${head}: ${(err as Error).message}. Sync it with ${plan.repo} on GitHub and try again${why}`);
    }
  }

  const owner = head.split("/")[0];
  const open = await api<{ html_url: string; number: number }[]>("GET", `repos/${plan.repo}/pulls?state=open&head=${enc(`${owner}:${branch}`)}`);
  const pr =
    open[0] ??
    (await api<{ html_url: string; number: number }>("POST", `repos/${plan.repo}/pulls`, {
      title: plan.title,
      head: head === plan.repo ? branch : `${owner}:${branch}`,
      base: plan.base,
      body: prBody(name, sq, plan),
      ...(head === plan.repo ? {} : { maintainer_can_modify: true }),
    }));
  const contribution = { repo: plan.repo, url: pr.html_url, number: pr.number, branch, at: new Date().toISOString() };
  registerSquad(name, { ...sq, source: { local: { ...sq.source!.local!, contribution } } });
  return { url: pr.html_url, number: pr.number, updated: !!open[0], head };
}

/** open, merged or closed, for a squad that was proposed. */
export async function contributionState(name: string, api: GitHubApi = ghApi): Promise<"open" | "merged" | "closed" | undefined> {
  const c = loadConfig().squads[name]?.source?.local?.contribution;
  if (!c) return undefined;
  const pr = await api<{ state: string; merged: boolean }>("GET", `repos/${c.repo}/pulls/${c.number}`);
  return pr.merged ? "merged" : pr.state === "open" ? "open" : "closed";
}
