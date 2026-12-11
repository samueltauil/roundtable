import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger.ts";
import { SpecDraft } from "../src/spec.ts";

const members = ["PMBot", "APIBot", "UIBot", "QABot", "ReviewBot"];

function draft() {
  const l = new Ledger({ members, vetoHolders: ["QABot", "ReviewBot"] });
  const a = l.propose("APIBot", "Page save conflict detection", "silent overwrites lose work") as { ok: true; item: { id: string } };
  l.support("QABot", a.item.id, "data loss is the worst failure");
  l.support("UIBot", a.item.id, "a clear 409 message is cheap");
  const b = l.propose("PMBot", "Email and Slack notifications", "people come back") as { ok: true; item: { id: string } };
  l.object("APIBot", b.item.id, "SMTP and accounts are an infrastructure trap");
  l.concede("PMBot", b.item.id, "fair, the in-app feed is enough for now");
  const assignments = [{ item: a.item.id, title: "Page save conflict detection", owner: "APIBot", firstStep: "Implement the hash check on save." }];
  return new SpecDraft("001", "A team wiki with markdown pages", "Teams lose knowledge in chat threads and need one place to write it down.", "Git-backed wiki MVP.", assignments, l);
}

const happy = { name: "Stale save is refused", given: "a page last saved with hash abc", when: "a user saves with hash xyz", then: "the save is refused with a conflict message" };

test("specify enforces MUST/SHALL and complete scenarios, like strict validation", () => {
  const d = draft();
  assert.equal(d.specify("APIBot", "I1", "The system refuses stale saves.", [happy]).ok, false, "no modal verb");
  assert.equal(d.specify("UIBot", "I1", "System MUST refuse stale saves.", [happy]).ok, false, "only the owner specifies");
  assert.equal(d.specify("APIBot", "I1", "System MUST refuse stale saves.", [{ ...happy, then: "" }]).ok, false, "missing THEN");
  const r = d.specify("APIBot", "001-FR-001", "System MUST refuse a save whose base hash is stale.", [{ ...happy, given: "Given A page last saved with hash abc." }]);
  assert.ok(r.ok);
  assert.equal(d.requirements[0].scenarios[0].given, "a page last saved with hash abc", "leading keyword, article case and period are normalized");
  assert.equal(d.requirements[0].scenarios[0].id, "001-US1-AS1");
});

test("dropped debate items become non-goals with the argument that dropped them", () => {
  const d = draft();
  assert.equal(d.nonGoals.length, 1);
  assert.match(d.proposal(), /## Non-goals\n\n- Email and Slack notifications \(I2, withdrawn\)\. PMBot: fair, the in-app feed/);
});

test("readiness stays pending until a person decides", () => {
  const d = draft();
  d.recommend("ReviewBot", "not ready", "Nobody confirmed the storage layout.");
  assert.match(d.readiness("PMBot"), /\*\*Decision:\*\* pending/);
  d.decide("presenter", "ready", "Accepting the hash risk for the demo.");
  const r = d.readiness("PMBot");
  assert.match(r, /\*\*Decision:\*\* ready\n/);
  assert.match(r, /Decided by \(roles\):\*\* presenter \(human/);
  assert.match(r, /\| unknown — owner to provide \| Issue and channel history \| PMBot \|/);
});

test("rendered change passes openspec validate --strict and the feature parses as Gherkin", { timeout: 90_000 }, async () => {
  const d = draft();
  d.specify("APIBot", "I1", "System MUST refuse a save whose base hash is stale.", [happy]);
  assert.ok(d.addEdgeCase("QABot", "I1", { name: "Two saves in the same second", given: "two users load the same page", when: "both save within one second", then: "exactly one save succeeds" }).ok);
  const dir = mkdtempSync(join(tmpdir(), "rt-spec-"));
  try {
    d.write(dir, "PMBot");
    const v = await d.validate(dir);
    assert.ok(v.openspec.ok, v.openspec.output);
    assert.deepEqual([v.gherkin.ok, v.gherkin.scenarios], [true, 2]);
    const feature = readFileSync(d.paths(dir).feature, "utf8");
    assert.match(feature, /@001-US1-AS2 @001-FR-001 @edge-case\n  Scenario: Two saves in the same second/);
    const empty = draft();
    empty.write(dir, "PMBot");
    const bad = await empty.validate(dir);
    assert.equal(bad.openspec.ok, false, "a change with no specified requirements fails strict validation");
    assert.equal(bad.gherkin.ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
