// Web IRC client for watching #roundtable and starting tasks from a browser.
// The server holds one real IRC connection (irc-framework) and relays it to browsers over SSE.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import IRC from "irc-framework";
import { ROOT, loadConfig } from "../config.ts";
import { createAgent, listAgents, saveSquad, type AgentSpec, type SquadMemberSpec } from "../squads.ts";
import { contributeSquad, contributionState, contributionTargets, deleteLocalSquad, localSquads, planContribution } from "../local-squads.ts";
import { addMarketplace, inspectPlugin, installSquad, isPinned, isSquadPlugin, listMarketplaces, refreshAllMarketplaces, refreshMarketplace, removalBlocker, removeMarketplace, uninstallSquad, type PluginInspection } from "../marketplace.ts";

const cfg = loadConfig();
const HTTP_PORT = Number(process.env.CLIENT_PORT ?? 8080);
const NICK = process.env.CLIENT_NICK ?? "presenter";
const channel = cfg.irc.channel;

type Event =
  | { type: "msg"; ts: number; nick: string; text: string; kind: "privmsg" | "action" | "notice" }
  | { type: "info"; ts: number; text: string }
  | { type: "topic"; topic: string }
  | { type: "users"; users: string[] }
  | { type: "status"; connected: boolean; nick: string; channel: string; server: string }
  | { type: "state"; state: unknown };

const STATE_URL = process.env.ROUNDTABLE_STATE_URL ?? "http://127.0.0.1:8091/state";
let board: unknown = null;

const history: Event[] = [];
const clients = new Set<ServerResponse>();
const users = new Set<string>();
let topic = "";
let connected = false;

function send(res: ServerResponse, e: Event): void {
  res.write(`data: ${JSON.stringify(e)}\n\n`);
}
function broadcast(e: Event, keep = true): void {
  if (keep) {
    history.push(e);
    if (history.length > 1000) history.shift();
  }
  for (const c of clients) send(c, e);
}
const status = (): Event => ({ type: "status", connected, nick: irc.user?.nick ?? NICK, channel, server: `${cfg.irc.host}:${cfg.irc.port}` });
const pushUsers = () => broadcast({ type: "users", users: [...users].sort((a, b) => a.localeCompare(b)) }, false);
const isChannel = (c: string) => c.toLowerCase() === channel.toLowerCase();

const irc = new IRC.Client();
irc.on("registered", () => {
  connected = true;
  irc.join(channel);
  broadcast(status(), false);
});
irc.on("socket close", () => {
  connected = false;
  broadcast(status(), false);
});
irc.on("nick in use", () => irc.changeNick(`${NICK}_`));
irc.on("message", (e: { nick: string; target: string; message: string; type: "privmsg" | "action" | "notice" }) => {
  if (isChannel(e.target)) broadcast({ type: "msg", ts: Date.now(), nick: e.nick, text: e.message, kind: e.type });
});
irc.on("topic", (e: { channel: string; topic: string }) => {
  if (!isChannel(e.channel)) return;
  topic = e.topic;
  broadcast({ type: "topic", topic }, false);
});
irc.on("userlist", (e: { channel: string; users: { nick: string }[] }) => {
  if (!isChannel(e.channel)) return;
  users.clear();
  for (const u of e.users) users.add(u.nick);
  pushUsers();
});
irc.on("join", (e: { nick: string; channel: string }) => {
  if (!isChannel(e.channel)) return;
  users.add(e.nick);
  pushUsers();
  if (e.nick !== irc.user.nick) broadcast({ type: "info", ts: Date.now(), text: `${e.nick} joined` });
});
for (const ev of ["part", "kick", "quit"]) {
  irc.on(ev, (e: { nick: string; kicked?: string; channel?: string }) => {
    if (e.channel && !isChannel(e.channel)) return;
    const who = e.kicked ?? e.nick;
    if (!users.delete(who)) return;
    pushUsers();
    broadcast({ type: "info", ts: Date.now(), text: `${who} left` });
  });
}
irc.on("nick", (e: { nick: string; new_nick: string }) => {
  if (users.delete(e.nick)) users.add(e.new_nick);
  pushUsers();
});
irc.connect({
  host: cfg.irc.host,
  port: cfg.irc.port,
  tls: cfg.irc.tls,
  password: cfg.irc.password,
  nick: NICK,
  username: "webclient",
  gecos: "roundtable web client",
  auto_reconnect: true,
});

const page = () => readFileSync(join(ROOT, "src", "client", "index.html"), "utf8");

/** Follows the orchestrator's board-state stream and relays it; reconnects if the orchestrator restarts. */
async function followBoard(): Promise<never> {
  for (;;) {
    try {
      const res = await fetch(STATE_URL);
      if (!res.ok || !res.body) throw new Error(String(res.status));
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
          if (!data) continue;
          board = JSON.parse(data);
          broadcast({ type: "state", state: board }, false);
        }
      }
    } catch {
      // orchestrator not running yet
    }
    if (board !== null) {
      board = null;
      broadcast({ type: "state", state: null }, false);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}
void followBoard();

/* ---------- Squads and agents (see src/squads.ts) ---------- */
const inspections = new Map<string, PluginInspection>();
/** The seated squad, from the orchestrator's board stream (unknown while the orchestrator is offline). */
const activeSquad = (): string | undefined => (board as { squad?: { name?: string } } | null)?.squad?.name;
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

async function api(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): Promise<void> {
  const json = (code: number, v: unknown): void => void res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(v));
  // These endpoints write files: accept only same-machine JSON requests (blocks cross-site forms and DNS rebinding).
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  if (!["127.0.0.1", "localhost"].includes(host)) return json(403, { error: "forbidden host" });
  if (req.method === "POST" && !String(req.headers["content-type"] ?? "").startsWith("application/json")) return json(415, { error: "send JSON" });
  try {
    if (req.method === "GET" && path === "/api/squads") {
      const cfg = loadConfig();
      return json(200, { squads: cfg.squads, defaultSquad: cfg.squad, agents: listAgents() });
    }
    if (req.method === "GET" && path === "/api/marketplace") {
      const ms = await listMarketplaces();
      const squads = loadConfig().squads;
      const active = activeSquad();
      return json(200, {
        active,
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
          blocker: removalBlocker(m, active),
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
        const blocker = removalBlocker((await listMarketplaces()).find((x) => x.name === name), activeSquad());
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
        if (activeSquad() === id) return json(409, { error: "this squad is seated; switch squads first" });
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
          seated: activeSquad() === name,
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
        if (activeSquad() === name) return json(409, { error: "this squad is at the table; seat another squad first" });
        deleteLocalSquad(name);
        return json(200, { deleted: name });
      }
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
    if (topic) send(res, { type: "topic", topic });
    send(res, { type: "users", users: [...users].sort() });
    send(res, { type: "state", state: board });
    for (const e of history) send(res, e);
    clients.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => {
      clearInterval(ping);
      clients.delete(res);
    });
    return;
  }
  if (req.method === "POST" && url.pathname === "/send") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let text = "";
      try {
        text = String(JSON.parse(body).text ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 400);
      } catch {}
      if (!text || !connected) {
        res.writeHead(400).end(connected ? "empty message" : "not connected to IRC");
        return;
      }
      const action = text.match(/^\/me\s+(.+)/i);
      if (action) irc.action(channel, action[1]);
      else irc.say(channel, text);
      // IRC servers don't echo your own messages back, so add it locally.
      broadcast({ type: "msg", ts: Date.now(), nick: irc.user.nick, text: action ? action[1] : text, kind: action ? "action" : "privmsg" });
      res.writeHead(204).end();
    });
    return;
  }
  res.writeHead(404).end();
}).listen(HTTP_PORT, "127.0.0.1", () => {
  console.log(`[client] web client on http://127.0.0.1:${HTTP_PORT} (IRC ${cfg.irc.host}:${cfg.irc.port} ${channel} as ${NICK})`);
});
