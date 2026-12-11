import { test } from "node:test";
import assert from "node:assert/strict";
import { splitLine } from "../src/irc/bot.ts";

const join = (lines: string[]) => lines.map((l) => l.replace(/^… /, "").replace(/ …$/, "")).join(" ");

test("short lines are left alone", () => {
  assert.deepEqual(splitLine("Decision: ship it."), ["Decision: ship it."]);
});

test("long lines split at words with continuation markers and stay under the limit", () => {
  const text = `Decision: ${"conflict detection and sanitized rendering ".repeat(20).trim()}`;
  const lines = splitLine(text, 120);
  assert.ok(lines.length > 1);
  for (const l of lines) assert.ok(Buffer.byteLength(l) <= 120, l);
  assert.ok(!lines[0].startsWith("… ") && lines[0].endsWith(" …"));
  assert.ok(lines.at(-1)!.startsWith("… ") && !lines.at(-1)!.endsWith(" …"));
  assert.equal(join(lines), text);
});

test("a word longer than a line is cut and multibyte text stays under the byte limit", () => {
  const lines = splitLine(`see https://example.com/${"a".repeat(300)} — café ${"é".repeat(200)}`, 100);
  for (const l of lines) assert.ok(Buffer.byteLength(l) <= 100, l);
});
