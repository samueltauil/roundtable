import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyChange, envLocked, readSettings, sanitize, traitsPrompt, writeSettings } from "../src/settings.ts";

test("settings keep only known fields with sane values", () => {
  const s = sanitize({
    irc: { host: " irc.example.net ", port: "6697", tls: true, channel: "no-hash", nickSuffix: "_rt", sasl: { account: "rtbot", password: "" }, extra: 1 },
    debate: { maxRounds: 99, typingDelay: false },
    model: "",
    traits: { QABot: ["Curious", "Curious", "line\nwith\tcontrol", "x".repeat(400), "a", "b", "c", "d"], "bad nick": ["Curious"] },
    other: true,
  });
  assert.deepEqual(s.irc, { host: "irc.example.net", port: 6697, tls: true, nickSuffix: "_rt" });
  assert.deepEqual(s.debate, { typingDelay: false });
  assert.equal(s.model, undefined);
  assert.deepEqual(Object.keys(s.traits ?? {}), ["qabot"]);
  const qa = s.traits!.qabot;
  assert.equal(qa.length, 6);
  assert.equal(qa[1], "line with control");
  assert.equal(qa[2].length, 140);
  assert.equal((s as Record<string, unknown>).other, undefined);
});

test("a temperament expands presets, keeps the person's own lines and is empty when unset", () => {
  const s = sanitize({ traits: { SecBot: ["no late-friday changes", "Prefers threat models drawn on a whiteboard"] } });
  const p = traitsPrompt("SECBOT", s);
  assert.match(p, /## Temperament at this table/);
  assert.match(p, /- No late-Friday changes: You object to risky releases/);
  assert.match(p, /- Prefers threat models drawn on a whiteboard/);
  assert.equal(traitsPrompt("PMBot", s), "");
});

test("a change from the page keeps secrets left out, clears them when empty, and removes empty temperaments", () => {
  const cur = sanitize({ irc: { host: "a", password: "pw", sasl: { account: "rt", password: "s" } }, traits: { qabot: ["Curious"], pmbot: ["Validates"] } });
  const kept = applyChange(cur, { irc: { host: "b", sasl: { account: "rt" } }, traits: { QABot: [] } });
  assert.deepEqual(kept.irc, { host: "b", password: "pw", sasl: { account: "rt", password: "s" } });
  assert.deepEqual(kept.traits, { pmbot: ["Validates"] });
  const cleared = applyChange(cur, { irc: { password: "", sasl: null } });
  assert.deepEqual(cleared.irc, { host: "a" });
  assert.throws(() => applyChange(cur, { irc: { sasl: { account: "other" } } }), /password for the other account/);
});

test("settings round-trip through the file, and env variables lock their fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-settings-"));
  try {
    const path = join(dir, "s.json");
    assert.deepEqual(readSettings(path), {});
    writeSettings({ irc: { host: "irc.example.net", sasl: { account: "rt", password: "pw" } }, traits: { PMBot: ["Validates"] } }, path);
    const back = readSettings(path);
    assert.equal(back.irc?.sasl?.password, "pw");
    assert.deepEqual(back.traits, { pmbot: ["Validates"] });
    assert.deepEqual(envLocked({ IRC_HOST: "x", IRC_TLS: "", ROUNDTABLE_MODEL: "m" }), { "irc.host": "IRC_HOST", model: "ROUNDTABLE_MODEL" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
