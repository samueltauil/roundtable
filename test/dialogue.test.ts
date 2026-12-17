import { test } from "node:test";
import assert from "node:assert/strict";
import { addressedSay, Floor, mentioned, resolveNick, toSquad } from "../src/dialogue.ts";

const squad = ["APIBot", "QABot", "PMBot"];
const order = (f: Floor) => {
  const out: string[] = [];
  for (let t = f.next(); t; t = f.next()) out.push(`${t.nick}${t.extra ? "+" : ""}`);
  return out;
};

test("people address seats by nick, @nick or a leading 'Nick:', in order of appearance", () => {
  assert.deepEqual(mentioned("qabot: what would make you drop that? and @APIBot too", squad), ["QABot", "APIBot"]);
  assert.deepEqual(mentioned("the QABotics team ships", squad), []);
  assert.deepEqual(mentioned("ask PMBot.", squad), ["PMBot"]);
});

test("a line can address the whole squad", () => {
  assert.ok(toSquad("all: what is the riskiest item?"));
  assert.ok(toSquad("thoughts @squad?"));
  assert.ok(!toSquad("all good, carry on"));
});

test("reply_to resolves to a known nick only", () => {
  assert.equal(resolveNick("@qabot:", squad), "QABot");
  assert.equal(resolveNick("the QA person", squad), undefined);
  assert.equal(resolveNick(undefined, squad), undefined);
});

test("say directs only a leading address to another seat and keeps the rest of the message", () => {
  for (const prefix of ["APIBot:", "apibot,", "@apiBot", "@APIBot:"]) {
    assert.deepEqual(addressedSay(`${prefix} did @QABot confirm?`, squad, "PMBot"), { to: "APIBot", text: "did @QABot confirm?" });
  }
  for (const text of ["Ask @APIBot first.", "APIBot agreed.", "@APIBot2 why?", "Nobody: why?", "PMBot: why?", "APIBot:"]) {
    assert.deepEqual(addressedSay(text, squad, "PMBot"), { text });
  }
});

test("an explicit recipient wins, stripping only a matching prefix", () => {
  assert.deepEqual(addressedSay("@qabot why?", squad, "PMBot", "QABot"), { to: "QABot", text: "why?" });
  assert.deepEqual(addressedSay("APIBot: why?", squad, "PMBot", "QABot"), { to: "QABot", text: "APIBot: why?" });
});

test("peer questions jump ahead of remarks, keeping arrival order among questions", () => {
  const f = new Floor([...squad, "UIBot"]);
  f.next();
  f.address("QABot", { from: "APIBot", text: "Good point." });
  f.address("UIBot", { from: "APIBot", text: "Which field?" });
  f.address("PMBot", { from: "APIBot", text: "Who needs it?" });
  assert.deepEqual(order(f), ["UIBot", "PMBot", "QABot"]);
});

test("a more urgent prompt replaces the queued remark without spending another turn", () => {
  const f = new Floor(squad);
  f.next();
  f.address("QABot", { from: "APIBot", text: "Agreed." });
  const question = { from: "APIBot", text: "What happens on retry?" };
  assert.ok(f.address("QABot", question));
  assert.ok(!f.address("QABot", { from: "PMBot", text: "Any alternatives?" }));
  assert.deepEqual(f.next(), { nick: "QABot", ask: question, extra: false });
  f.address("APIBot", { from: "QABot", text: "Is it safe?" });
  const human = { from: "alex", text: "Explain that.", human: true };
  assert.ok(f.address("APIBot", human));
  assert.deepEqual(f.next(), { nick: "APIBot", ask: human, extra: true });
  assert.ok(!f.address("APIBot", { from: "QABot", text: "Again?" }));
  assert.deepEqual(order(f), ["PMBot"]);
});

test("an addressed seat that has not spoken moves to the front of the round", () => {
  const f = new Floor(squad);
  assert.equal(f.next()!.nick, "APIBot");
  assert.ok(f.address("PMBot", { from: "APIBot", text: "PMBot: who uses it?" }));
  const t = f.next()!;
  assert.deepEqual([t.nick, t.extra, t.ask?.from], ["PMBot", false, "APIBot"]);
  assert.deepEqual(order(f), ["QABot"]);
});

test("exchanges go back and forth, but each seat gets at most one extra reply per round", () => {
  const f = new Floor(squad);
  f.next(); // APIBot
  f.address("QABot", { from: "APIBot", text: "QABot: what breaks?" });
  f.next(); // QABot, promoted
  assert.ok(f.address("APIBot", { from: "QABot", text: "APIBot: the retry path" }));
  const back = f.next()!;
  assert.deepEqual([back.nick, back.extra], ["APIBot", true]);
  assert.ok(f.address("QABot", { from: "APIBot", text: "QABot: fair" }));
  assert.equal(f.next()!.extra, true);
  assert.ok(!f.address("APIBot", { from: "QABot", text: "APIBot: again" }), "APIBot already used its extra reply");
  assert.ok(!f.address("QABot", { from: "QABot", text: "talking to myself" }));
  assert.ok(!f.address("Nobody", { from: "QABot", text: "Nobody: hi" }));
  assert.deepEqual(order(f), ["PMBot"]);
});

test("people's questions are answered first, even after the seat used its extra reply", () => {
  const f = new Floor(squad);
  f.next(); // APIBot
  f.address("APIBot", { from: "QABot", text: "APIBot: how?" });
  assert.ok(f.address("PMBot", { from: "sam", text: "PMBot: why?", human: true }));
  assert.deepEqual(order(f), ["PMBot", "APIBot+", "QABot"]);
  assert.ok(f.address("PMBot", { from: "sam", text: "PMBot: and now?", human: true }));
  assert.deepEqual(order(f), ["PMBot+"]);
  assert.ok(!f.address("PMBot", { from: "QABot", text: "PMBot: one more" }), "a seat's extra reply is used up for teammates");
  assert.ok(f.address("PMBot", { from: "sam", text: "PMBot: last one?", human: true }));
  assert.deepEqual(order(f), ["PMBot+"]);
  assert.ok(!f.address("PMBot", { from: "sam", text: "PMBot: and again?", human: true }), "people can't stretch a round forever");
});

test("email addresses and domains don't address the squad", () => {
  assert.ok(!toSquad("mail ops@team.io about it"));
  assert.ok(!toSquad("ping dev@squad.example"));
  assert.ok(toSquad("@everyone, last call"));
});
