import { createServer, type ServerResponse } from "node:http";
import type { BoardState, Roundtable } from "./roundtable.ts";

/** Streams the structured board state (Server-Sent Events) so UIs don't have to parse IRC text. */
export function serveState(table: Roundtable, port: number): void {
  const clients = new Set<ServerResponse>();
  let latest: BoardState = table.state();
  let pending: NodeJS.Timeout | undefined;
  table.onState((s) => {
    latest = s;
    // Coalesce bursts of ledger changes into one update.
    pending ??= setTimeout(() => {
      pending = undefined;
      for (const c of clients) c.write(`data: ${JSON.stringify(latest)}\n\n`);
    }, 80);
  });
  createServer((req, res) => {
    if (req.url !== "/state") return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(`data: ${JSON.stringify(latest)}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => {
      clearInterval(ping);
      clients.delete(res);
    });
  })
    .on("error", (err) => console.error(`[roundtable] state stream unavailable on port ${port}: ${err.message}`))
    .listen(port, "127.0.0.1", () => console.log(`[roundtable] board state stream on http://127.0.0.1:${port}/state`));
}
