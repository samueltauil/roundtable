import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../src/config.ts";
import { NAMESPACE, isSquadPlugin, localReader, parseMarketplace, parseSource, readManifest, readSquadPlugin, safePath } from "../src/marketplace.ts";

const V1 = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

test("plugin paths cannot escape the package root", () => {
  assert.equal(safePath("./com.github.copilot/agents/"), "com.github.copilot/agents");
  assert.equal(safePath("a/../b"), "b");
  for (const bad of ["../x", "a/../../x", "/etc/passwd", "C:/Windows", "..\\x"]) assert.throws(() => safePath(bad), /escapes/);
  const r = localReader(join(ROOT, "squads", "fintech-launch"));
  return assert.rejects(r.read("../../package.json"), /escapes/);
});

test("Agent Plugins manifests follow the spec: closed fields, valid names, known versions", () => {
  const m = readManifest(JSON.stringify({ $schema: V1, name: "my-squad", agents: "x", extensions: { [NAMESPACE]: { squad: { team: [{ agent: "a" }, { agent: "b", veto: true }] } } } }), "t");
  assert.equal(m.agentPlugins, true);
  assert.deepEqual(m.agentDirs, ["com.github.copilot/agents"]);
  assert.deepEqual(m.warnings, ['ignored unknown manifest field "agents"']);
  assert.equal(m.squad?.team.length, 2);
  assert.throws(() => readManifest(JSON.stringify({ $schema: V1, name: "Bad--Name" }), "t"), /must be 1-64/);
  assert.throws(() => readManifest(JSON.stringify({ $schema: "https://agent-plugins.org/schemas/9.0.0/plugin.schema.json", name: "x" }), "t"), /unsupported/);
  const plan = (team: object[]) => JSON.stringify({ $schema: V1, name: "x", extensions: { [NAMESPACE]: { squad: { team } } } });
  assert.throws(() => readManifest(plan([{ agent: "a" }]), "t"), /2 to 7 seats/);
  assert.throws(() => readManifest(plan([{ agent: "a", veto: true }, { agent: "b", veto: true }, { agent: "c", veto: true }]), "t"), /at most two/);
  assert.deepEqual(readManifest(JSON.stringify({ name: "legacy", agents: ["custom/agents"] }), "t").agentDirs, ["custom/agents"]);
});

test("marketplace sources and catalogs", () => {
  assert.deepEqual(parseSource("octo/squads#v2"), { kind: "github", repo: "octo/squads", ref: "v2" });
  assert.deepEqual(parseSource("https://github.com/octo/squads.git"), { kind: "github", repo: "octo/squads", ref: undefined });
  assert.equal(parseSource(".").kind, "local");
  assert.throws(() => parseSource("not a source"), /not a marketplace source/);
  const cat = parseMarketplace(readFileSync(join(ROOT, ".github", "plugin", "marketplace.json"), "utf8"), "repo");
  assert.equal(cat.name, "roundtable-squads");
  assert.ok(cat.plugins.length >= 2 && cat.plugins.every(isSquadPlugin));
  assert.equal(isSquadPlugin({ name: "x", source: "./x", keywords: ["roundtable-squad"] }), true);
  assert.equal(isSquadPlugin({ name: "x", source: "./x" }), false);
});

test("a squad plugin seats its plan: plugin agents plus built-in personas", async () => {
  const cache = mkdtempSync(join(tmpdir(), "rt-plugin-"));
  try {
    const { squad, warnings } = await readSquadPlugin(localReader(ROOT).sub("squads/fintech-launch"), "fintech-launch@roundtable-squads", cache);
    assert.deepEqual(warnings, []);
    assert.equal(squad.source?.plugin, "fintech-launch@roundtable-squads");
    const nicks = squad.team.map((m) => m.nick);
    assert.deepEqual(nicks, ["GrowthBot", "LedgerBot", "ComplianceBot", "APIBot"]);
    const compliance = squad.team.find((m) => m.nick === "ComplianceBot")!;
    assert.equal(compliance.veto, true);
    assert.equal(compliance.duty, "readiness");
    assert.match(compliance.profile ?? "", /compliance-bot\.agent\.md$/);
    assert.ok(squad.team.find((m) => m.nick === "APIBot")?.brief, "built-in seats can carry a squad brief");
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});
