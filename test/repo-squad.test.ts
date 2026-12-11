import { test } from "node:test";
import assert from "node:assert/strict";
import { repoNick, repoRole } from "../src/repo-squad.ts";

test("repo agent names become unique IRC nicks", () => {
  const taken = new Set(["pmbot", "systemnetreview"]);
  assert.equal(repoNick("extensions-reviewer", taken), "ExtensionsReviewer");
  assert.equal(repoNick("system-net-review", taken), "SystemNetReview2");
  assert.equal(repoNick("1st-pass", taken), "Agent1stPass");
  assert.ok(repoNick("a-very-long-agent-name-for-testing", taken).length <= 20);
});

test("repo agent names become readable roles", () => {
  assert.equal(repoRole("system-net-review"), "system net reviewer");
  assert.equal(repoRole("security_auditor"), "security auditor");
});
