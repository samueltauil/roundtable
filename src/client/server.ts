// Web IRC client for watching the roundtable tables and starting tasks from a browser.
// The server holds one real IRC connection (irc-framework) that joins every table's channel, and relays it to browsers over SSE.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import IRC from "irc-framework";
import { ROOT, loadAgent, loadConfig } from "../config.ts";
import { LessonBook } from "../lessons.ts";
import { loadSeatTemperaments } from "../seat-temperaments.ts";
import { findTemperament } from "../settings.ts";
import { createAgent, listAgents, saveSquad, type AgentSpec, type SquadMemberSpec } from "../squads.ts";
import { contributeSquad, contributionState, contributionTargets, deleteLocalSquad, localSquads, planContribution } from "../local-squads.ts";
import { DEFAULT_TEMPERAMENTS, MAX_DESCRIPTION, MAX_NAME, MAX_TEMPERAMENTS, applyChange, catalog, envLocked, readSettings, writeSettings } from "../settings.ts";
import { probeIrc } from "../irc/probe.ts";
import { addMarketplace, inspectPlugin, installSquad, isPinned, isSquadPlugin, listMarketplaces, refreshAllMarketplaces, refreshMarketplace, removalBlocker, removeMarketplace, uninstallSquad, type PluginInspection } from "../marketplace.ts";

const cfg = loadConfig();
const HTTP_PORT = Number(process.env.CLIENT_PORT ?? 8080);
const NICK = process.env.CLIENT_NICK ?? "presenter";
const MESSAGE_BYTES = 400;
/** The main table's channel; it always exists. */
const MAIN_CHANNEL = cfg.irc.channel;
const MAIN_TABLE = "roundtable";

type BoardPhase = string;
/** One open table, as the orchestrator's /stream lists it (see multi-table contract). */
interface TableInfo {
  name: string;
  channel: string;
  main: boolean;
  squad: { name: string; label: string };
  phase: BoardPhase;
  task?: { title: string };
}
/** A channel member and its channel modes ("o" operator, "v" voice). */
interface Member { nick: string; modes: string[] }
type Event =
  | { type: "msg"; channel: string; ts: number; nick: string; text: string; kind: "privmsg" | "action" | "notice" }
  | { type: "info"; channel: string; ts: number; text: string }
  | { type: "topic"; channel: string; topic: string }
  | { type: "users"; channel: string; users: Member[] }
  | { type: "status"; connected: boolean; nick: string; channel: string; server: string }
  | { type: "tables"; max: number; tables: TableInfo[] }
  | { type: "state"; table: string; state: unknown }
  | { type: "closed"; table: string };

const BASE_URL = (process.env.ROUNDTABLE_STATE_URL ?? "http://127.0.0.1:8091/state").replace(/\/state$/, "");
const STREAM_URL = `${BASE_URL}/stream`;
const STATE_URL = `${BASE_URL}/state`;

const HISTORY_CAP = 1000;
/** Per channel: chat history, who's in it and its topic. Keys are lowercased channel names. */
interface Chan { name: string; history: Event[]; users: Map<string, string[]>; topic: string }
const chans = new Map<string, Chan>();
const chan = (c: string): Chan | undefined => chans.get(c.toLowerCase());
const clients = new Set<ServerResponse>();
let connected = false;

/** Board state per table name; null while the orchestrator is offline. */
const boards = new Map<string, unknown>();
let maxTables = Number(process.env.ROUNDTABLE_MAX_TABLES ?? 3) || 3;
const squadLabel = (name: string): string => loadConfig().squads[name]?.label ?? name;
/** The main table as known without the orchestrator's table list (offline, or an orchestrator without /stream). */
function mainTableFrom(board: unknown): TableInfo {
  const b = board as { squad?: { name?: string; label?: string }; phase?: string; task?: { title?: string } } | null;
  const squad = b?.squad?.name ?? cfg.squad;
  return {
    name: MAIN_TABLE,
    channel: MAIN_CHANNEL,
    main: true,
    squad: { name: squad, label: b?.squad?.label ?? squadLabel(squad) },
    phase: b?.phase ?? "idle",
    task: b?.task?.title ? { title: b.task.title } : undefined,
  };
}
let tables: TableInfo[] = [mainTableFrom(null)];

function send(res: ServerResponse, e: Event): void {
  res.write(`data: ${JSON.stringify(e)}\n\n`);
}
function broadcast(e: Event): void {
  for (const c of clients) send(c, e);
}
/** Broadcasts a channel event and keeps it in that channel's history. */
function record(e: Extract<Event, { type: "msg" | "info" }>): void {
  const c = chan(e.channel);
  if (!c) return;
  c.history.push(e);
  if (c.history.length > HISTORY_CAP) c.history.shift();
  broadcast(e);
}
const status = (): Event => ({ type: "status", connected, nick: irc.user?.nick ?? NICK, channel: MAIN_CHANNEL, server: `${cfg.irc.host}:${cfg.irc.port}` });
const usersEvent = (c: Chan): Event => ({ type: "users", channel: c.name, users: [...c.users].sort(([a], [b]) => a.localeCompare(b)).map(([nick, modes]) => ({ nick, modes })) });

/** Joins every table's channel and leaves the ones whose table is gone. The main channel is always kept. */
function syncChannels(): void {
  const want = new Map(tables.map((t) => [t.channel.toLowerCase(), t.channel]));
  want.set(MAIN_CHANNEL.toLowerCase(), MAIN_CHANNEL);
  for (const [key, name] of want) {
    if (chans.has(key)) continue;
    chans.set(key, { name, history: [], users: new Map(), topic: "" });
    if (connected) irc.join(name);
  }
  for (const [key, c] of chans) {
    if (want.has(key)) continue;
    chans.delete(key);
    if (connected) irc.part(c.name);
  }
}
function setTables(list: TableInfo[], max = maxTables): void {
  if (!list.some((t) => t.main)) list = [mainTableFrom(boards.get(MAIN_TABLE) ?? null), ...list];
  const changed = JSON.stringify([list, max]) !== JSON.stringify([tables, maxTables]);
  const gone = tables.filter((t) => !list.some((n) => n.name === t.name)).map((t) => t.name);
  tables = list;
  maxTables = max;
  syncChannels();
  // Only drop boards of tables that were listed and are gone: a new table's state can arrive before the list names it.
  for (const name of gone) boards.delete(name);
  if (changed) broadcast({ type: "tables", max: maxTables, tables });
}
const tablesEvent = (): Event => ({ type: "tables", max: maxTables, tables });
syncChannels();

const irc = new IRC.Client();
irc.on("registered", () => {
  connected = true;
  for (const c of chans.values()) irc.join(c.name);
  broadcast(status());
});
irc.on("socket close", () => {
  connected = false;
  broadcast(status());
});
irc.on("nick in use", () => irc.changeNick(`${NICK}_`));
irc.on("message", (e: { nick: string; target: string; message: string; type: "privmsg" | "action" | "notice" }) => {
  const c = chan(e.target);
  if (c) record({ type: "msg", channel: c.name, ts: Date.now(), nick: e.nick, text: e.message, kind: e.type });
});
irc.on("topic", (e: { channel: string; topic: string }) => {
  const c = chan(e.channel);
  if (!c) return;
  c.topic = e.topic;
  broadcast({ type: "topic", channel: c.name, topic: c.topic });
});
irc.on("userlist", (e: { channel: string; users: { nick: string; modes?: string[] }[] }) => {
  const c = chan(e.channel);
  if (!c) return;
  c.users.clear();
  for (const u of e.users) c.users.set(u.nick, [...(u.modes ?? [])]);
  broadcast(usersEvent(c));
});
irc.on("join", (e: { nick: string; channel: string }) => {
  const c = chan(e.channel);
  if (!c) return;
  c.users.set(e.nick, []);
  broadcast(usersEvent(c));
  if (e.nick !== irc.user.nick) record({ type: "info", channel: c.name, ts: Date.now(), text: `${e.nick} joined` });
});
for (const ev of ["part", "kick", "quit"]) {
  irc.on(ev, (e: { nick: string; kicked?: string; channel?: string }) => {
    const who = e.kicked ?? e.nick;
    // A quit has no channel: it leaves every channel the user was in.
    const affected = e.channel ? [chan(e.channel)].filter((c): c is Chan => !!c) : [...chans.values()];
    for (const c of affected) {
      if (!c.users.delete(who)) continue;
      broadcast(usersEvent(c));
      record({ type: "info", channel: c.name, ts: Date.now(), text: `${who} left` });
    }
  });
}
irc.on("nick", (e: { nick: string; new_nick: string }) => {
  for (const c of chans.values()) {
    const modes = c.users.get(e.nick);
    if (!modes) continue;
    c.users.delete(e.nick);
    c.users.set(e.new_nick, modes);
    broadcast(usersEvent(c));
  }
});
/** Channel member modes (+o MediatorBot, +v the seated squad): kept per channel so the page can mark who is at the table. */
irc.on("mode", (e: { target: string; modes: { mode: string; param?: string }[] }) => {
  const c = chan(e.target);
  if (!c) return;
  let changed = false;
  for (const m of e.modes) {
    const letter = m.mode.slice(1);
    if (!m.param || !["o", "v", "h", "a", "q"].includes(letter)) continue;
    const cur = c.users.get(m.param);
    if (!cur) continue;
    const next = m.mode.startsWith("+") ? [...new Set([...cur, letter])] : cur.filter((x) => x !== letter);
    c.users.set(m.param, next);
    changed = true;
  }
  if (changed) broadcast(usersEvent(c));
});
irc.connect({
  host: cfg.irc.host,
  port: cfg.irc.port,
  tls: cfg.irc.tls,
  password: cfg.irc.password,
  nick: NICK,
  username: "webclient",
  gecos: "roundtable web client",
  message_max_length: MESSAGE_BYTES + 9, // Leave room for the CTCP ACTION wrapper on /me.
  auto_reconnect: true,
});

const page = () => readFileSync(join(ROOT, "src", "client", "index.html"), "utf8").replace("__MESSAGE_BYTES__", String(MESSAGE_BYTES));

/** Reads an SSE response and hands each `data:` payload to onData. */
async function readSse(res: Response, onData: (data: string) => void): Promise<void> {
  if (!res.body) return;
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk as Uint8Array, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = block
        .split("\n")
        .filter((l) => l.startsWith("data: "))
        .map((l) => l.slice(6))
        .join("\n");
      if (data) onData(data);
    }
  }
}

function onStreamEvent(e: { type?: string; table?: string; state?: unknown; tables?: TableInfo[]; max?: number }): void {
  if (e.type === "tables" && Array.isArray(e.tables)) setTables(e.tables, Number(e.max) || maxTables);
  else if (e.type === "state" && typeof e.table === "string") {
    boards.set(e.table, e.state ?? null);
    broadcast({ type: "state", table: e.table, state: e.state ?? null });
  } else if (e.type === "closed" && typeof e.table === "string") {
    boards.delete(e.table);
    broadcast({ type: "closed", table: e.table });
    if (e.table !== MAIN_TABLE) setTables(tables.filter((t) => t.name !== e.table));
  }
}

/**
 * Follows the orchestrator's multi-table stream and relays it; reconnects if the orchestrator restarts.
 * An orchestrator without /stream (404) only has the main table: follow its /state and list that one table.
 */
async function followBoard(): Promise<never> {
  for (;;) {
    try {
      let res = await fetch(STREAM_URL);
      if (res.status === 404) {
        res = await fetch(STATE_URL);
        if (!res.ok || !res.body) throw new Error(String(res.status));
        await readSse(res, (data) => {
          const board = JSON.parse(data);
          boards.set(MAIN_TABLE, board);
          setTables([mainTableFrom(board)]);
          broadcast({ type: "state", table: MAIN_TABLE, state: board });
        });
      } else {
        if (!res.ok || !res.body) throw new Error(String(res.status));
        await readSse(res, (data) => onStreamEvent(JSON.parse(data)));
      }
    } catch {
      // orchestrator not running yet
    }
    // Offline: the board goes blank. The table list stays until the orchestrator says otherwise.
    for (const [name, board] of boards) {
      if (board === null) continue;
      boards.set(name, null);
      broadcast({ type: "state", table: name, state: null });
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}
void followBoard();

/* ---------- Squads and agents (see src/squads.ts) ---------- */
const inspections = new Map<string, PluginInspection>();
/** Squads seated at any open table, from the table list and each table's board (unknown while the orchestrator is offline). */
function seatedSquads(): string[] {
  const names = new Set<string>();
  for (const t of tables) if (t.squad?.name) names.add(t.squad.name);
  for (const b of boards.values()) {
    const n = (b as { squad?: { name?: string } } | null)?.squad?.name;
    if (n) names.add(n);
  }
  return [...names];
}
/** The main table's squad: what the marketplace list calls "active". */
const mainSquad = (): string | undefined => (boards.get(MAIN_TABLE) as { squad?: { name?: string } } | null | undefined)?.squad?.name ?? tables.find((t) => t.main)?.squad?.name;
/** Tables where a squad sits, for error messages. */
const seatedAt = (squad: string): string => tables.filter((t) => t.squad?.name === squad).map((t) => t.channel).join(", ") || "a table";
/** Why a marketplace can't be removed, checking the squad seated at every table. */
function blockerFor(entry: Parameters<typeof removalBlocker>[0]): string | undefined {
  return removalBlocker(entry, seatedSquads());
}
function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
      if (body.length > 20000) reject(new Error("request too large"));
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
  });
}

/** Saved settings for the page: secrets are never sent back, only whether they are set. */
function settingsView() {
  const saved = readSettings();
  const now = loadConfig();
  const { password, sasl, ...irc } = saved.irc ?? {};
  // What the processes started with versus what they'd get now: those differences need a restart.
  const pick = (c: typeof cfg) => ({ host: c.irc.host, port: c.irc.port, tls: c.irc.tls, channel: c.irc.channel, nickSuffix: c.irc.nickSuffix, password: !!c.irc.password, sasl: c.irc.sasl?.account ?? "", maxRounds: c.debate.maxRounds, typingDelay: c.debate.typingDelay, reflect: c.debate.reflect !== false, learn: c.debate.learn !== false, model: c.model ?? "" });
  const was = pick(cfg), will = pick(now);
  const restart = (Object.keys(was) as (keyof typeof was)[]).filter((k) => was[k] !== will[k]);
  return {
    settings: { irc: { ...irc, hasPassword: !!password, sasl: sasl ? { account: sasl.account, hasPassword: true } : null }, debate: saved.debate ?? {}, model: saved.model ?? "" },
    effective: { ...will, password: undefined, hasPassword: will.password },
    locked: envLocked(),
    restart,
    temperaments: catalog(saved),
    starter: !saved.temperaments,
    defaults: DEFAULT_TEMPERAMENTS,
    limits: { temperaments: MAX_TEMPERAMENTS, name: MAX_NAME, description: MAX_DESCRIPTION },
  };
}

/** One seat of an installed squad, for the agent card: who it is, how it is seated and what it has learned. */
function agentCard(query: URLSearchParams) {
  const cfg = loadConfig();
  const squadName = query.get("squad") ?? "", nickName = (query.get("nick") ?? "").toLowerCase();
  const sq = cfg.squads[squadName];
  const m = sq?.team.find((t) => t.nick.toLowerCase() === nickName);
  if (!sq || !m) throw new Error(`${nickName || "that seat"} is not in ${squadName || "that squad"}`);
  let doc: ReturnType<typeof loadAgent> | undefined;
  try {
    doc = loadAgent(m.agent, m.profile);
  } catch {
    doc = undefined;
  }
  const table = query.get("table");
  const saved = table ? loadSeatTemperaments(table, squadName).get(m.nick.toLowerCase()) : undefined;
  const t = saved ? findTemperament(saved) : undefined;
  const lessons = new LessonBook().load(m);
  const body = doc?.body.trim() ?? "";
  return {
    nick: m.nick,
    role: m.role,
    veto: m.veto,
    duty: m.duty ?? null,
    brief: m.brief ?? null,
    color: m.color ?? null,
    agent: m.agent,
    squad: { name: squadName, label: sq.label },
    description: typeof doc?.meta.description === "string" ? doc.meta.description : "",
    model: doc?.model ?? null,
    profile: (m.profile ?? `.github/agents/${m.agent}.agent.md`).replace(/\\/g, "/"),
    source: sq.source ?? null,
    body: body.length > 8000 ? `${body.slice(0, 8000)}\n\n(Profile trimmed.)` : body,
    temperament: t ? { name: t.name, description: t.description } : null,
    lessons: { count: lessons.length, recent: lessons.slice(-5).reverse().map((l) => ({ text: l.text, source: l.source, seen: l.seen })) },
  };
}

async function api(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): Promise<void> {
  const json = (code: number, v: unknown): void => void res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(v));
  // These endpoints write files: accept only same-machine JSON requests (blocks cross-site forms and DNS rebinding).
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  if (!["127.0.0.1", "localhost"].includes(host)) return json(403, { error: "forbidden host" });
  if (req.method === "POST" && !String(req.headers["content-type"] ?? "").startsWith("application/json")) return json(415, { error: "send JSON" });
  try {
    if (req.method === "GET" && path === "/api/settings") return json(200, settingsView());
    if (req.method === "POST" && path === "/api/settings") {
      writeSettings(applyChange(readSettings(), await readJson(req)));
      return json(200, settingsView());
    }
    if (req.method === "POST" && path === "/api/settings/test") {
      const b = await readJson(req);
      const saved = readSettings().irc ?? {};
      const port = Number(b.port);
      if (!String(b.host ?? "").trim() || !Number.isInteger(port) || port < 1 || port > 65535) return json(400, { error: "enter a host and a port" });
      const account = typeof b.saslAccount === "string" ? b.saslAccount.trim() : "";
      const saslPassword = typeof b.saslPassword === "string" && b.saslPassword ? b.saslPassword : saved.sasl?.account === account ? saved.sasl?.password : undefined;
      return json(200, await probeIrc({
        host: String(b.host).trim(),
        port,
        tls: !!b.tls,
        password: typeof b.password === "string" && b.password ? b.password : b.useSavedPassword ? saved.password : undefined,
        sasl: account && saslPassword ? { account, password: saslPassword } : undefined,
        channel: typeof b.channel === "string" && /^[#&][^\s,]{1,49}$/.test(b.channel) ? b.channel : undefined,
      }));
    }
    if (req.method === "GET" && path === "/api/squads") {
      const cfg = loadConfig();
      return json(200, { squads: cfg.squads, defaultSquad: cfg.squad, agents: listAgents() });
    }
    if (req.method === "GET" && path === "/api/agent") return json(200, agentCard(query));
    if (req.method === "GET" && path === "/api/marketplace") {
      const ms = await listMarketplaces();
      const squads = loadConfig().squads;
      return json(200, {
        active: mainSquad(),
        seated: seatedSquads(),
        marketplaces: ms.map((m) => ({
          name: m.name,
          from: m.from.kind === "github" ? m.from.repo : "local",
          kind: m.from.kind,
          ref: m.from.kind === "github" ? m.from.ref : undefined,
          description: m.catalog.metadata?.description,
          owner: m.catalog.owner?.name,
          version: m.catalog.metadata?.version,
          fetchedAt: m.fetchedAt,
          pinned: isPinned(m),
          blocker: blockerFor(m),
          plugins: m.catalog.plugins.map((p) => {
            const id = `${p.name}@${m.name}`;
            const sq = squads[id];
            const seen = inspections.get(`${id}|${m.fetchedAt}`);
            return {
              id,
              name: p.name,
              description: p.description,
              version: p.version,
              category: p.category,
              keywords: p.keywords ?? [],
              squad: isSquadPlugin(p),
              inspection: seen,
              installed: sq
                ? { version: sq.source?.version, label: sq.label, skills: (sq.skills ?? []).map((s) => s.split("/").at(-2)?.replace(/^\d+-/, "")), team: sq.team.map((t) => ({ nick: t.nick, role: t.role, veto: !!t.veto, duty: t.duty, short: t.short, color: t.color })) }
                : null,
              update: !!sq && !!p.version && (sq.source?.catalogVersion ?? sq.source?.version) !== p.version,
            };
          }),
        })),
      });
    }
    if (req.method === "GET" && path === "/api/plugins/inspect") {
      const id = String(query.get("id") ?? "");
      const entry = (await listMarketplaces()).find((m) => id.endsWith(`@${m.name}`));
      const key = `${id}|${entry?.fetchedAt}`;
      if (!inspections.has(key)) inspections.set(key, await inspectPlugin(id));
      return json(200, inspections.get(key));
    }
    if (req.method === "POST" && path.startsWith("/api/marketplace/")) {
      const b = await readJson(req);
      const op = path.slice("/api/marketplace/".length);
      if (op === "add") {
        const m = await addMarketplace(String(b.source ?? ""));
        return json(201, { name: m.name, plugins: m.catalog.plugins.length });
      }
      const name = String(b.name ?? "");
      if (op === "refresh-all") return json(200, { results: await refreshAllMarketplaces() });
      if (op === "refresh") {
        const m = await refreshMarketplace(name);
        return json(200, { name: m.name, plugins: m.catalog.plugins.length });
      }
      if (op === "remove") {
        const blocker = blockerFor((await listMarketplaces()).find((x) => x.name === name));
        if (blocker) return json(409, { error: blocker });
        return json(200, removeMarketplace(name));
      }
    }
    if (req.method === "POST" && path.startsWith("/api/plugins/")) {
      const b = await readJson(req);
      const id = String(b.id ?? "");
      const op = path.slice("/api/plugins/".length);
      if (op === "install") {
        const r = await installSquad(id);
        return json(200, { name: r.name, team: r.squad.team.map((t) => t.nick), skills: r.squad.skills?.length ?? 0, warnings: r.warnings, skipped: r.skipped });
      }
      if (op === "uninstall") {
        if (seatedSquads().includes(id)) return json(409, { error: `this squad is seated at ${seatedAt(id)}; switch squads there first` });
        return json(200, { removed: uninstallSquad(id) });
      }
    }
    if (req.method === "GET" && path === "/api/local-squads") {
      const states = query.get("states") === "1";
      const teams = await Promise.all(
        localSquads().map(async ([name, sq]) => ({
          name,
          label: sq.label,
          description: sq.description,
          local: sq.source.local,
          team: sq.team.map((t) => ({ nick: t.nick, role: t.role, veto: !!t.veto, duty: t.duty, short: t.short, color: t.color, isNew: !!t.profile })),
          seated: seatedSquads().includes(name),
          prState: states && sq.source.local.contribution ? await contributionState(name).catch(() => undefined) : undefined,
        })),
      );
      return json(200, { teams, targets: await contributionTargets() });
    }
    if (req.method === "POST" && path.startsWith("/api/local-squads/")) {
      const b = await readJson(req);
      const name = String(b.name ?? "");
      const marketplace = b.marketplace ? String(b.marketplace) : undefined;
      const op = path.slice("/api/local-squads/".length);
      if (op === "plan") return json(200, await planContribution(name, marketplace));
      if (op === "contribute") return json(200, await contributeSquad(name, marketplace));
      if (op === "delete") {
        if (seatedSquads().includes(name)) return json(409, { error: `this squad is at ${seatedAt(name)}; seat another squad there first` });
        deleteLocalSquad(name);
        return json(200, { deleted: name });
      }
    }
    if (req.method === "POST" && path === "/api/say") {
      const b = await readJson(req);
      const text = String(b.text ?? "").replace(/[\r\n]+/g, " ").trim();
      const c = chan(b.channel ? String(b.channel) : MAIN_CHANNEL);
      if (!c) return json(400, { error: `unknown channel ${String(b.channel)}` });
      if (!text) return json(400, { error: "empty message" });
      if (Buffer.byteLength(text) > MESSAGE_BYTES) return json(400, { error: `message exceeds ${MESSAGE_BYTES} UTF-8 bytes` });
      if (!connected) return json(400, { error: "not connected to IRC" });
      const action = text.match(/^\/me\s+(.+)/i);
      if (action) irc.action(c.name, action[1]);
      else irc.say(c.name, text);
      // IRC servers don't echo your own messages back, so add it locally.
      record({ type: "msg", channel: c.name, ts: Date.now(), nick: irc.user.nick, text: action ? action[1] : text, kind: action ? "action" : "privmsg" });
      return json(200, { ok: true, channel: c.name });
    }
    if (req.method === "POST" && path === "/api/agents") return json(201, createAgent((await readJson(req)) as unknown as AgentSpec));
    if (req.method === "POST" && path === "/api/squads") {
      const b = await readJson(req);
      return json(201, { name: saveSquad(String(b.name ?? b.label ?? ""), String(b.label ?? ""), b.description ? String(b.description) : undefined, (Array.isArray(b.team) ? b.team : []) as SquadMemberSpec[]) });
    }
    json(404, { error: "not found" });
  } catch (err) {
    json(400, { error: (err as Error).message });
  }
}

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname.startsWith("/api/")) return void api(req, res, url.pathname, url.searchParams);
  if (req.method === "GET" && url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(page());
    return;
  }
  if (req.method === "GET" && /^\/assets\/[\w.-]+\.svg$/.test(url.pathname)) {
    try {
      res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-cache" });
      res.end(readFileSync(join(ROOT, "assets", url.pathname.slice("/assets/".length))));
    } catch {
      res.writeHead(404).end();
    }
    return;
  }
  if (req.method === "GET" && url.pathname === "/events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    send(res, status());
    send(res, tablesEvent());
    for (const c of chans.values()) {
      if (c.topic) send(res, { type: "topic", channel: c.name, topic: c.topic });
      send(res, usersEvent(c));
      for (const e of c.history) send(res, e);
    }
    for (const t of tables) send(res, { type: "state", table: t.name, state: boards.get(t.name) ?? null });
    clients.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => {
      clearInterval(ping);
      clients.delete(res);
    });
    return;
  }
  res.writeHead(404).end();
}).listen(HTTP_PORT, "127.0.0.1", () => {
  console.log(`[client] web client on http://127.0.0.1:${HTTP_PORT} (IRC ${cfg.irc.host}:${cfg.irc.port} ${MAIN_CHANNEL} and every table's channel, as ${NICK})`);
});
