import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, loadConfig } from "../src/config.ts";
import { LOCAL_DIR, deleteLocalTeam, withTeamEntry } from "../src/local-teams.ts";
import { localReader, readSquadPlugin } from "../src/marketplace.ts";
import { createAgent, listAgents, saveSquad } from "../src/squads.ts";

test("a designed team is saved as a self-contained local plugin that reads back like a marketplace team", async () => {
  const id = Math.random().toString(36).slice(2, 7);
  const name = `zz-test-${id}`;
  const nick = `Zz${id.replace(/\d/g, "")}Bot`.slice(0, 16);
  const cache = mkdtempSync(join(tmpdir(), "rt-local-test-"));
  try {
    const agent = createAgent({ nick, role: "tester", goal: "Checks local teams.", veto: true }, join(LOCAL_DIR, name, "agents"));
    assert.equal(existsSync(join(ROOT, ".github", "agents", `${agent.agent}.agent.md`)), false, "new personas stay out of the repo");
    assert.ok(listAgents().some((a) => a.agent === agent.agent && a.profile), "and can be reused by later teams");

    saveSquad(name, "Zz test team", "A test.", [{ agent: "pm-bot" }, { agent: agent.agent, duty: "readiness" }], { request: "a tester and a PM", requestedBy: "alice" });
    const sq = loadConfig().squads[name];
    assert.equal(sq.source?.local?.request, "a tester and a PM");
    assert.equal(sq.team[0].profile, undefined, "built-in personas still load from .github/agents");
    assert.match(sq.team[1].profile ?? "", /^\.roundtable\/local\/zz-test-\w+\/agents\//);

    const plan = JSON.parse(readFileSync(join(LOCAL_DIR, name, "roundtable.json"), "utf8"));
    assert.deepEqual(Object.keys(plan.team[1]).sort(), ["agent", "color", "duty", "nick", "role", "short", "veto"]);
    const back = await readSquadPlugin(localReader(join(LOCAL_DIR, name)), `${name}@x`, cache);
    assert.deepEqual(back.squad.team.map((m) => [m.nick, m.veto, m.duty]), [["PMBot", false, undefined], [nick, true, "readiness"]]);
  } finally {
    if (loadConfig().squads[name]) deleteLocalTeam(name);
    rmSync(join(LOCAL_DIR, name), { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  }
  assert.equal(existsSync(join(LOCAL_DIR, name)), false);
});

test("a proposed team's catalog entry is added or replaced in folder order, like generate-marketplace.mjs", () => {
  const cat = { name: "m", owner: { name: "o" }, plugins: [{ name: "alpha", source: "./plugins/alpha" }, { name: "zeta", source: "./plugins/zeta", version: "1.0.0" }] };
  const manifest = { name: "mid", description: "d", version: "1.0.0", keywords: ["roundtable-squad"], category: "squad", extra: "ignored" };
  const out = withTeamEntry(cat, "mid", manifest);
  assert.deepEqual(out.plugins.map((p) => p.source), ["./plugins/alpha", "./plugins/mid", "./plugins/zeta"]);
  assert.deepEqual(out.plugins[1], { name: "mid", source: "./plugins/mid", description: "d", version: "1.0.0", keywords: ["roundtable-squad"], category: "squad" });
  assert.equal(withTeamEntry(out, "mid", { ...manifest, version: "1.1.0" }).plugins.length, 3, "proposing again replaces the entry");
  assert.equal(cat.plugins.length, 2, "the input is not changed");
});
