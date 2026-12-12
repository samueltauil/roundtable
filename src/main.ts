import { parseArgs } from "node:util";
import { CopilotClient } from "@microsoft/copilot-sdk";
import { loadConfig, persona, type MemberConfig } from "./config.ts";
import { IrcBot, fmt } from "./irc/bot.ts";
import { Roundtable, type RunResult } from "./roundtable.ts";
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
const mediator = new IrcBot(cfg.mediator.nick, cfg, "roundtable moderator");
await mediator.connect(); // joins first, so the channel creator (op) can set the topic

// One IRC connection per squad member. Switching squads connects newcomers and lets the others leave.
const bots = new Map<string, IrcBot>();
const botNicks = new Set<string>([mediator.nick.toLowerCase()]);
async function botPool(team: MemberConfig[]): Promise<Map<string, IrcBot>> {
  const wanted = new Set(team.map((m) => m.nick));
  for (const [nick, bot] of bots) {
    if (!wanted.has(nick)) {
      bot.quit("Not in this squad");
      bots.delete(nick);
    }
  }
  await Promise.all(
    team
      .filter((m) => !bots.has(m.nick))
      .map(async (m) => {
        const bot = new IrcBot(m.nick, cfg, `roundtable ${m.role}`);
        await bot.connect();
        bots.set(m.nick, bot);
        botNicks.add(bot.nick.toLowerCase());
      }),
  );
  return bots;
}

const client = new CopilotClient({ mode: "coding-agent" });
await client.start();
const table = new Roundtable(cfg, client, mediator, botPool);
await table.useSquad(await defaultSquad());
table.onLine((l) => console.log(`<${l.nick}> ${strip(l.text)}`));
serveState(table, Number(process.env.STATE_PORT ?? 8091));

let last: RunResult | undefined;
/** A pending !squad switch; a !task sent right after it waits for the new squad. */
let squadSwitch: Promise<void> = Promise.resolve();

async function start(load: () => Promise<Task>, requestedBy: string): Promise<void> {
  await squadSwitch;
  if (table.running) {
    void mediator.say(`${requestedBy}: a debate is already running. Use !stop to jump to the vote.`);
    return;
  }
  let task: Task;
  try {
    task = await load();
  } catch (err) {
    void mediator.say(`${requestedBy}: could not load that task: ${(err as Error).message.split("\n")[0]}`);
    return;
  }
  try {
    last = await table.run(task);
    console.log(`[roundtable] decision record: ${last.dir}`);
  } catch (err) {
    console.error(err);
    void mediator.say(`The run failed: ${(err as Error).message.split("\n")[0]}`);
  }
}

const help = [
  `${fmt.bold("!task")} <idea>            start a debate on a free-text task`,
  `${fmt.bold("!issue")} owner/repo#123   start a debate on a real GitHub issue`,
  `${fmt.bold("!status")}                 show the ledger`,
  `${fmt.bold("!squad")} [name]           list installed squads, or switch to one (a marketplace plugin name installs it)`,
  `${fmt.bold("!squad")} owner/repo [a,b]  seat a repository's own Copilot custom agents (.github/agents)`,
  `${fmt.bold("!squad")} plugin@market    install a squad from a marketplace (the plugin's agents and shared skills) and seat it`,
  `${fmt.bold("!marketplace")} [add|refresh|remove] [owner/repo|name|all]  list squads in every marketplace, add one, re-read catalogs, or remove one`,
  `${fmt.bold("!squad new")} <description> let Copilot design a new squad, for example: !squad new a data engineer, a lawyer and a skeptical CFO`,
  `${fmt.bold("!stop")}                   end the debate and call the vote`,
  `${fmt.bold("!ready")} [reason]         open the Ready to build gate for the last spec (people only)`,
  `${fmt.bold("!notready")} <reason>      keep the gate closed and say what blocks it`,
  `${fmt.bold("!publish")}                post the last decision and spec as a comment on its issue`,
  `${fmt.bold("!lessons")} [nick]         show what the squad (or one agent) has learned from past debates`,
  `${fmt.bold("!forget")} <nick> [n|all]  drop one lesson (by number) or all of an agent's lessons`,
  `Anything else you say is heard by the squad. Mention a bot by nick to get its attention.`,
];

mediator.onMessage(async (e) => {
  if (botNicks.has(e.nick.toLowerCase())) return;
  const text = e.message.trim();
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(" ");
  switch (cmd.toLowerCase()) {
    case "!help":
      for (const l of help) void mediator.say(l, "notice");
      return;
    case "!task":
      if (!arg) return void mediator.say("Usage: !task <what should we build?>");
      return start(async () => textTask(arg), e.nick);
    case "!issue":
      if (!arg) return void mediator.say("Usage: !issue owner/repo#123");
      void mediator.say(`Fetching ${arg} from GitHub...`);
      return start(() => issueTask(arg), e.nick);
    case "!status":
      for (const l of table.board()) void mediator.say(l);
      return;
    case "!squad": {
      if (/^new\b/i.test(arg)) {
        const request = arg.replace(/^new\s*/i, "");
        if (!request) return void mediator.say("Usage: !squad new <the roles you want, and how they should behave>");
        return designSquad(request, e.nick);
      }
      const squads = loadConfig().squads;
      if (!arg) {
        for (const [name, s] of Object.entries(squads))
          void mediator.say(`${name === table.squad ? fmt.green("*") : " "} ${fmt.bold(name)}: ${s.label} (${s.team.map((m) => m.nick).join(", ")})`);
        return void mediator.say("Switch with !squad <name>, or seat a squad from a marketplace with !squad <plugin>@<marketplace> (see !marketplace).");
      }
      if (table.running) return void mediator.say(`${e.nick}: switch squads after this debate ends.`);
      const [name, pickArg] = arg.trim().split(/\s+/);
      squadSwitch = squadSwitch.then(async () => {
        try {
          let skipped: string[] = [];
          let warnings: string[] = [];
          const fromMarket = name.includes("@") || (!name.includes("/") && !loadConfig().squads[name]);
          if (fromMarket) {
            void mediator.say(`Installing the ${fmt.bold(name)} squad from its marketplace...`);
            const r = await installSquad(name);
            skipped = r.skipped;
            warnings = r.warnings;
            await table.useSquad(r.name);
          } else if (name.includes("/")) {
            void mediator.say(`Reading ${fmt.bold(name)}'s Copilot custom agents...`);
            const r = await loadRepoSquad(name, pickArg?.split(",").map((p) => p.trim()).filter(Boolean));
            skipped = r.skipped;
          }
          if (!fromMarket) await table.useSquad(name);
          const s = loadConfig().squads[table.squad];
          void mediator.say(`Squad is now ${fmt.bold(s.label)}: ${s.team.map((m) => `${m.nick}${m.veto ? " (veto)" : ""}`).join(", ")}.`);
          if (s.source?.plugin) void mediator.say(fmt.grey(`Plugin ${s.source.plugin}${s.source.version ? ` v${s.source.version}` : ""}: its custom agents take the seats${s.skills?.length ? ` and share ${s.skills.length} skill${s.skills.length === 1 ? "" : "s"} (${s.skills.map((p) => p.split("/").at(-2)?.replace(/^\d+-/, "")).join(", ")})` : ""}.${warnings.length ? ` Warnings: ${warnings.join("; ")}.` : ""}${skipped.length ? ` Skipped: ${skipped.join(", ")}.` : ""}`));
          else if (s.source?.repo) void mediator.say(fmt.grey(`Personas from ${s.source.repo}/${s.source.dir}${s.source.squadFile ? " arranged by .github/roundtable.json" : ""}.${skipped.length ? ` Skipped (not invocable by models): ${skipped.join(", ")}.` : ""}`));
        } catch (err) {
          void mediator.say(`${e.nick}: ${(err as Error).message.split("\n")[0]}`);
        }
      });
      return squadSwitch;
    }
    case "!stop":
      if (table.running) {
        table.requestStop();
        void mediator.say(`${e.nick} asked to wrap up. Finishing this turn, then voting.`);
      }
      return;
    case "!ready":
    case "!notready": {
      const value = cmd.toLowerCase() === "!ready" ? "ready" : "not ready";
      if (value === "not ready" && !arg) return void mediator.say("Usage: !notready <what blocks it>");
      const r = table.decideGate(e.nick, value, arg);
      if (r !== "OK") void mediator.say(`${e.nick}: ${r}`);
      return;
    }
    case "!publish": {
      if (!last) return void mediator.say("Nothing to publish yet.");
      if (last.task.source.kind !== "issue") return void mediator.say("The last task was not a GitHub issue.");
      try {
        const url = await commentOnIssue(last.task, table.record() ?? "");
        void mediator.say(`Posted the decision to the issue: ${url}`);
      } catch (err) {
        void mediator.say(`Could not post: ${(err as Error).message.split("\n")[0]}`);
      }
      return;
    }
    case "!marketplace": {
      const [sub, ...more] = arg.trim().split(/\s+/);
      try {
        if (sub === "add" && more[0]) {
          const m = await addMarketplace(more[0]);
          void mediator.say(`Added marketplace ${fmt.bold(m.name)} with ${m.catalog.plugins.length} plugin${m.catalog.plugins.length === 1 ? "" : "s"}. Seat one with !squad <plugin>@${m.name}.`);
          return;
        }
        if (sub === "remove" && more[0]) {
          const blocker = removalBlocker((await listMarketplaces()).find((m) => m.name === more[0]), table.squad);
          if (blocker) return void mediator.say(`${e.nick}: can't remove ${more[0]}: ${blocker}.`);
          const r = removeMarketplace(more[0]);
          return void mediator.say(`Removed marketplace ${more[0]}.${r.uninstalled.length ? ` Uninstalled ${r.uninstalled.join(", ")}.` : ""}`);
        }
        if (sub === "refresh") {
          const results = more[0] && more[0] !== "all"
            ? [await refreshMarketplace(more[0]).then((m) => ({ name: m.name, plugins: m.catalog.plugins.length, error: undefined as string | undefined }))]
            : await refreshAllMarketplaces();
          if (!results.length) return void mediator.say("No marketplaces to refresh.");
          return void mediator.say(`Refreshed: ${results.map((r) => (r.error ? `${r.name} ${fmt.red(`failed (${r.error})`)}` : `${r.name} (${r.plugins} plugins)`)).join(", ")}.`);
        }
        const ms = await listMarketplaces();
        if (!ms.length) return void mediator.say("No marketplaces yet. Add one with !marketplace add owner/repo.");
        for (const m of ms) {
          void mediator.say(`${fmt.bold(m.name)} ${fmt.grey(`(${m.from.kind === "github" ? m.from.repo : "local folder"})`)}`, "notice");
          for (const p of m.catalog.plugins) void mediator.say(`  ${p.name}@${m.name}${isSquadPlugin(p) ? fmt.green(" (squad)") : ""}: ${p.description ?? ""}`, "notice");
        }
        void mediator.say("Each squad ships as a Copilot plugin: its custom agents take the seats and its skills are shared. Seat one with !squad <plugin>@<marketplace>.");
      } catch (err) {
        void mediator.say(`${e.nick}: ${(err as Error).message.split("\n")[0]}`);
      }
      return;
    }
    case "!lessons": {
      const nicks = arg ? [arg.trim()] : table.agents.map((a) => a.nick);
      let any = false;
      for (const n of nicks) {
        const r = table.lessonsOf(n);
        if (!r) return void mediator.say(`${e.nick}: ${n} is not in this squad.`);
        if (!r.lessons.length) continue;
        any = true;
        void mediator.say(`${fmt.bold(r.nick)} has learned:`, "notice");
        r.lessons.forEach((l, i) => void mediator.say(`  ${i + 1}. ${l.text} ${fmt.grey(`(${l.source === "gate" ? "from a person at the gate" : "own retro"}${l.seen > 1 ? `, seen ${l.seen} times` : ""})`)}`, "notice"));
      }
      if (!any) void mediator.say(`${arg ? arg.trim() : "The squad"} has no lessons yet. They are kept after each debate's retro.`);
      return;
    }
    case "!forget": {
      const [who, which] = arg.trim().split(/\s+/);
      if (!who) return void mediator.say("Usage: !forget <nick> [n|all]");
      const n = !which || which === "all" ? undefined : Number(which);
      if (n !== undefined && !Number.isInteger(n)) return void mediator.say("Usage: !forget <nick> [n|all]");
      const removed = table.forgetLessons(who, n);
      if (removed === undefined) return void mediator.say(`${e.nick}: ${who} is not in this squad.`);
      return void mediator.say(removed ? `${who} forgot ${removed} lesson${removed === 1 ? "" : "s"}.` : `${who} has no lesson ${which}.`);
    }
    default:
      if (table.running) table.humanSaid(e.nick, text);
      else if (TEAM_REQUEST.test(text)) return designSquad(text, e.nick);
  }
});

// "create a squad with a designer, a data engineer and a lawyer" works without the !squad new command.
const TEAM_REQUEST = /\b(create|build|make|assemble|set ?up|form|design|put together)\b.{0,40}\b(team|squad)\b/i;

function designSquad(request: string, requestedBy: string): Promise<void> {
  if (table.running) {
    void mediator.say(`${requestedBy}: wait for the current debate to finish, then ask for a new squad.`);
    return Promise.resolve();
  }
  squadSwitch = squadSwitch.then(async () => {
    try {
      await table.designSquad(request, requestedBy);
    } catch (err) {
      void mediator.say(`${requestedBy}: could not design the squad: ${(err as Error).message.split("\n")[0]}`);
    }
  });
  return squadSwitch;
}

void mediator.say(`roundtable is in session with ${table.agents.map((a) => a.nick).join(", ")}. Type !help to see commands.`);

const shutdown = async () => {
  for (const b of [mediator, ...bots.values()]) b.quit("roundtable adjourned");
  await client.stop().catch(() => undefined);
  setTimeout(() => process.exit(0), 500);
};
process.on("SIGINT", shutdown);

if (values.task || values.issue) {
  await start(values.issue ? () => issueTask(values.issue!) : async () => textTask(values.task!), "cli");
  if (values["exit-after"]) await shutdown();
}
