import { createServer, type Server, type ServerResponse } from "node:http";
import type { BoardPhase, BoardState, Roundtable } from "./roundtable.ts";
import type { TableEntry, Tables } from "./tables.ts";

/** One open table, for table lists and switchers. */
export interface TableInfo {
  name: string;
  channel: string;
  main: boolean;
  squad: { name: string; label: string };
  phase: BoardPhase;
  task?: { title: string };
}

export type StreamEvent =
  | { type: "tables"; max: number; tables: TableInfo[] }
  | { type: "state"; table: string; state: BoardState }
  | { type: "closed"; table: string };

export function tableInfo(e: TableEntry<Roundtable>, s: BoardState = e.table.state()): TableInfo {
  return { name: e.name, channel: e.channel, main: e.main, squad: { name: s.squad.name, label: s.squad.label }, phase: s.phase, task: s.task && { title: s.task.title } };
}

/**
 * Streams structured board state (Server-Sent Events) so UIs don't have to parse IRC text.
 * GET /stream carries every table (tables, state and closed events); GET /state is the main table only.
 */
export function serveState(tables: Tables<Roundtable>, port: number): Server {
  const legacy = new Set<ServerResponse>();
  const stream = new Set<ServerResponse>();
  const latest = new Map<string, BoardState>();
  /** The squad/phase/task last announced in a tables event, per table. */
  const listed = new Map<string, string>();
  const pending = new Map<string, NodeJS.Timeout>();
  let tablesPending: NodeJS.Timeout | undefined;

  const send = (set: Set<ServerResponse>, data: unknown) => {
    for (const c of set) c.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  const tablesEvent = (): StreamEvent => ({ type: "tables", max: tables.max, tables: tables.list().map((e) => tableInfo(e, latest.get(e.name))) });
  const fingerprint = (i: TableInfo) => JSON.stringify([i.squad.name, i.phase, i.task?.title]);
  const announceTables = () => {
    tablesPending ??= setTimeout(() => {
      tablesPending = undefined;
      const ev = tablesEvent();
      if (ev.type === "tables") for (const t of ev.tables) listed.set(t.name, fingerprint(t));
      send(stream, ev);
    }, 80);
  };

  const watch = (e: TableEntry<Roundtable>) => {
    latest.set(e.name, e.table.state());
    listed.set(e.name, fingerprint(tableInfo(e)));
    e.table.onState((s) => {
      if (tables.get(e.name)?.table !== e.table) return; // closed
      latest.set(e.name, s);
      if (listed.get(e.name) !== fingerprint(tableInfo(e, s))) announceTables();
      // Coalesce bursts of ledger changes into one update per table.
      if (pending.has(e.name)) return;
      pending.set(
        e.name,
        setTimeout(() => {
          pending.delete(e.name);
          const state = latest.get(e.name);
          if (!state || tables.get(e.name)?.table !== e.table) return;
          send(stream, { type: "state", table: e.name, state } satisfies StreamEvent);
          if (e.main) send(legacy, state);
        }, 80),
      );
    });
  };
  for (const e of tables.list()) watch(e);
  tables.onOpen((e) => {
    watch(e);
    announceTables();
    // An idle new table may not change for a while: send its first board now, after the table list.
    setTimeout(() => {
      const state = latest.get(e.name);
      if (state && tables.get(e.name)?.table === e.table) send(stream, { type: "state", table: e.name, state } satisfies StreamEvent);
    }, 120);
  });
  tables.onClose((e) => {
    clearTimeout(pending.get(e.name));
    pending.delete(e.name);
    latest.delete(e.name);
    listed.delete(e.name);
    send(stream, { type: "closed", table: e.name } satisfies StreamEvent);
    announceTables();
  });

  return createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    if (path !== "/state" && path !== "/stream") return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const set = path === "/stream" ? stream : legacy;
    if (path === "/stream") {
      res.write(`data: ${JSON.stringify(tablesEvent())}\n\n`);
      for (const e of tables.list()) res.write(`data: ${JSON.stringify({ type: "state", table: e.name, state: latest.get(e.name) ?? e.table.state() } satisfies StreamEvent)}\n\n`);
    } else {
      const main = tables.list().find((e) => e.main);
      if (main) res.write(`data: ${JSON.stringify(latest.get(main.name) ?? main.table.state())}\n\n`);
    }
    set.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => {
      clearInterval(ping);
      set.delete(res);
    });
  })
    .on("error", (err) => console.error(`[roundtable] state stream unavailable on port ${port}: ${err.message}`))
    .listen(port, "127.0.0.1", () => console.log(`[roundtable] board state stream on http://127.0.0.1:${port}/stream (main table only: /state)`));
}
