// Web IRC client for watching #roundtable and starting tasks from a browser.
// The server holds one real IRC connection (irc-framework) and relays it to browsers over SSE.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import IRC from "irc-framework";
import { ROOT, loadConfig } from "../config.ts";
import { createAgent, listAgents, saveSquad, type AgentSpec, type SquadMemberSpec } from "../squads.ts";
import { isSquadPlugin, listMarketplaces } from "../marketplace.ts";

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
  gecos: "Roundtable web client",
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

async function api(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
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
      const installed = loadConfig().squads;
      return json(200, {
        marketplaces: ms.map((m) => ({
          name: m.name,
          from: m.from.kind === "github" ? m.from.repo : "local",
          description: m.catalog.metadata?.description,
          squads: m.catalog.plugins.filter(isSquadPlugin).map((p) => ({ id: `${p.name}@${m.name}`, name: p.name, description: p.description, version: p.version, installed: !!installed[`${p.name}@${m.name}`] })),
        })),
      });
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
  if (url.pathname.startsWith("/api/")) return void api(req, res, url.pathname);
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
