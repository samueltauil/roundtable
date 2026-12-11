import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../src/ledger.ts";

const members = ["PMBot", "APIBot", "UIBot", "QABot", "ReviewBot"];
const make = () => new Ledger({ members, vetoHolders: ["QABot", "ReviewBot"] });

test("an item is accepted once a majority supports it and nobody objects", () => {
  const l = make();
  const r = l.propose("PMBot", "Daily check-in", "core user job");
  assert.ok(r.ok);
  const id = r.item.id;
  l.support("UIBot", id, "one tap flow is great for retention");
  assert.equal(l.items.get(id)!.status, "contested");
  l.support("APIBot", id, "trivial to store as a date list");
  assert.equal(l.items.get(id)!.status, "accepted");
  l.object("QABot", id, "timezone boundaries will double count days");
  assert.equal(l.items.get(id)!.status, "contested", "a late objection reopens the item");
});

test("an item is rejected when a majority objects and only the proposer supports it", () => {
  const l = make();
  const { item } = l.propose("PMBot", "Bank sync", "users expect real data") as { ok: true; item: any };
  l.object("APIBot", item.id, "third party aggregator integration and credentials storage");
  l.object("QABot", item.id, "external sandbox flakiness makes testing unreliable");
  assert.equal(item.status, "contested");
  l.object("ReviewBot", item.id, "no evidence MVP users need live accounts");
  assert.equal(item.status, "rejected");
});

test("repeated arguments and duplicate proposals are rejected", () => {
  const l = make();
  const { item } = l.propose("PMBot", "Social sharing of streaks", "virality drives adoption") as { ok: true; item: any };
  assert.ok(l.object("APIBot", item.id, "sharing needs accounts and a backend service").ok);
  const dup = l.object("ReviewBot", item.id, "Sharing needs accounts and a backend service!");
  assert.equal(dup.ok, false);
  assert.match((dup as any).error, /already made .* by APIBot/);
  const again = l.propose("UIBot", "Social sharing of streaks", "different reason entirely here");
  assert.equal(again.ok, false);
  const plural = l.propose("UIBot", "Social sharing for streak", "different reason entirely here");
  assert.equal(plural.ok, false, "plural/singular variants count as the same title");
});

test("only veto holders may block, and conceding counts as a changed mind", () => {
  const l = make();
  const { item } = l.propose("PMBot", "Push reminders", "habits need nudges") as { ok: true; item: any };
  assert.equal(l.object("APIBot", item.id, "push needs service workers", true).ok, false);
  assert.ok(l.object("QABot", item.id, "notification permissions vary per browser", true).ok);
  assert.ok(l.concede("QABot", item.id, "UIBot showed in-app reminders avoid permissions").ok);
  assert.equal(l.mindsChanged, 1);
  assert.equal(l.counts(item).blocking.length, 0);
});

test("the proposer conceding withdraws the item", () => {
  const l = make();
  const { item } = l.propose("PMBot", "AI coaching", "personalized tips") as { ok: true; item: any };
  l.concede("PMBot", item.id, "APIBot is right, no data to train on yet");
  assert.equal(item.status, "withdrawn");
  assert.equal(l.support("UIBot", item.id, "nice idea").ok, false);
});

test("close() resolves votes, applies vetoes and supersedes replaced items", () => {
  const l = make();
  const bank = (l.propose("PMBot", "Bank integration", "real data") as any).item;
  l.object("APIBot", bank.id, "aggregator contracts and secrets");
  const csv = (l.propose("APIBot", "CSV import", "real data without integrations", bank.id) as any).item;
  assert.equal(csv.replaces, bank.id);
  const dark = (l.propose("UIBot", "Dark mode", "eye strain at night") as any).item;
  l.object("ReviewBot", dark.id, "polish with no evidence of need", true);

  for (const m of members) l.vote(m, csv.id, "in", `${m} agrees`);
  l.vote("PMBot", bank.id, "in", "still want it");
  for (const m of ["APIBot", "QABot", "ReviewBot"]) l.vote(m, bank.id, "out", "too costly");
  for (const m of ["PMBot", "UIBot", "APIBot"]) l.vote(m, dark.id, "in", "cheap with CSS variables");
  l.vote("ReviewBot", dark.id, "out", "still no evidence");

  l.close();
  assert.equal(csv.status, "accepted");
  assert.equal(bank.status, "superseded");
  assert.equal(dark.status, "deferred", "unresolved blocking objection caps the outcome at deferred");
  assert.equal(l.propose("PMBot", "Anything", "too late").ok, false);
});
