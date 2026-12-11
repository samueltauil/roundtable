import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger.ts";
import { LessonBook, MAX_LESSONS } from "../src/lessons.ts";

const team = () => new Ledger({ members: ["A", "B", "C"] });

test("challenges list only unanswered counter-arguments on contested items", () => {
  const l = team();
  l.propose("A", "Offline mode", "users lose work on flaky wifi");
  l.object("B", "I1", "sync conflicts double the scope");
  assert.deepEqual(l.challenges("A").map((c) => [c.item.id, c.against.map((x) => x.by)]), [["I1", ["B"]]]);
  assert.equal(l.challenges("C").length, 0);
  l.hold("A", "I1", "conflicts are rare for single-user notes", { text: "conflicts double scope", from: "B" });
  assert.equal(l.challenges("A").length, 0);
});

test("a reflection that switches counts as a changed mind and keeps what was learned", () => {
  const l = team();
  l.propose("A", "Offline mode", "users lose work on flaky wifi");
  l.support("B", "I1", "field teams need it");
  l.object("C", "I1", "needs a conflict model we don't have");
  const before = l.revision;
  const r = l.object("B", "I1", "no conflict model means silent data loss", false, { text: "no conflict model yet", from: "C" });
  assert.ok(r.ok && r.note === "changed position");
  assert.equal(l.mindsChanged, 1);
  assert.deepEqual(l.items.get("I1")!.args.at(-1)!.learned, { text: "no conflict model yet", from: "C" });
  assert.ok(l.revision > before);
});

test("holding moves nothing and needs a stance", () => {
  const l = team();
  l.propose("A", "Offline mode", "users lose work on flaky wifi");
  const rev = l.revision;
  assert.ok(l.hold("A", "I1", "still worth it", { text: "x" }).ok);
  assert.equal(l.revision, rev);
  assert.equal(l.mindsChanged, 0);
  assert.equal(l.hold("C", "I1", "no stance", { text: "x" }).ok, false);
});

test("lessons merge near-duplicates, stay bounded and keep people's gate lessons", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-lessons-"));
  try {
    const book = new LessonBook(dir);
    const qa = { agent: "qa-bot" };
    book.add(qa, { text: "Ask who maintains a blocklist before backing one.", source: "gate", task: "t0" });
    const again = book.add(qa, { text: "Ask who maintains the blocklist before backing it.", source: "retro", task: "t1" });
    assert.equal(again.merged, true);
    assert.equal(again.lesson.seen, 2);
    assert.equal(again.lesson.source, "gate");
    const topics = [
      "Demand pagination limits on every list endpoint.",
      "Probe timezone handling with a daylight saving switch.",
      "Model retry storms when a dependency fails.",
      "Design empty states before the happy path.",
      "Verify locale formats for currency amounts.",
      "Require rate limit headers in responses.",
      "Cap uploaded file sizes server side.",
    ];
    for (const t of topics) book.add(qa, { text: t, source: "retro", task: t });
    const kept = book.load(qa);
    assert.equal(kept.length, MAX_LESSONS);
    assert.ok(kept.some((l) => l.source === "gate"));
    assert.match(book.prompt(qa), /What you learned in earlier debates/);
    assert.equal(book.forget(qa, 1), 1);
    assert.equal(book.forget(qa), MAX_LESSONS - 1);
    assert.equal(book.prompt(qa), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("repo agents keep separate lesson files from built-in ones", () => {
  assert.equal(LessonBook.key({ agent: "qa-bot" }), "qa-bot");
  assert.equal(LessonBook.key({ agent: "x", profile: ".roundtable/repos/dotnet__runtime/system-net-review.agent.md" }), "dotnet__runtime__system-net-review");
});
