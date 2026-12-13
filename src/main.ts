import { parseArgs } from "node:util";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { MessageEvent } from "irc-framework";
import { CopilotClient } from "@microsoft/copilot-sdk";
import { ROOT, loadConfig, persona, type MemberConfig } from "./config.ts";
import { IrcBot, fmt } from "./irc/bot.ts";
import { Roundtable } from "./roundtable.ts";
import { catalog } from "./settings.ts";
import { BotPool, MAIN_TABLE, Tables, maxTables, tableChannel, type TableEntry } from "./tables.ts";
import { loadRepoSquad, registerSquad } from "./repo-squad.ts";
import { addMarketplace, installSquad, isSquadPlugin, listMarketplaces, refreshAllMarketplaces, refreshMarketplace, removalBlocker, removeMarketplace } from "./marketplace.ts";
import { commentOnIssue, issueTask, textTask, type Task } from "./task.ts";
import { serveState } from "./state-server.ts";
import { adoptLegacySquads } from "./local-squads.ts";

const { values } = parseArgs({
  options: {
    task: { type: "string" },
    issue: { type: "string" },
    "exit-after": { type: "boolean", default: false },
  },
});

const cfg = loadConfig();
const strip = (s: string) => s.replace(/\x03\d{0,2}(,\d{1,2})?|[\x02\x0f\x16\x1d\x1f]/g, "");

/**
 * Squads come from marketplaces, so the default squad (product-squad@roundtable-squads) is installed on
 * first start. If the marketplace can't be read (offline, no gh sign-in), a starter squad is seated from
 * the built-in persona library so the demo still runs.
 */
async function defaultSquad(): Promise<string> {
  const adopted = adoptLegacySquads();
  if (adopted.length) console.log(`[roundtable] kept ${adopted.join(", ")} as local squads in .roundtable/local`);
  if (loadConfig().team.length) return cfg.squad;
  if (cfg.squad.includes("@")) {
    try {
      console.log(`[roundtable] installing the default squad ${cfg.squad}`);
      return (await installSquad(cfg.squad)).name;
    } catch (err) {
      console.error(`[roundtable] could not install ${cfg.squad}: ${(err as Error).message.split("\n")[0]}`);
    }
  } else if (cfg.squad.includes("/")) {
    try {
      return (await loadRepoSquad(cfg.squad)).name;
    } catch (err) {
      console.error(`[roundtable] could not load ${cfg.squad}: ${(err as Error).message.split("\n")[0]}`);
    }
  }
  const team = ["pm-bot", "api-bot", "review-bot"].map((a) => persona(cfg, a)).filter((m): m is MemberConfig => !!m);
  team.at(-1)!.duty = "readiness";
  registerSquad("starter", { label: "Starter trio", description: "Built-in personas, seated because the default marketplace squad couldn't be installed.", team });
  console.error(`[roundtable] seating the built-in starter trio instead`);
  return "starter";
}

console.log(`[roundtable] connecting to ${cfg.irc.host}:${cfg.irc.port}${cfg.irc.tls ? " (tls)" : ""} ${cfg.irc.channel}`);
// MediatorBot sits at every table. It joins each table's channel before the squad, so it creates the
// channel and becomes its operator: it sets the topic and +nt, and voices the seated bots.
const mediator = new IrcBot(cfg.mediator.nick, cfg, "roundtable moderator");

/**
 * On a local server MediatorBot keeps a services account, so it can register table channels with ChanServ
 * and get ops back when a person (or the web client) was in the channel first. Off for remote networks.
 */
const local = ["127.0.0.1", "localhost", "::1"].includes(cfg.irc.host);
// With a SASL account on an external network, ChanServ (given access by the channel founder) hands out ops.
const chanserv = process.env.ROUNDTABLE_CHANSERV ? process.env.ROUNDTABLE_CHANSERV !== "0" : local || !!cfg.irc.sasl;
let secret: string | undefined;
if (chanserv && !cfg.irc.sasl) {
  const secretPath = join(ROOT, ".roundtable", "mediator.secret");
  if (!existsSync(secretPath)) {
    mkdirSync(dirname(secretPath), { recursive: true });
    writeFileSync(secretPath, randomBytes(18).toString("base64url"));
  }
  secret = readFileSync(secretPath, "utf8").trim();
}
await mediator.connect(cfg.irc.sasl ?? (secret ? { account: `${cfg.mediator.nick}${cfg.irc.nickSuffix}`, password: secret } : undefined));
if (cfg.irc.sasl && !mediator.loggedIn) console.warn(`[roundtable] ${mediator.nick} did not log in as ${cfg.irc.sasl.account} with SASL; check the account in Settings > Connection`);
// First run: the account doesn't exist yet, so register it now.
if (secret && !(await mediator.login(secret))) console.warn(`[roundtable] ${mediator.nick} could not log in to NickServ; channel ops depend on creating each channel first`);

// One IRC connection per nick, shared by every table that seats it.
const pool = new BotPool(
  async (m) => {
    const bot = new IrcBot(m.nick, cfg, `roundtable ${m.role}`);
    await bot.connect();
    return bot;
  },
  {
    voice: (channel, nicks) => mediator.voice(channel, nicks),
    devoice: (channel, nicks) => mediator.voice(channel, nicks, false),
    veto: (channel, nicks, on) => mediator.halfop(channel, nicks, on),
  },
);

// Seated bots get their voice back when they rejoin, and everyone seated when MediatorBot regains ops.
mediator.onJoin((channel, nick) => pool.rejoined(channel, nick));
mediator.onOps((channel) => pool.revoice(channel));

const client = new CopilotClient({ mode: "coding-agent" });
await client.start();

/** A pending !squad switch per table; a !task sent right after it waits for the new squad. */
const switches = new Map<string, Promise<void>>();
/** Squad design writes files and can seat the new squad, so it runs at one table at a time. */
let designingAt: string | undefined;

const tables = new Tables<Roundtable>({
  mainChannel: cfg.irc.channel,
  max: maxTables(),
  create: async (name, channel, squad) => {
    if (!(await mediator.moderate(channel, chanserv))) console.warn(`[roundtable] ${mediator.nick} is not a channel operator in ${channel}; topic and voice are best effort`);
    const table = new Roundtable(cfg, client, mediator.in(channel), (team) => pool.seat(name, channel, team), undefined, { name, channel });
    table.onLine((l) => console.log(`${name === MAIN_TABLE ? "" : `[${channel}] `}<${l.nick}> ${strip(l.text)}`));
    try {
      await table.useSquad(squad);
    } catch (err) {
      pool.unseat(name);
      if (name !== MAIN_TABLE) mediator.part(channel, "Could not seat the squad");
      throw err;
    }
    return table;
  },
  dispose: (e) => {
    pool.unseat(e.name);
    mediator.part(e.channel, "Table closed");
    switches.delete(e.name);
  },
});

const defaultName = await defaultSquad();
const main = await tables.open(MAIN_TABLE, defaultName);
serveState(tables, Number(process.env.STATE_PORT ?? 8091));

type Entry = TableEntry<Roundtable>;
const sayAt = (e: Entry) => (text: string, kind?: "say" | "notice") => void e.table.mediator.say(text, kind);

/**
 * Turns a squad name into an installed squad: plugin@marketplace (or an unknown name) installs it from
 * its marketplace, owner/repo reads that repository's custom agents.
 */
async function resolveSquad(name: string, picks: string | undefined, say: (t: string) => void): Promise<{ name: string; skipped: string[]; warnings: string[] }> {
  if (name.includes("@") || (!name.includes("/") && !loadConfig().squads[name])) {
    say(`Installing the ${fmt.bold(name)} squad from its marketplace...`);
    const r = await installSquad(name);
    return { name: r.name, skipped: r.skipped, warnings: r.warnings };
  }
  if (name.includes("/")) {
    say(`Reading ${fmt.bold(name)}'s Copilot custom agents...`);
    const r = await loadRepoSquad(name, picks?.split(",").map((p) => p.trim()).filter(Boolean));
    return { name, skipped: r.skipped, warnings: [] };
  }
  return { name, skipped: [], warnings: [] };
}

function describeSquad(table: Roundtable, say: (t: string) => void, skipped: string[] = [], warnings: string[] = []): void {
  const s = loadConfig().squads[table.squad];
  if (!s) return;
  say(`Squad is now ${fmt.bold(s.label)}: ${s.team.map((m) => `${m.nick}${m.veto ? " (veto)" : ""}`).join(", ")}.`);
  if (s.source?.plugin) say(fmt.grey(`Plugin ${s.source.plugin}${s.source.version ? ` v${s.source.version}` : ""}: its custom agents take the seats${s.skills?.length ? ` and share ${s.skills.length} skill${s.skills.length === 1 ? "" : "s"} (${s.skills.map((p) => p.split("/").at(-2)?.replace(/^\d+-/, "")).join(", ")})` : ""}.${warnings.length ? ` Warnings: ${warnings.join("; ")}.` : ""}${skipped.length ? ` Skipped: ${skipped.join(", ")}.` : ""}`));
  else if (s.source?.repo) say(fmt.grey(`Personas from ${s.source.repo}/${s.source.dir}${s.source.squadFile ? " arranged by .github/roundtable.json" : ""}.${skipped.length ? ` Skipped (not invocable by models): ${skipped.join(", ")}.` : ""}`));
}

async function start(entry: Entry, load: () => Promise<Task>, requestedBy: string): Promise<void> {
  const { table } = entry;
  const say = sayAt(entry);
  await switches.get(entry.name);
  if (table.closed) return;
  if (table.running) return void say(`${requestedBy}: a debate is already running. Use !stop to jump to the vote.`);
  let task: Task;
  try {
    task = await load();
  } catch (err) {
    return void say(`${requestedBy}: could not load that task: ${(err as Error).message.split("\n")[0]}`);
  }
  try {
    const r = await table.run(task);
    console.log(`[roundtable] decision record (${entry.name}): ${r.dir}`);
  } catch (err) {
    if (table.closed) return;
    console.error(err);
    say(`The run failed: ${(err as Error).message.split("\n")[0]}`);
  }
}

const help = [
  `${fmt.bold("!task")} <idea>            start a debate on a free-text task`,
  `${fmt.bold("!issue")} owner/repo#123   start a debate on a real GitHub issue`,
  `${fmt.bold("!status")}                 show the ledger`,
  `${fmt.bold("!table new")} <name> [squad] open another table in #rt-<name>, with the default squad or the one you name (installed from its marketplace if needed)`,
  `${fmt.bold("!table list")}             the open tables, their squads and phases`,
  `${fmt.bold("!table close")} <name>     end the debate at that table and close it (not the main table)`,
  `${fmt.bold("!squad")} [name]           list installed squads, or switch this table to one (a marketplace plugin name installs it)`,
  `${fmt.bold("!squad")} owner/repo [a,b]  seat a repository's own Copilot custom agents (.github/agents)`,
  `${fmt.bold("!squad")} plugin@market    install a squad from a marketplace (the plugin's agents and shared skills) and seat it`,
  `${fmt.bold("!marketplace")} [add|refresh|remove] [owner/repo|name|all]  list squads in every marketplace, add one, re-read catalogs, or remove one`,
  `${fmt.bold("!squad new")} <description> let Copilot design a new squad, for example: !squad new a data engineer, a lawyer and a skeptical CFO`,
  `${fmt.bold("!stop")}                   end the debate and call the vote`,
  `${fmt.bold("!ready")} [reason]         open the Ready to build gate for the last spec (people only)`,
  `${fmt.bold("!notready")} <reason>      keep the gate closed and say what blocks it`,
  `${fmt.bold("!publish")}                post the last decision and spec as a comment on its issue`,
  `${fmt.bold("!temper")} [nick name|none]  list the temperament catalog, or attach one to a seat at this table only (none clears it)`,
  `${fmt.bold("!lessons")} [nick]         show what the squad (or one agent) has learned from past debates`,
  `${fmt.bold("!forget")} <nick> [n|all]  drop one lesson (by number) or all of an agent's lessons`,
  `Commands apply to the table of the channel you type them in. Anything else you say is heard by that table's squad. Mention a bot by nick to get its attention.`,
];

async function tableCommand(entry: Entry, nick: string, arg: string): Promise<void> {
  const say = sayAt(entry);
  const [sub, rawName, squadArg] = arg.trim().split(/\s+/);
  const name = rawName?.toLowerCase();
  switch (sub?.toLowerCase()) {
    case "new": {
      if (!name) return void say("Usage: !table new <name> [squad]");
      const problem = tables.check(name);
      if (problem) return void say(`${nick}: ${problem}.`);
      try {
        const squad = await resolveSquad(squadArg ?? defaultName, undefined, say);
        say(`Opening table ${fmt.bold(name)} in ${tableChannel(name, cfg.irc.channel)}...`);
        const opened = await tables.open(name, squad.name);
        const s = opened.table.state().squad;
        say(`Table ${fmt.bold(name)} is open in ${fmt.bold(opened.channel)} with ${fmt.bold(s.label)} (${opened.table.agents.map((a) => a.nick).join(", ")}). Join it and give it a !task.`);
        sayAt(opened)(`This is table ${fmt.bold(name)}, opened by ${nick}, with ${fmt.bold(s.label)}: ${opened.table.agents.map((a) => a.nick).join(", ")}. Type !task <idea> to start a debate here, or !help.`);
      } catch (err) {
        say(`${nick}: could not open table ${name}: ${(err as Error).message.split("\n")[0]}`);
      }
      return;
    }
    case "close": {
      if (!name) return void say("Usage: !table close <name>");
      if (name === MAIN_TABLE) return void say(`${nick}: the main table can't be closed.`);
      const target = tables.get(name);
      if (!target) return void say(`${nick}: there is no table named ${name}. See !table list.`);
      const wasRunning = target.table.running;
      sayAt(target)(`${nick} is closing this table${wasRunning ? "; the debate stops here" : ""}.`);
      // The reply can't go to a channel that is being closed; use the main table then.
      const reply = target === entry ? sayAt(main) : say;
      try {
        await tables.close(name);
        reply(`Closed table ${fmt.bold(name)}${wasRunning ? " and stopped its debate" : ""}.`);
      } catch (err) {
        reply(`${nick}: could not close ${name}: ${(err as Error).message.split("\n")[0]}`);
      }
      return;
    }
    case "list":
    case undefined:
    case "": {
      const list = tables.list();
      say(`${list.length} of ${tables.max} tables open:`, "notice");
      for (const t of list) {
        const s = t.table.state();
        say(`  ${fmt.bold(t.name)} ${t.channel}: ${s.squad.label}, ${s.phase}${s.task ? ` on "${s.task.title}"` : ""}${t.main ? fmt.grey(" (main)") : ""}`, "notice");
      }
      return;
    }
    default:
      say("Usage: !table new <name> [squad] | !table list | !table close <name>");
  }
}

async function handle(entry: Entry, e: MessageEvent): Promise<void> {
  const { table } = entry;
  const say = sayAt(entry);
  const text = e.message.trim();
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(" ");
  switch (cmd.toLowerCase()) {
    case "!help":
      for (const l of help) say(l, "notice");
      return;
    case "!table":
      return tableCommand(entry, e.nick, arg);
    case "!task":
      if (!arg) return void say("Usage: !task <what should we build?>");
      return start(entry, async () => textTask(arg), e.nick);
    case "!issue":
      if (!arg) return void say("Usage: !issue owner/repo#123");
      say(`Fetching ${arg} from GitHub...`);
      return start(entry, () => issueTask(arg), e.nick);
    case "!status":
      for (const l of table.board()) say(l);
      return;
    case "!squad": {
      if (/^new\b/i.test(arg)) {
        const request = arg.replace(/^new\s*/i, "");
        if (!request) return void say("Usage: !squad new <the roles you want, and how they should behave>");
        return designSquad(entry, request, e.nick);
      }
      const squads = loadConfig().squads;
      if (!arg) {
        for (const [name, s] of Object.entries(squads))
          say(`${name === table.squad ? fmt.green("*") : " "} ${fmt.bold(name)}: ${s.label} (${s.team.map((m) => m.nick).join(", ")})`);
        return void say("Switch this table with !squad <name>, or seat a squad from a marketplace with !squad <plugin>@<marketplace> (see !marketplace).");
      }
      if (table.running) return void say(`${e.nick}: switch squads after this debate ends.`);
      const [name, pickArg] = arg.trim().split(/\s+/);
      const next = (switches.get(entry.name) ?? Promise.resolve()).then(async () => {
        try {
          const r = await resolveSquad(name, pickArg, say);
          await table.useSquad(r.name);
          describeSquad(table, say, r.skipped, r.warnings);
        } catch (err) {
          if (!table.closed) say(`${e.nick}: ${(err as Error).message.split("\n")[0]}`);
        }
      });
      switches.set(entry.name, next);
      return next;
    }
    case "!stop":
      if (table.running) {
        table.requestStop();
        say(`${e.nick} asked to wrap up. Finishing this turn, then voting.`);
      }
      return;
    case "!ready":
    case "!notready": {
      const value = cmd.toLowerCase() === "!ready" ? "ready" : "not ready";
      if (value === "not ready" && !arg) return void say("Usage: !notready <what blocks it>");
      const r = table.decideGate(e.nick, value, arg);
      if (r !== "OK") say(`${e.nick}: ${r}`);
      return;
    }
    case "!publish": {
      const last = table.last;
      if (!last) return void say("Nothing to publish yet.");
      if (last.task.source.kind !== "issue") return void say("The last task was not a GitHub issue.");
      try {
        const url = await commentOnIssue(last.task, table.record() ?? "");
        say(`Posted the decision to the issue: ${url}`);
      } catch (err) {
        say(`Could not post: ${(err as Error).message.split("\n")[0]}`);
      }
      return;
    }
    case "!marketplace": {
      const [sub, ...more] = arg.trim().split(/\s+/);
      try {
        if (sub === "add" && more[0]) {
          const m = await addMarketplace(more[0]);
          return void say(`Added marketplace ${fmt.bold(m.name)} with ${m.catalog.plugins.length} plugin${m.catalog.plugins.length === 1 ? "" : "s"}. Seat one with !squad <plugin>@${m.name}.`);
        }
        if (sub === "remove" && more[0]) {
          const seated = tables.list().map((t) => t.table.squad);
          const blocker = removalBlocker((await listMarketplaces()).find((m) => m.name === more[0]), seated);
          if (blocker) return void say(`${e.nick}: can't remove ${more[0]}: ${blocker}.`);
          const r = removeMarketplace(more[0]);
          return void say(`Removed marketplace ${more[0]}.${r.uninstalled.length ? ` Uninstalled ${r.uninstalled.join(", ")}.` : ""}`);
        }
        if (sub === "refresh") {
          const results = more[0] && more[0] !== "all"
            ? [await refreshMarketplace(more[0]).then((m) => ({ name: m.name, plugins: m.catalog.plugins.length, error: undefined as string | undefined }))]
            : await refreshAllMarketplaces();
          if (!results.length) return void say("No marketplaces to refresh.");
          return void say(`Refreshed: ${results.map((r) => (r.error ? `${r.name} ${fmt.red(`failed (${r.error})`)}` : `${r.name} (${r.plugins} plugins)`)).join(", ")}.`);
        }
        const ms = await listMarketplaces();
        if (!ms.length) return void say("No marketplaces yet. Add one with !marketplace add owner/repo.");
        for (const m of ms) {
          say(`${fmt.bold(m.name)} ${fmt.grey(`(${m.from.kind === "github" ? m.from.repo : "local folder"})`)}`, "notice");
          for (const p of m.catalog.plugins) say(`  ${p.name}@${m.name}${isSquadPlugin(p) ? fmt.green(" (squad)") : ""}: ${p.description ?? ""}`, "notice");
        }
        say("Each squad ships as a Copilot plugin: its custom agents take the seats and its skills are shared. Seat one with !squad <plugin>@<marketplace>.");
      } catch (err) {
        say(`${e.nick}: ${(err as Error).message.split("\n")[0]}`);
      }
      return;
    }
    case "!temper": {
      const [who, ...nameParts] = arg.trim().split(/\s+/);
      if (!who) {
        const list = catalog();
        if (!list.length) return void say("The temperament catalog is empty. Add some in the web client: Settings > Temperament.");
        say(`${list.length} temperaments in the catalog:`, "notice");
        for (const t of list) say(`  ${fmt.bold(t.name)}: ${t.description}`, "notice");
        const on = table.state().members.filter((m) => m.temperament);
        say(on.length ? `At this table: ${on.map((m) => `${m.nick} is ${m.temperament}`).join(", ")}.` : "No seat at this table has a temperament yet. Attach one with !temper <nick> <name>.");
        return;
      }
      const name = nameParts.join(" ");
      if (!name) return void say("Usage: !temper <nick> <temperament> (or none to clear it)");
      // A squad switch typed just before (the web client sends !squad then !temper) seats first.
      await switches.get(entry.name);
      try {
        const r = table.setTemperament(who, /^(none|off|clear)$/i.test(name) ? undefined : name);
        const when = table.running ? " from the next debate" : "";
        say(r.temperament ? `${r.nick} argues as ${fmt.bold(r.temperament)} at this table${when}.` : `${r.nick} plays the role as written at this table${when}.`);
      } catch (err) {
        say(`${e.nick}: ${(err as Error).message.split("\n")[0]}`);
      }
      return;
    }
    case "!lessons": {
      const nicks = arg ? [arg.trim()] : table.agents.map((a) => a.nick);
      let any = false;
      for (const n of nicks) {
        const r = table.lessonsOf(n);
        if (!r) return void say(`${e.nick}: ${n} is not in this squad.`);
        if (!r.lessons.length) continue;
        any = true;
        say(`${fmt.bold(r.nick)} has learned:`, "notice");
        r.lessons.forEach((l, i) => say(`  ${i + 1}. ${l.text} ${fmt.grey(`(${l.source === "gate" ? "from a person at the gate" : "own retro"}${l.seen > 1 ? `, seen ${l.seen} times` : ""})`)}`, "notice"));
      }
      if (!any) say(`${arg ? arg.trim() : "The squad"} has no lessons yet. They are kept after each debate's retro.`);
      return;
    }
    case "!forget": {
      const [who, which] = arg.trim().split(/\s+/);
      if (!who) return void say("Usage: !forget <nick> [n|all]");
      const n = !which || which === "all" ? undefined : Number(which);
      if (n !== undefined && !Number.isInteger(n)) return void say("Usage: !forget <nick> [n|all]");
      const removed = table.forgetLessons(who, n);
      if (removed === undefined) return void say(`${e.nick}: ${who} is not in this squad.`);
      return void say(removed ? `${who} forgot ${removed} lesson${removed === 1 ? "" : "s"}.` : `${who} has no lesson ${which}.`);
    }
    default:
      if (table.running) table.humanSaid(e.nick, text);
      else if (TEAM_REQUEST.test(text)) return designSquad(entry, text, e.nick);
      else if (!text.startsWith("!")) table.humanSaid(e.nick, text);
  }
}

// Every channel line reaches only the table of that channel, so debates at different tables never mix.
mediator.onMessage((e) => {
  if (e.nick === mediator.nick || pool.isBot(e.nick)) return;
  const entry = tables.byChannel(e.target);
  if (entry) void handle(entry, e);
});

// "create a squad with a designer, a data engineer and a lawyer" works without the !squad new command.
const TEAM_REQUEST = /\b(create|build|make|assemble|set ?up|form|design|put together)\b.{0,40}\b(team|squad)\b/i;

function designSquad(entry: Entry, request: string, requestedBy: string): Promise<void> {
  const { table } = entry;
  const say = sayAt(entry);
  if (table.running) {
    say(`${requestedBy}: wait for the current debate to finish, then ask for a new squad.`);
    return Promise.resolve();
  }
  if (designingAt) {
    say(`${requestedBy}: a squad is being designed at table ${designingAt} right now. Squads are designed one at a time; ask again when it's ready.`);
    return Promise.resolve();
  }
  designingAt = entry.name;
  const next = (switches.get(entry.name) ?? Promise.resolve()).then(async () => {
    try {
      await table.designSquad(request, requestedBy);
    } catch (err) {
      if (!table.closed) say(`${requestedBy}: could not design the squad: ${(err as Error).message.split("\n")[0]}`);
    } finally {
      designingAt = undefined;
    }
  });
  switches.set(entry.name, next);
  return next;
}

sayAt(main)(`roundtable is in session with ${main.table.agents.map((a) => a.nick).join(", ")}. Type !help to see commands, or !table new <name> to open another table.`);

const shutdown = async () => {
  pool.quitAll("roundtable adjourned");
  mediator.quit("roundtable adjourned");
  await client.stop().catch(() => undefined);
  setTimeout(() => process.exit(0), 500);
};
process.on("SIGINT", shutdown);

if (values.task || values.issue) {
  await start(main, values.issue ? () => issueTask(values.issue!) : async () => textTask(values.task!), "cli");
  if (values["exit-after"]) await shutdown();
}
