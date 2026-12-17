import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MessageEvent } from "irc-framework";
import { CopilotClient } from "@microsoft/copilot-sdk";
import { TeamAgent } from "../src/agent.ts";
import { loadConfig, type Config, type MemberConfig } from "../src/config.ts";
import { Ledger } from "../src/ledger.ts";
import { Transcript } from "../src/transcript.ts";
import type { ChannelBot } from "../src/irc/bot.ts";
import { LessonBook } from "../src/lessons.ts";
import { Roundtable, nextChangeNumber } from "../src/roundtable.ts";
import { catalog } from "../src/settings.ts";
import { loadSeatTemperaments } from "../src/seat-temperaments.ts";
import { BotPool, MAIN_TABLE, Tables, maxTables, tableChannel, type Connection, type TableLike } from "../src/tables.ts";

/** A fake IRC connection: records joins, parts and quits, and lets a test deliver channel messages. */
class FakeConn implements Connection {
  joined = new Set<string>();
  log: string[] = [];
  private handlers: { channel: string; fn: (e: MessageEvent) => void }[] = [];
  constructor(readonly nick: string) {}
  async join(channel: string) {
    this.joined.add(channel);
    this.log.push(`join ${channel}`);
  }
  part(channel: string) {
    this.joined.delete(channel);
    this.log.push(`part ${channel}`);
  }
  quit() {
    this.joined.clear();
    this.log.push("quit");
  }
  in(channel: string): ChannelBot {
    return {
      baseNick: this.nick,
      nick: this.nick,
      channel,
      say: async () => undefined,
      drain: async () => undefined,
      topic: () => undefined,
      mute: () => undefined,
      onMessage: (fn) => {
        const h = { channel, fn };
        this.handlers.push(h);
        return () => void this.handlers.splice(this.handlers.indexOf(h), 1);
      },
    };
  }
  deliver(target: string, message: string) {
    for (const h of this.handlers) if (h.channel === target) h.fn({ nick: "alice", target, message } as MessageEvent);
  }
}

const member = (nick: string) => ({ nick, role: nick, agent: nick.toLowerCase() }) as MemberConfig;
const trio = [member("PMBot"), member("APIBot"), member("QABot")];

function fakePool() {
  const conns = new Map<string, FakeConn>();
  const modes: string[] = [];
  const pool = new BotPool(
    async (m) => {
      const c = new FakeConn(m.nick);
      conns.set(m.nick, c);
      return c;
    },
    {
      voice: (ch, n) => n.length && modes.push(`${ch} +${n.join(",")}`),
      devoice: (ch, n) => n.length && modes.push(`${ch} -${n.join(",")}`),
      veto: (ch, n, on) => modes.push(`${ch} ${on ? "+" : "-"}h ${n.join(",")}`),
    },
  );
  return { pool, conns, modes };
}

class FakeTable implements TableLike {
  running = false;
  closed = false;
  async close() {
    this.closed = true;
  }
}

const tablesWith = (max = 3) => new Tables<FakeTable>({ mainChannel: "#roundtable", max, create: async () => new FakeTable() });

test("table names map to channels and invalid names are rejected", () => {
  assert.equal(tableChannel(MAIN_TABLE, "#roundtable"), "#roundtable");
  assert.equal(tableChannel("demo", "#roundtable"), "#rt-demo");
  const t = tablesWith();
  for (const bad of ["Demo", "-x", "a b", "#x", "", "x".repeat(25)]) assert.match(t.check(bad) ?? "", /not a valid table name/);
  assert.equal(t.check("demo-2"), undefined);
  assert.equal(maxTables({ ROUNDTABLE_MAX_TABLES: "5" }), 5);
  assert.equal(maxTables({ ROUNDTABLE_MAX_TABLES: "0" }), 3);
});

test("the cap counts tables still opening, and the main table can't be closed", async () => {
  const t = tablesWith(2);
  await t.open(MAIN_TABLE);
  const opening = t.open("a");
  await assert.rejects(t.open("b"), /2 tables are open/);
  await assert.rejects(t.open("a"), /already open/);
  await opening;
  await assert.rejects(t.close(MAIN_TABLE), /can't be closed/);
  const closed = await t.close("a");
  assert.equal(closed.table.closed, true);
  assert.equal(t.get("a"), undefined);
  await t.open("b");
  assert.equal(t.byChannel("#RT-B")?.name, "b");
});

test("the same squad at two tables shares connections and never hears the other table", async () => {
  const { pool, conns, modes } = fakePool();
  const main = await pool.seat(MAIN_TABLE, "#roundtable", trio);
  const demo = await pool.seat("demo", "#rt-demo", trio);
  assert.equal(conns.size, 3);
  assert.deepEqual([...conns.get("PMBot")!.joined].sort(), ["#roundtable", "#rt-demo"]);
  assert.deepEqual(modes, ["#roundtable +PMBot,APIBot,QABot", "#rt-demo +PMBot,APIBot,QABot"]);

  const heard: string[] = [];
  main.get("PMBot")!.onMessage((e) => heard.push(`main:${e.message}`));
  demo.get("PMBot")!.onMessage((e) => heard.push(`demo:${e.message}`));
  conns.get("PMBot")!.deliver("#rt-demo", "only for demo");
  assert.deepEqual(heard, ["demo:only for demo"]);

  // Closing demo parts its channel but keeps the bots connected for the main table.
  pool.unseat("demo");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([...conns.get("PMBot")!.joined], ["#roundtable"]);
  assert.ok(!conns.get("PMBot")!.log.includes("quit"));

  // A squad switch devoices the leavers, and a bot seated nowhere quits.
  await pool.seat(MAIN_TABLE, "#roundtable", [member("PMBot"), member("SecBot")]);
  await new Promise((r) => setImmediate(r));
  assert.ok(modes.includes("#roundtable -APIBot,QABot"));
  assert.equal(conns.get("APIBot")!.log.at(-1), "quit");
  assert.deepEqual(pool.tablesOf("PMBot"), [MAIN_TABLE]);
  assert.equal(pool.size, 2);
});

test("specs finishing together get different change numbers", () => {
  const runs = mkdtempSync(join(tmpdir(), "rt-runs-"));
  try {
    for (const d of ["a", "b"]) mkdirSync(join(runs, d, "openspec"), { recursive: true });
    const first = nextChangeNumber(runs);
    const second = nextChangeNumber(runs); // the first spec dir isn't written yet
    assert.notEqual(first, second);
    assert.ok(Number(first) >= 3 && Number(second) > Number(first));
  } finally {
    rmSync(runs, { recursive: true, force: true });
  }
});

test("lessons written by two tables for the same agent are all kept", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-lessons-"));
  try {
    const m = { agent: "pm-bot" };
    const a = new LessonBook(dir);
    const b = new LessonBook(dir);
    a.add(m, { text: "Cut offline sync from the MVP", source: "retro", task: "notes" });
    b.add(m, { text: "Ask security about token storage early", source: "retro", task: "login" });
    a.add(m, { text: "Name an owner for every accepted item", source: "gate", task: "notes" });
    assert.equal(new LessonBook(dir).load(m).length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("seated bots get their voice back on rejoin, and everyone seated when the mediator regains ops", async () => {
  const { pool, modes } = fakePool();
  await pool.seat("demo", "#rt-demo", trio);
  modes.length = 0;
  pool.rejoined("#rt-demo", "PMBot");
  pool.rejoined("#rt-demo", "alice");
  pool.rejoined("#roundtable", "PMBot");
  assert.deepEqual(modes, ["#rt-demo +PMBot"]);
  modes.length = 0;
  pool.revoice("#rt-demo");
  assert.deepEqual(modes, ["#rt-demo +PMBot,APIBot,QABot"]);
});

test("veto seats get halfop, keep it on rejoin, and lose it when the new squad has no veto there", async () => {
  const { pool, modes } = fakePool();
  await pool.seat("demo", "#rt-demo", [member("PMBot"), { ...member("QABot"), veto: true }]);
  assert.deepEqual(modes, ["#rt-demo +PMBot,QABot", "#rt-demo +h QABot"]);
  modes.length = 0;
  pool.rejoined("#rt-demo", "QABot");
  pool.rejoined("#rt-demo", "PMBot");
  assert.deepEqual(modes, ["#rt-demo +QABot", "#rt-demo +h QABot", "#rt-demo +PMBot"]);
  modes.length = 0;
  await pool.seat("demo", "#rt-demo", [member("PMBot"), member("QABot")]);
  assert.deepEqual(modes, ["#rt-demo -h QABot", "#rt-demo +PMBot,QABot"]);
});

/** A channel view that records what reaches the channel and honours mute. */
function recordingView(nick: string, channel: string, posted: string[]): ChannelBot {
  let muted = false;
  return {
    baseNick: nick,
    nick,
    channel,
    say: async (text: string) => void (muted || posted.push(`${nick}: ${text}`)),
    drain: async () => undefined,
    topic: (t: string) => void (muted || posted.push(`topic ${t}`)),
    mute: () => void (muted = true),
    onMessage: () => () => undefined,
  };
}

test("presenter questions keep their order, full text and target while a seat is busy", async (t) => {
  const cfg = { ...loadConfig(), team: trio };
  const client = new CopilotClient({ mode: "coding-agent" });
  const channel = "#rt-questions";
  const rt = new Roundtable(cfg, client, recordingView("MediatorBot", channel, []), async () => new Map());
  const prompts: string[] = [];
  let release!: () => void;
  const busy = new Promise<void>((resolve) => (release = resolve));
  rt.agents = trio.map((m) => {
    const agent = new TeamAgent(m, recordingView(m.nick, channel, []), cfg, "", () => undefined);
    t.mock.method(agent, "start", async () => undefined);
    t.mock.method(agent, "turn", async (_phase: string, prompt: string) => {
      prompts.push(`${agent.nick}: ${prompt.split("\n\n")[1].split("\n")[0]}`);
      if (prompts.length === 1) await busy;
      return 1;
    });
    return agent;
  });
  const states: string[] = [];
  rt.onState(({ questions }) => {
    if (questions.answering) states.push(questions.answering);
  });
  const long = `APIBot: ${"context ".repeat(40)}Would QABot agree?`;
  rt.humanSaid("alex", long);
  rt.humanSaid("alex", "APIBot: What about retries?");
  rt.humanSaid("sam", "all: Is QABot's concern a blocker?");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(rt.state().questions, { answering: "APIBot", queued: ["APIBot", "PMBot"] });
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(states, ["APIBot", "APIBot", "PMBot"]);
  assert.deepEqual(prompts, [
    `APIBot: alex (a person in the channel) addressed you: "${long}"`,
    'APIBot: alex (a person in the channel) addressed you: "APIBot: What about retries?"',
    'PMBot: sam (a person in the channel) addressed you: "all: Is QABot\'s concern a blocker?"',
  ]);
  assert.deepEqual(rt.state().questions.queued, []);
  assert.equal(rt.state().questions.answering, undefined);
});

test("a table closed mid-debate posts nothing and emits no state after close", async () => {
  const posted: string[] = [];
  let tools: { name: string; handler: (a: unknown, i?: unknown) => unknown }[] = [];
  let aborted = false;
  let release = () => undefined as void;
  const session = {
    sendAndWait: () => new Promise<void>((resolve) => (release = resolve)),
    abort: async () => {
      aborted = true;
    },
    disconnect: async () => undefined,
  };
  const client = {
    createSession: async (o: { tools: { definitions: typeof tools } }) => {
      tools = o.tools.definitions;
      return session;
    },
  } as unknown as CopilotClient;
  const cfg = {
    irc: { channel: "#roundtable" },
    debate: { maxRounds: 1, maxItems: 4, actionsPerTurn: 3, turnTimeoutSeconds: 5, typingDelay: false },
    model: null,
    mediator: { nick: "MediatorBot" },
    squad: "s",
    squads: {},
    team: [],
  } as unknown as Config;
  const rt = new Roundtable(cfg, client, recordingView("MediatorBot", "#rt-demo", posted), async () => new Map(), undefined, {
    name: "demo",
    channel: "#rt-demo",
  });
  const states: unknown[] = [];
  rt.onState((s) => states.push(s));
  const agent = new TeamAgent({ ...member("PMBot"), agent: "pm-bot" }, recordingView("PMBot", "#rt-demo", posted), cfg, "", () => undefined);
  await agent.start(client, new Ledger({ members: ["PMBot"] }), new Transcript());
  rt.agents = [agent];
  const say = tools.find((t) => t.name === "say")!;

  const turn = agent.turn("debate", "go");
  await say.handler({ text: "before close" });
  assert.deepEqual(posted, ["PMBot: before close"]);

  await rt.close();
  assert.ok(aborted, "the in-flight Copilot turn is aborted");
  // The session answers late: its tool call is refused and nothing reaches the channel.
  assert.match(String(await say.handler({ text: "after close" })), /REJECTED/);
  release();
  await turn;
  await rt.mediator.say("decision: ship it");
  rt.mediator.topic("roundtable/demo | done");
  (rt as unknown as { emit(): void }).emit();
  assert.deepEqual(posted, ["PMBot: before close"]);
  assert.equal(states.length, 0);
});

test("a temperament attaches to a seat at one table only, is saved per table and squad, and reaches only that table's prompt", async () => {
  const name = catalog()[0]?.name;
  if (!name) return;
  const dir = mkdtempSync(join(tmpdir(), "rt-temper-"));
  const file = join(dir, "temperaments.json");
  const prompts: string[] = [];
  const client = {
    createSession: async (o: { systemMessage: unknown }) => {
      prompts.push(JSON.stringify(o.systemMessage));
      return { on: () => () => undefined, disconnect: async () => undefined };
    },
  } as unknown as CopilotClient;
  const pm = { ...member("PMBot"), agent: "pm-bot" };
  const cfg = { irc: { channel: "#roundtable" }, debate: { typingDelay: false }, model: null, mediator: { nick: "MediatorBot" }, squad: "s", squads: {}, team: [pm] } as unknown as Config;
  const seat = (table: string) => {
    const rt = new Roundtable(cfg, client, recordingView("MediatorBot", `#rt-${table}`, []), async () => new Map(), undefined, { name: table, channel: `#rt-${table}` });
    rt.agents = [new TeamAgent(pm, recordingView("PMBot", `#rt-${table}`, []), cfg, "", () => undefined)];
    rt.temperamentsFile = file;
    return rt;
  };
  const a = seat("a"), b = seat("b");
  assert.deepEqual(a.setTemperament("pmbot", name.toUpperCase()), { nick: "PMBot", temperament: name });
  assert.equal(a.state().members[0].temperament, name);
  assert.equal(b.state().members[0].temperament, undefined);
  assert.throws(() => a.setTemperament("PMBot", "not in the catalog at all"), /no temperament named/);
  assert.throws(() => a.setTemperament("Nobody", name), /not in this squad/);
  for (const rt of [a, b]) await rt.agents[0].start(client, new Ledger({ members: ["PMBot"] }), new Transcript());
  assert.match(prompts[0], /Temperament at this table/);
  assert.doesNotMatch(prompts[1], /Temperament at this table/);
  // Saved per table and squad, so a restart (or seating this squad again) brings it back.
  assert.deepEqual([...loadSeatTemperaments("a", "s", file)], [["pmbot", name]]);
  assert.equal(loadSeatTemperaments("b", "s", file).size, 0);
  assert.equal(loadSeatTemperaments("a", "other", file).size, 0);
  a.setTemperament("PMBot");
  assert.equal(a.state().members[0].temperament, undefined);
  assert.equal(loadSeatTemperaments("a", "s", file).size, 0);
  rmSync(dir, { recursive: true, force: true });
});
