import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { BoardState, Roundtable } from "../src/roundtable.ts";
import { serveState } from "../src/state-server.ts";
import { Tables } from "../src/tables.ts";

/** A table that never changes after it opens, like an idle new table. */
const idleTable = (name: string) =>
  ({
    running: false,
    close: async () => undefined,
    onState: () => undefined,
    state: () => ({ table: { name, channel: `#rt-${name}` }, phase: "idle", squad: { name: "lean-trio@x", label: "Lean trio" } }) as unknown as BoardState,
  }) as unknown as Roundtable;

test("a client already on /stream gets a new table's board even if it never changes", async () => {
  const tables = new Tables<Roundtable>({ mainChannel: "#roundtable", max: 3, create: async (name) => idleTable(name) });
  await tables.open("roundtable");
  const server = serveState(tables, 0);
  await new Promise((r) => server.once("listening", r));
  const ac = new AbortController();
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/stream`, { signal: ac.signal });
    const reader = res.body!.getReader();
    let text = "";
    const seen = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return false;
        text += new TextDecoder().decode(value);
        if (/"type":"state","table":"late"/.test(text)) return true;
      }
    })();
    await new Promise((r) => setTimeout(r, 50));
    await tables.open("late");
    const ok = await Promise.race([seen, new Promise<boolean>((r) => setTimeout(() => r(false), 2000))]);
    assert.ok(ok, "no state event for the new table");
  } finally {
    ac.abort();
    server.closeAllConnections();
    server.close();
  }
});
