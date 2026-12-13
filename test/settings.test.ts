import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_TEMPERAMENTS, applyChange, catalog, envLocked, readSettings, sanitize, temperamentPrompt, writeSettings } from "../src/settings.ts";

test("settings keep only known fields with sane values", () => {
  const s = sanitize({
    irc: { host: " irc.example.net ", port: "6697", tls: true, channel: "no-hash", nickSuffix: "_rt", sasl: { account: "rtbot", password: "" }, extra: 1 },
    debate: { maxRounds: 99, typingDelay: false },
    model: "",
    temperaments: [{ name: "Curious", description: "You probe.\nAlways." }, { name: "curious", description: "dup" }, { name: "x".repeat(50), description: "y".repeat(400) }, { name: "No description" }],
    other: true,
  });
  assert.deepEqual(s.irc, { host: "irc.example.net", port: 6697, tls: true, nickSuffix: "_rt" });
  assert.deepEqual(s.debate, { typingDelay: false });
  assert.equal(s.model, undefined);
  assert.deepEqual(s.temperaments?.map((t) => [t.name.length, t.description.length]), [[7, 18], [32, 200]]);
  assert.equal(s.temperaments?.[0].description, "You probe. Always.");
  assert.equal((s as Record<string, unknown>).other, undefined);
});

test("the starter catalog applies until edited, and a seat's temperament resolves against the catalog", () => {
  assert.equal(catalog({}), DEFAULT_TEMPERAMENTS);
  const p = temperamentPrompt("no late-friday changes", {});
  assert.match(p, /## Temperament at this table/);
  assert.match(p, /- No late-Friday changes: You object to risky releases/);
  assert.equal(temperamentPrompt(undefined, {}), "");
  // An attached name that was deleted from the catalog is dropped, not sent as free text.
  const edited = sanitize({ temperaments: [{ name: "Grumpy", description: "You sigh first, then help." }] });
  assert.equal(temperamentPrompt("Curious", edited), "");
  assert.match(temperamentPrompt("grumpy", edited), /- Grumpy: You sigh first/);
  assert.deepEqual(catalog(sanitize({ temperaments: [] })), []);
});

test("a change from the page keeps secrets left out, clears them when empty, and replaces the catalog", () => {
  const cur = sanitize({ irc: { host: "a", password: "pw", sasl: { account: "rt", password: "s" } } });
  const kept = applyChange(cur, { irc: { host: "b", sasl: { account: "rt" } }, temperaments: [{ name: "Calm", description: "You lower the temperature." }] });
  assert.deepEqual(kept.irc, { host: "b", password: "pw", sasl: { account: "rt", password: "s" } });
  assert.deepEqual(kept.temperaments, [{ name: "Calm", description: "You lower the temperature." }]);
  assert.equal(applyChange(kept, { model: "m" }).temperaments?.length, 1);
  const cleared = applyChange(cur, { irc: { password: "", sasl: null } });
  assert.deepEqual(cleared.irc, { host: "a" });
  assert.throws(() => applyChange(cur, { irc: { sasl: { account: "other" } } }), /password for the other account/);
});

test("settings round-trip through the file, and env variables lock their fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-settings-"));
  try {
    const path = join(dir, "s.json");
    assert.deepEqual(readSettings(path), {});
    writeSettings({ irc: { host: "irc.example.net", sasl: { account: "rt", password: "pw" } }, temperaments: [{ name: "Calm", description: "You lower the temperature." }] }, path);
    const back = readSettings(path);
    assert.equal(back.irc?.sasl?.password, "pw");
    assert.equal(back.temperaments?.[0].name, "Calm");
    assert.deepEqual(envLocked({ IRC_HOST: "x", IRC_TLS: "", ROUNDTABLE_MODEL: "m" }), { "irc.host": "IRC_HOST", model: "ROUNDTABLE_MODEL" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
