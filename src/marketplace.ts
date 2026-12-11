// Squads as Agent Plugins (https://agent-plugins.org), distributed through Copilot plugin marketplaces.
//
// A squad plugin is a standard Agent Plugins 1.0 package. Its personas are Copilot custom agents in
// com.github.copilot/agents/, so the same plugin also installs into Copilot CLI and VS Code. Roundtable's
// seating plan (vetoes, duties, briefs) lives in the manifest under our own extension namespace, which
// other clients ignore:
//
//   my-squad/
//   ├── plugin.json                      $schema, name, ... extensions["io.github.samueltauil.roundtable"].squad
//   ├── skills/                          optional portable skills
//   └── com.github.copilot/agents/*.agent.md
//
// A marketplace is any repository (or folder) with .github/plugin/marketplace.json, the catalog format
// Copilot CLI uses: `copilot plugin marketplace add owner/repo` and `!marketplace add owner/repo` read
// the same file.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { ROOT, loadConfig, type MemberConfig, type SquadConfig } from "./config.ts";
import { PALETTE, autoTeam, frontmatter, initials, planTeam, registerSquad, repoNick, repoRole, type RepoAgent } from "./repo-squad.ts";

const run = promisify(execFile);

export const NAMESPACE = "io.github.samueltauil.roundtable";
export const SCHEMAS = ["https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"];
const MARKETPLACE_FILES = [".github/plugin/marketplace.json", ".claude-plugin/marketplace.json"];
const MANIFEST_FIELDS = ["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"];
const REGISTRY = join(ROOT, ".roundtable", "marketplaces.json");

/* ---------- Reading package files from GitHub or a local folder ---------- */

export interface Reader {
  label: string;
  list(dir: string): Promise<{ name: string; type: "file" | "dir" }[]>;
  read(path: string): Promise<string | undefined>;
  /** A reader rooted at a sub-path. Rejects paths that leave this reader's root. */
  sub(path: string): Reader;
}

/** Normalizes a package-relative path and refuses anything that escapes the root. */
export function safePath(p: string): string {
  const n = posix.normalize(p.replace(/\\/g, "/").replace(/^\.\//, "")).replace(/\/$/, "");
  if (n === "." || n === "") return "";
  if (n.startsWith("../") || n === ".." || posix.isAbsolute(n) || /^[A-Za-z]:/.test(n)) throw new Error(`path escapes the package root: ${p}`);
  return n;
}

export function localReader(root: string, label = root): Reader {
  const base = realpathSync(root);
  const inside = (p: string) => {
    const abs = resolve(base, safePath(p));
    if (!existsSync(abs)) return undefined;
    const real = realpathSync(abs);
    if (real !== base && !real.startsWith(base + sep)) throw new Error(`path resolves outside the package: ${p}`);
    return real;
  };
  return {
    label,
    async list(dir) {
      const abs = inside(dir);
      if (!abs || !statSync(abs).isDirectory()) return [];
      return readdirSync(abs, { withFileTypes: true }).map((d) => ({ name: d.name, type: d.isDirectory() ? "dir" : "file" }));
    },
    async read(path) {
      const abs = inside(path);
      return abs && statSync(abs).isFile() ? readFileSync(abs, "utf8") : undefined;
    },
    sub(path) {
      const abs = inside(path);
      if (!abs) throw new Error(`${label}: ${path} not found`);
      return localReader(abs, `${label}/${safePath(path)}`);
    },
  };
}

async function gh(path: string): Promise<unknown> {
  try {
    const { stdout } = await run("gh", ["api", path], { maxBuffer: 8 * 1024 * 1024 });
    return JSON.parse(stdout);
  } catch (err) {
    const msg = String((err as { stderr?: string }).stderr ?? (err as Error).message);
    if (/404|Not Found/.test(msg)) return undefined;
    throw new Error(msg.split("\n")[0].slice(0, 200));
  }
}

export function githubReader(repo: string, ref?: string, base = ""): Reader {
  const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const at = (p: string) => [safePath(base), safePath(p)].filter(Boolean).join("/");
  return {
    label: `${repo}${ref ? `#${ref}` : ""}${base ? `/${safePath(base)}` : ""}`,
    async list(dir) {
      const r = await gh(`repos/${repo}/contents/${at(dir)}${q}`);
      return Array.isArray(r) ? r.map((f: { name: string; type: string }) => ({ name: f.name, type: f.type === "dir" ? "dir" : "file" })) : [];
    },
    async read(path) {
      const r = (await gh(`repos/${repo}/contents/${at(path)}${q}`)) as { content?: string } | undefined;
      return r?.content ? Buffer.from(r.content, "base64").toString("utf8") : undefined;
    },
    sub(path) {
      return githubReader(repo, ref, at(path));
    },
  };
}

/* ---------- Marketplace catalogs ---------- */

export type PluginSource = string | { source: "github"; repo: string; path?: string; ref?: string } | { source: string; [k: string]: unknown };

export interface CatalogPlugin {
  name: string;
  source: PluginSource;
  description?: string;
  version?: string;
  keywords?: string[];
  category?: string;
}

export interface Marketplace {
  name: string;
  owner: { name: string; email?: string };
  metadata?: { description?: string; version?: string; pluginRoot?: string };
  plugins: CatalogPlugin[];
}

export interface MarketplaceEntry {
  name: string;
  from: { kind: "github"; repo: string; ref?: string } | { kind: "local"; path: string };
  catalog: Marketplace;
  fetchedAt: string;
}

const NAME = /^[a-z0-9](?:[a-z0-9]|[-.](?=[a-z0-9])){0,63}$/;

export function parseMarketplace(raw: string, where: string): Marketplace {
  let m: Marketplace;
  try {
    m = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(`${where}: marketplace.json is not valid JSON`);
  }
  if (!m || typeof m !== "object") throw new Error(`${where}: marketplace.json must be an object`);
  if (typeof m.name !== "string" || !NAME.test(m.name)) throw new Error(`${where}: marketplace name must be kebab-case (letters, digits, - and .)`);
  if (!m.owner || typeof m.owner.name !== "string") throw new Error(`${where}: marketplace owner.name is required`);
  if (!Array.isArray(m.plugins)) throw new Error(`${where}: marketplace plugins must be an array`);
  m.plugins = m.plugins.filter((p) => p && typeof p.name === "string" && p.source !== undefined);
  return m;
}

function registry(): Record<string, MarketplaceEntry> {
  if (!existsSync(REGISTRY)) return {};
  try {
    return JSON.parse(readFileSync(REGISTRY, "utf8"));
  } catch {
    return {};
  }
}

function saveRegistry(r: Record<string, MarketplaceEntry>): void {
  mkdirSync(join(ROOT, ".roundtable"), { recursive: true });
  writeFileSync(REGISTRY, `${JSON.stringify(r, null, 2)}\n`);
}

function readerFor(from: MarketplaceEntry["from"]): Reader {
  return from.kind === "github" ? githubReader(from.repo, from.ref) : localReader(from.path, relative(ROOT, from.path) || ".");
}

/** Where a marketplace lives: owner/repo[#ref], a GitHub URL, or a local folder. */
export function parseSource(spec: string): MarketplaceEntry["from"] {
  const s = spec.trim();
  const local = isAbsolute(s) ? s : resolve(ROOT, s);
  if (/^(\.|\/|[A-Za-z]:)/.test(s) || existsSync(local)) {
    if (!existsSync(local)) throw new Error(`no folder at ${s}`);
    return { kind: "local", path: local };
  }
  const m = s.replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").match(/^([\w.-]+\/[\w.-]+)(?:#(.+))?$/);
  if (!m) throw new Error(`not a marketplace source: ${s} (use owner/repo, owner/repo#ref or a local folder)`);
  return { kind: "github", repo: m[1], ref: m[2] };
}

/** Reads a marketplace catalog and registers it under its own name, like `copilot plugin marketplace add`. */
export async function addMarketplace(spec: string): Promise<MarketplaceEntry> {
  const from = parseSource(spec);
  const reader = readerFor(from);
  let raw: string | undefined;
  for (const f of MARKETPLACE_FILES) if ((raw = await reader.read(f))) break;
  if (!raw) throw new Error(`${reader.label} has no ${MARKETPLACE_FILES[0]}`);
  const catalog = parseMarketplace(raw, reader.label);
  const entry: MarketplaceEntry = { name: catalog.name, from, catalog, fetchedAt: new Date().toISOString() };
  const r = registry();
  r[catalog.name] = entry;
  saveRegistry(r);
  return entry;
}

export function removeMarketplace(name: string): boolean {
  const r = registry();
  if (!r[name]) return false;
  delete r[name];
  saveRegistry(r);
  return true;
}

/** Registered marketplaces. Local folders listed in the config's `marketplaces` are re-read every time. */
export async function listMarketplaces(): Promise<MarketplaceEntry[]> {
  for (const spec of loadConfig().marketplaces ?? []) {
    try {
      const from = parseSource(spec);
      if (from.kind === "local") await addMarketplace(spec);
      else if (!Object.values(registry()).some((e) => e.from.kind === "github" && e.from.repo === from.repo)) await addMarketplace(spec);
    } catch (err) {
      console.error(`[marketplace] ${spec}: ${(err as Error).message}`);
    }
  }
  return Object.values(registry());
}

/* ---------- Squad plugins ---------- */

export interface SquadPlan {
  label?: string;
  description?: string;
  team: { agent: string; veto?: boolean; duty?: "edge-cases" | "readiness"; brief?: string; nick?: string; role?: string; short?: string; color?: string }[];
}

export interface PluginManifest {
  name: string;
  version?: string;
  description?: string;
  agentPlugins: boolean;
  /** Legacy Copilot plugins name their agent folder(s) in the manifest. */
  agentDirs: string[];
  squad?: SquadPlan;
  warnings: string[];
}

/**
 * Validates plugin.json. Agent Plugins manifests follow the spec: a closed set of top-level fields (unknown
 * ones are reported and ignored), a constrained name, and client data only under `extensions`.
 * Manifests without an Agent Plugins $schema are treated as legacy Copilot plugins.
 */
export function readManifest(raw: string, where: string): PluginManifest {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(`${where}: plugin.json is not valid JSON`);
  }
  if (!m || typeof m !== "object" || Array.isArray(m)) throw new Error(`${where}: plugin.json must be a JSON object`);
  const warnings: string[] = [];
  const schema = m.$schema;
  const agentPlugins = typeof schema === "string" && schema.startsWith("https://agent-plugins.org/schemas/");
  if (agentPlugins && !SCHEMAS.includes(schema as string)) throw new Error(`${where}: unsupported Agent Plugins version ${schema}`);
  if (typeof m.name !== "string" || !m.name) throw new Error(`${where}: plugin name is required`);
  if (agentPlugins && !NAME.test(m.name)) throw new Error(`${where}: plugin name "${m.name}" must be 1-64 lowercase letters, digits, - or . (no -- or ..)`);
  for (const f of ["version", "description", "homepage", "repository", "license"]) {
    if (m[f] !== undefined && typeof m[f] !== "string") throw new Error(`${where}: ${f} must be a string`);
  }
  if (m.keywords !== undefined && !(Array.isArray(m.keywords) && m.keywords.every((k) => typeof k === "string"))) throw new Error(`${where}: keywords must be strings`);
  if (m.author !== undefined) {
    const a = m.author as Record<string, unknown>;
    if (!a || typeof a !== "object" || Object.entries(a).some(([k, v]) => !["name", "email", "url"].includes(k) || typeof v !== "string"))
      throw new Error(`${where}: author may only have name, email and url strings`);
  }
  let agentDirs = ["agents"];
  if (agentPlugins) {
    for (const k of Object.keys(m)) if (!MANIFEST_FIELDS.includes(k)) warnings.push(`ignored unknown manifest field "${k}"`);
    agentDirs = ["com.github.copilot/agents"];
  } else if (m.agents !== undefined) {
    agentDirs = [m.agents].flat().filter((d): d is string => typeof d === "string");
  }

  let squad: SquadPlan | undefined;
  const ext = m.extensions;
  if (ext !== undefined && (typeof ext !== "object" || Array.isArray(ext) || ext === null)) warnings.push("ignored extensions: not an object");
  else if (agentPlugins && ext) {
    const ours = (ext as Record<string, unknown>)[NAMESPACE] as { squad?: SquadPlan } | undefined;
    if (ours?.squad) squad = checkPlan(ours.squad, where);
  }
  return { name: m.name, version: m.version as string | undefined, description: m.description as string | undefined, agentPlugins, agentDirs, squad, warnings };
}

function checkPlan(plan: SquadPlan, where: string): SquadPlan {
  const at = `${where}: extensions["${NAMESPACE}"].squad`;
  if (!Array.isArray(plan.team) || plan.team.length < 2 || plan.team.length > 7) throw new Error(`${at}.team needs 2 to 7 seats`);
  for (const t of plan.team) {
    if (!t || typeof t.agent !== "string") throw new Error(`${at}: every seat needs an agent`);
    if (t.duty && !["edge-cases", "readiness"].includes(t.duty)) throw new Error(`${at}: duty must be edge-cases or readiness`);
  }
  if (plan.team.filter((t) => t.veto).length > 2) throw new Error(`${at}: at most two seats may hold a veto`);
  return plan;
}

/** Catalog entries Roundtable offers as squads. Other plugins in the same marketplace are left alone. */
export function isSquadPlugin(p: CatalogPlugin): boolean {
  return p.category === "squad" || (p.keywords ?? []).includes("roundtable-squad");
}

/** Finds `plugin@marketplace` (or a unique plugin name) in the registered marketplaces. */
export function findPlugin(id: string, entries: MarketplaceEntry[]): { entry: MarketplaceEntry; plugin: CatalogPlugin } {
  const [name, market] = id.split("@");
  const hits = entries.flatMap((entry) => entry.catalog.plugins.filter((p) => p.name === name && (!market || entry.name === market)).map((plugin) => ({ entry, plugin })));
  if (!hits.length) throw new Error(`no plugin ${id} in ${entries.map((e) => e.name).join(", ") || "any registered marketplace"}`);
  if (hits.length > 1) throw new Error(`${name} is in several marketplaces; use ${hits.map((h) => `${name}@${h.entry.name}`).join(" or ")}`);
  return hits[0];
}

/** Resolves a catalog entry's `source` to a reader for the plugin directory. */
export function pluginReader(entry: MarketplaceEntry, plugin: CatalogPlugin): Reader {
  const src = plugin.source;
  if (typeof src === "string") {
    const root = entry.catalog.metadata?.pluginRoot;
    const path = root && !src.startsWith("./") && !src.includes("/") ? posix.join(safePath(root), safePath(src)) : safePath(src);
    return readerFor(entry.from).sub(path);
  }
  if (src.source === "github" && typeof src.repo === "string") return githubReader(src.repo, src.ref as string | undefined, (src.path as string | undefined) ?? "");
  throw new Error(`${plugin.name}: source type "${src.source}" is not supported here; use a path or a github source`);
}

/**
 * Reads a squad plugin: the manifest, its Copilot agents (cached under `cacheDir` so profiles load like
 * local ones), and the seating plan. Without a plan, every model-invocable agent takes a seat.
 */
export async function readSquadPlugin(reader: Reader, id: string, cacheDir: string): Promise<{ squad: SquadConfig; warnings: string[]; skipped: string[] }> {
  const raw = await reader.read("plugin.json");
  if (!raw) throw new Error(`${reader.label}: no plugin.json at the plugin root`);
  const manifest = readManifest(raw, id);

  const agents: (RepoAgent & { fm: Record<string, unknown> })[] = [];
  rmSync(cacheDir, { recursive: true, force: true });
  mkdirSync(cacheDir, { recursive: true });
  for (const dir of manifest.agentDirs) {
    for (const f of (await reader.list(dir)).filter((x) => x.type === "file" && x.name.endsWith(".agent.md")).slice(0, 20)) {
      const text = await reader.read(`${safePath(dir)}/${f.name}`);
      if (!text) continue;
      const fm = frontmatter(text);
      const file = join(cacheDir, f.name);
      writeFileSync(file, text);
      agents.push({ name: f.name.replace(/\.agent\.md$/, ""), path: `${safePath(dir)}/${f.name}`, description: String(fm.description ?? ""), hidden: fm["disable-model-invocation"] === true, file, fm });
    }
  }
  if (!agents.length && !manifest.squad) throw new Error(`${id} has no Copilot agents in ${manifest.agentDirs.join(" or ")}, so it isn't a squad`);

  const cfg = loadConfig();
  const taken = new Set<string>([cfg.mediator.nick.toLowerCase(), ...cfg.squads.product.team.map((m) => m.nick.toLowerCase())]);
  const seat = (a: RepoAgent, i: number, t: Partial<SquadPlan["team"][number]> = {}): MemberConfig => {
    const nick = t.nick ?? repoNick(a.name, taken);
    taken.add(nick.toLowerCase());
    return {
      agent: a.name,
      profile: relative(ROOT, a.file).replace(/\\/g, "/"),
      nick,
      role: t.role ?? repoRole(a.name.replace(/-bot$/, "")),
      veto: t.veto ?? false,
      ...(t.duty ? { duty: t.duty } : {}),
      ...(t.brief ? { brief: t.brief } : {}),
      short: t.short ?? initials(nick),
      color: t.color ?? PALETTE[i % PALETTE.length],
    };
  };
  const skipped: string[] = [];
  const team = manifest.squad
    ? planTeam(manifest.squad, agents, seat, `${id} plugin.json`)
    : autoTeam(
        agents
          .filter((a) => (a.hidden ? (skipped.push(a.name), false) : true))
          .slice(0, 6)
          .map((a, i) => seat(a, i, { veto: /review|secur|safety|legal|complian/i.test(`${a.name} ${a.description}`) })),
      );
  return {
    squad: {
      label: manifest.squad?.label ?? manifest.name,
      description: manifest.squad?.description ?? manifest.description,
      source: { plugin: id, version: manifest.version },
      team,
    },
    warnings: manifest.warnings,
    skipped,
  };
}

/** Installs `plugin@marketplace` as a squad and registers it under that id. */
export async function installSquad(id: string): Promise<{ name: string; squad: SquadConfig; warnings: string[]; skipped: string[] }> {
  const { entry, plugin } = findPlugin(id, await listMarketplaces());
  const full = `${plugin.name}@${entry.name}`;
  const cache = join(ROOT, ".roundtable", "plugins", entry.name, plugin.name);
  const r = await readSquadPlugin(pluginReader(entry, plugin), full, cache);
  registerSquad(full, r.squad);
  return { name: full, ...r };
}
