import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, loadTeamSkills } from "../src/config.ts";
import { NAMESPACE, isSquadPlugin, localReader, parseMarketplace, parseSource, readManifest, readSquadPlugin, safePath } from "../src/marketplace.ts";

const V1 = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

test("plugin paths cannot escape the package root", () => {
  assert.equal(safePath("./com.github.copilot/agents/"), "com.github.copilot/agents");
  assert.equal(safePath("a/../b"), "b");
  for (const bad of ["../x", "a/../../x", "/etc/passwd", "C:/Windows", "..\\x"]) assert.throws(() => safePath(bad), /escapes/);
  const r = localReader(join(ROOT, "test"));
  return assert.rejects(r.read("../../package.json"), /escapes/);
});

test("Agent Plugins manifests follow the spec: closed fields, valid names, known versions", () => {
  const m = readManifest(JSON.stringify({ $schema: V1, name: "my-squad", agents: "x", extensions: { [NAMESPACE]: { squad: { team: [{ agent: "a" }, { agent: "b", veto: true }] } } } }), "t");
  assert.equal(m.agentPlugins, true);
  assert.deepEqual(m.agentDirs, ["com.github.copilot/agents"]);
  assert.deepEqual(m.warnings, ['ignored unknown manifest field "agents"']);
  assert.equal(m.squad?.seats.length, 2, "an older plan that calls the seats `team` still reads");
  assert.throws(() => readManifest(JSON.stringify({ $schema: V1, name: "Bad--Name" }), "t"), /must be 1-64/);
  assert.throws(() => readManifest(JSON.stringify({ $schema: "https://agent-plugins.org/schemas/9.0.0/plugin.schema.json", name: "x" }), "t"), /unsupported/);
  const plan = (seats: object[]) => JSON.stringify({ $schema: V1, name: "x", extensions: { [NAMESPACE]: { squad: { seats } } } });
  assert.throws(() => readManifest(plan([{ agent: "a" }]), "t"), /2 to 7 seats/);
  assert.throws(() => readManifest(plan([{ agent: "a", veto: true }, { agent: "b", veto: true }, { agent: "c", veto: true }]), "t"), /at most two/);
  assert.deepEqual(readManifest(JSON.stringify({ name: "legacy", agents: ["custom/agents"] }), "t").agentDirs, ["custom/agents"]);
});

test("marketplace sources and catalogs", () => {
  assert.deepEqual(parseSource("octo/squads#v2"), { kind: "github", repo: "octo/squads", ref: "v2" });
  assert.deepEqual(parseSource("https://github.com/octo/squads.git"), { kind: "github", repo: "octo/squads", ref: undefined });
  assert.equal(parseSource(".").kind, "local");
  assert.throws(() => parseSource("not a source"), /not a marketplace source/);
  const cat = parseMarketplace(
    JSON.stringify({ name: "roundtable-squads", owner: { name: "samueltauil" }, plugins: [{ name: "lean-trio", source: "./plugins/lean-trio", category: "squad" }, { name: "skills-only", source: "./plugins/skills-only" }] }),
    "repo",
  );
  assert.equal(cat.name, "roundtable-squads");
  assert.deepEqual(cat.plugins.map(isSquadPlugin), [true, false]);
  assert.equal(isSquadPlugin({ name: "x", source: "./x", keywords: ["roundtable-squad"] }), true);
  assert.throws(() => parseMarketplace(JSON.stringify({ name: "Bad Name", owner: { name: "x" }, plugins: [] }), "repo"), /kebab-case/);
});

test("a squad plugin: its agents take seats and its skills are shared by every member", async () => {
  const pkg = mkdtempSync(join(tmpdir(), "rt-team-"));
  const cache = mkdtempSync(join(tmpdir(), "rt-team-cache-"));
  try {
    mkdirSync(join(pkg, "agents"));
    mkdirSync(join(pkg, "skills", "sdlc-conventions"), { recursive: true });
    writeFileSync(join(pkg, "plugin.json"), JSON.stringify({ name: "sdlc-agents", version: "1.0.0", description: "A delivery squad" }));
    writeFileSync(join(pkg, "agents", "planner.agent.md"), "---\ndescription: Plans the work\n---\nYou plan.");
    writeFileSync(join(pkg, "agents", "security-reviewer.agent.md"), "---\ndescription: Reviews for security\n---\nYou review.");
    writeFileSync(join(pkg, "agents", "router.agent.md"), "---\ndescription: Routes\ndisable-model-invocation: true\n---\nYou route.");
    writeFileSync(join(pkg, "skills", "sdlc-conventions", "SKILL.md"), `---\nname: sdlc-conventions\ndescription: How this squad delivers\n---\nEvery change ships behind a flag. ${"x".repeat(3000)}`);

    const { squad, skipped } = await readSquadPlugin(localReader(pkg), "sdlc-agents@test", cache);
    assert.deepEqual(skipped, ["router"]);
    assert.ok(squad.team.some((m) => m.nick === "Planner") && squad.team.some((m) => m.nick === "SecurityReviewer" && m.veto));
    assert.equal(squad.skills?.length, 1);

    const prompt = loadTeamSkills(squad.skills);
    assert.match(prompt, /## Squad skills/);
    assert.match(prompt, /### Skill: sdlc-conventions\nHow this squad delivers\nEvery change ships behind a flag/);
    assert.ok(prompt.length < 2000, "long skills are trimmed");
    assert.equal(loadTeamSkills(undefined), "");
  } finally {
    rmSync(pkg, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  }
});

test("a squad plugin seats its roundtable.json plan: plugin agents plus built-in personas", async () => {
  const pkg = mkdtempSync(join(tmpdir(), "rt-plan-"));
  const cache = mkdtempSync(join(tmpdir(), "rt-plan-cache-"));
  try {
    mkdirSync(join(pkg, "agents"));
    writeFileSync(join(pkg, "plugin.json"), JSON.stringify({ name: "fintech-launch", version: "1.0.0", description: "Money moves" }));
    writeFileSync(join(pkg, "agents", "ledger-bot.agent.md"), "---\ndescription: Keeps the books\n---\nYou reconcile.");
    writeFileSync(join(pkg, "agents", "compliance-bot.agent.md"), "---\ndescription: Regulator view\n---\nYou comply.");
    writeFileSync(
      join(pkg, "roundtable.json"),
      JSON.stringify({
        team: [
          { agent: "ledger-bot", nick: "LedgerBot", duty: "edge-cases" },
          { agent: "compliance-bot", nick: "ComplianceBot", veto: true, duty: "readiness" },
          { agent: "api-bot", brief: "Payments APIs must be idempotent." },
        ],
      }),
    );

    const { squad, warnings } = await readSquadPlugin(localReader(pkg), "fintech-launch@roundtable-squads", cache);
    assert.deepEqual(warnings, []);
    assert.equal(squad.source?.plugin, "fintech-launch@roundtable-squads");
    assert.deepEqual(squad.team.map((m) => m.nick), ["LedgerBot", "ComplianceBot", "APIBot"]);
    const compliance = squad.team.find((m) => m.nick === "ComplianceBot")!;
    assert.equal(compliance.veto, true);
    assert.equal(compliance.duty, "readiness");
    assert.match(compliance.profile ?? "", /compliance-bot\.agent\.md$/);
    const api = squad.team.find((m) => m.nick === "APIBot")!;
    assert.equal(api.profile, undefined, "api-bot resolves to the built-in persona");
    assert.match(api.brief ?? "", /idempotent/);

    writeFileSync(join(pkg, "roundtable.json"), JSON.stringify({ team: [{ agent: "ledger-bot" }, { agent: "ghost-bot" }] }));
    await assert.rejects(readSquadPlugin(localReader(pkg), "fintech-launch@x", cache), /ghost-bot/);
  } finally {
    rmSync(pkg, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  }
});