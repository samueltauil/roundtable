import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, loadConfig } from "../src/config.ts";
import { LOCAL_DIR, addSquadToCatalog, catalogLayout, contributeSquad, deleteLocalSquad, type GitHubApi } from "../src/local-squads.ts";
import { localReader, readSquadPlugin } from "../src/marketplace.ts";
import { createAgent, listAgents, saveSquad } from "../src/squads.ts";

test("a designed squad is saved as a self-contained local plugin that reads back like a marketplace squad", async () => {
  const id = Math.random().toString(36).slice(2, 7);
  const name = `zz-test-${id}`;
  const nick = `Zz${id.replace(/\d/g, "")}Bot`.slice(0, 16);
  const cache = mkdtempSync(join(tmpdir(), "rt-local-test-"));
  try {
    const agent = createAgent({ nick, role: "tester", goal: "Checks local squads.", veto: true }, join(LOCAL_DIR, name, "agents"));
    assert.equal(existsSync(join(ROOT, ".github", "agents", `${agent.agent}.agent.md`)), false, "new personas stay out of the repo");
    assert.ok(listAgents().some((a) => a.agent === agent.agent && a.profile), "and can be reused by later squads");

    saveSquad(name, "Zz test squad", "A test.", [{ agent: "pm-bot" }, { agent: agent.agent, duty: "readiness" }], { request: "a tester and a PM", requestedBy: "alice" });
    const sq = loadConfig().squads[name];
    assert.equal(sq.source?.local?.request, "a tester and a PM");
    assert.equal(sq.team[0].profile, undefined, "built-in personas still load from .github/agents");
    assert.match(sq.team[1].profile ?? "", /^\.roundtable\/local\/zz-test-\w+\/agents\//);

    const plan = JSON.parse(readFileSync(join(LOCAL_DIR, name, "roundtable.json"), "utf8"));
    assert.deepEqual(Object.keys(plan.seats[1]).sort(), ["agent", "color", "duty", "nick", "role", "short", "veto"]);
    const back = await readSquadPlugin(localReader(join(LOCAL_DIR, name)), `${name}@x`, cache);
    assert.deepEqual(back.squad.team.map((m) => [m.nick, m.veto, m.duty]), [["PMBot", false, undefined], [nick, true, "readiness"]]);
  } finally {
    if (loadConfig().squads[name]) deleteLocalSquad(name);
    rmSync(join(LOCAL_DIR, name), { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  }
  assert.equal(existsSync(join(LOCAL_DIR, name)), false);
});

test("a proposed squad's catalog entry follows the marketplace's own style", () => {
  const manifest = { name: "mid", description: "d", version: "1.0.0", keywords: ["roundtable-squad"], category: "squad", extra: "ignored" };
  // The template's generated catalog: ./plugins/<folder>, sorted by folder, two-space indent.
  const tpl = JSON.stringify({ name: "m", owner: { name: "o" }, plugins: [{ name: "alpha", source: "./plugins/alpha" }, { name: "zeta", source: "./plugins/zeta" }] }, null, 2) + "\n";
  const out = JSON.parse(addSquadToCatalog(tpl, catalogLayout(tpl), "mid", manifest));
  assert.deepEqual(out.plugins.map((p: { source: string }) => p.source), ["./plugins/alpha", "./plugins/mid", "./plugins/zeta"]);
  assert.deepEqual(out.plugins[1], { name: "mid", source: "./plugins/mid", description: "d", version: "1.0.0", keywords: ["roundtable-squad"], category: "squad" });
  assert.equal(JSON.parse(addSquadToCatalog(JSON.stringify(out), catalogLayout(JSON.stringify(out)), "mid", { ...manifest, version: "2.0.0" })).plugins.length, 3, "proposing again replaces the entry");

  // A hand-kept catalog: bare names under metadata.pluginRoot, unsorted, four-space indent, no final newline.
  const hand = JSON.stringify({ name: "m", owner: { name: "o" }, metadata: { pluginRoot: "./teams" }, plugins: [{ name: "zed", source: "zed" }, { name: "abe", source: "abe" }] }, null, 4);
  const layout = catalogLayout(hand);
  assert.deepEqual([layout.pluginsDir, layout.sourceStyle, layout.order, layout.indent, layout.finalNewline], ["teams", "name", "append", "    ", false]);
  const text = addSquadToCatalog(hand, layout, "mid", manifest);
  assert.deepEqual(JSON.parse(text).plugins.map((p: { source: string }) => p.source), ["zed", "abe", "mid"]);
  assert.ok(text.includes('\n            "name": "mid"') && !text.endsWith("\n"));
});

/** A fake GitHub for someone else's marketplace: acme/agent-market, Claude-style layout, a PR template. */
function fakeGitHub(opts: { push: boolean; rulesBlockBranches?: boolean }) {
  const calls: { method: string; path: string; body?: any }[] = [];
  const b64 = (s: string) => ({ content: Buffer.from(s).toString("base64") });
  const catalog = JSON.stringify({ name: "agent-market", owner: { name: "Acme" }, plugins: [{ name: "zeta-tools", source: "./extensions/zeta-tools" }, { name: "alpha", source: "./extensions/alpha" }] }, null, 4) + "\n";
  const nope = () => Promise.reject(new Error("HTTP 404: Not Found"));
  const api: GitHubApi = async (method: string, path: string, body?: unknown): Promise<any> => {
    calls.push({ method, path, body });
    const p = path.replace(/\?ref=trunk$/, "");
    const key = `${method} ${p}`;
    if (key === "GET user") return { login: "me" };
    if (key === "GET repos/acme/agent-market") return { default_branch: "trunk", permissions: { push: opts.push }, allow_forking: true };
    if (key === "GET repos/acme/agent-market/contents/.claude-plugin/marketplace.json") return b64(catalog);
    if (key === "GET repos/acme/agent-market/contents/extensions/zeta-tools/.claude-plugin/plugin.json") return b64("{}");
    if (key === "GET repos/acme/agent-market/contents/.github/pull_request_template.md") return b64("## Checklist\n- [ ] I tried it\n");
    if (key === "GET repos/acme/agent-market/git/ref/heads/trunk") return { object: { sha: "base1" } };
    if (key === "GET repos/acme/agent-market/git/commits/base1") return { tree: { sha: "tree0" } };
    if (key === "POST repos/acme/agent-market/forks") return { full_name: "me/agent-market-1", default_branch: "trunk" };
    if (key === "GET repos/me/agent-market-1/git/ref/heads/trunk") return { object: { sha: "base1" } };
    if (key === "POST repos/me/agent-market-1/merge-upstream") return {};
    if (/^POST repos\/[^/]+\/[^/]+\/git\/trees$/.test(key)) return { sha: "t1" };
    if (/^POST repos\/[^/]+\/[^/]+\/git\/commits$/.test(key)) return { sha: "c1" };
    if (key === "POST repos/acme/agent-market/git/refs") return opts.push && !opts.rulesBlockBranches ? {} : Promise.reject(new Error("Repository rule violations found"));
    if (key === "POST repos/me/agent-market-1/git/refs") return {};
    if (key.startsWith("GET repos/acme/agent-market/pulls?")) return [];
    if (key === "POST repos/acme/agent-market/pulls") return { html_url: "https://github.com/acme/agent-market/pull/7", number: 7 };
    return nope();
  };
  return { api, calls };
}

async function withLocalTeam(run: (name: string) => Promise<void>) {
  const name = `zz-test-${Math.random().toString(36).slice(2, 7)}`;
  saveSquad(name, "Zz contrib squad", "A test.", [{ agent: "pm-bot" }, { agent: "review-bot", duty: "readiness" }], { request: "two seats" });
  try {
    await run(name);
  } finally {
    deleteLocalSquad(name);
  }
}

test("proposing to someone else's marketplace forks it and follows its layout and PR template", () =>
  withLocalTeam(async (name) => {
    const gh = fakeGitHub({ push: false });
    const r = await contributeSquad(name, "acme/agent-market", gh.api, async () => {});
    assert.equal(r.head, "me/agent-market-1", "uses the fork GitHub returned, whatever it's called");
    const tree = gh.calls.find((c) => c.method === "POST" && c.path === "repos/me/agent-market-1/git/trees")!.body.tree as { path: string; content: string }[];
    const paths = tree.map((t) => t.path);
    assert.ok(paths.includes(`extensions/${name}/.claude-plugin/plugin.json`) && paths.includes(`extensions/${name}/roundtable.json`) && paths.includes(`extensions/${name}/agents/pm-bot.agent.md`));
    assert.equal(JSON.parse(tree.find((t) => t.path.endsWith(".claude-plugin/plugin.json"))!.content).category, undefined);
    const cat = tree.find((t) => t.path === ".claude-plugin/marketplace.json")!.content;
    assert.deepEqual(JSON.parse(cat).plugins.map((p: { source: string }) => p.source), ["./extensions/zeta-tools", "./extensions/alpha", `./extensions/${name}`]);
    assert.ok(cat.includes('\n    "plugins"'), "keeps the catalog's indentation");
    const pr = gh.calls.find((c) => c.method === "POST" && c.path === "repos/acme/agent-market/pulls")!.body;
    assert.deepEqual([pr.head, pr.base, pr.maintainer_can_modify], [`me:add-squad-${name}`, "trunk", true]);
    assert.match(pr.body, /## Checklist\n- \[ \] I tried it/);
    assert.equal(loadConfig().squads[name].source?.local?.contribution?.number, 7);
    assert.ok(!gh.calls.some((c) => c.method === "POST" && c.path === "repos/acme/agent-market/git/refs"), "never tries to push without access");
  }));

test("with push access but rules that refuse new branches, it falls back to a fork", () =>
  withLocalTeam(async (name) => {
    const gh = fakeGitHub({ push: true, rulesBlockBranches: true });
    const r = await contributeSquad(name, "acme/agent-market", gh.api, async () => {});
    assert.equal(r.head, "me/agent-market-1");
    assert.equal(gh.calls.find((c) => c.method === "POST" && c.path.endsWith("/pulls"))!.body.head, `me:add-squad-${name}`);
  }));