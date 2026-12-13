import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "./config.ts";

/**
 * Which temperament each seat has, per table and squad: store[table][squad][lowercased nick] = catalog name.
 * Kept on this machine (.roundtable/temperaments.json), so a table keeps its seats' temperaments across restarts
 * and gets them back when it seats the same squad again.
 */
export const SEAT_TEMPERAMENTS_PATH = join(ROOT, ".roundtable", "temperaments.json");

type Store = Record<string, Record<string, Record<string, string>>>;

function read(path: string): Store {
  if (!existsSync(path)) return {};
  try {
    const v = JSON.parse(readFileSync(path, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** The temperaments saved for a squad at a table, by lowercased nick. */
export function loadSeatTemperaments(table: string, squad: string, path = SEAT_TEMPERAMENTS_PATH): Map<string, string> {
  const seats = read(path)[table]?.[squad] ?? {};
  return new Map(Object.entries(seats).filter(([, v]) => typeof v === "string" && v).map(([k, v]) => [k.toLowerCase(), v]));
}

/** Saves a squad's seat temperaments at a table; an empty map removes the entry. */
export function saveSeatTemperaments(table: string, squad: string, seats: Map<string, string>, path = SEAT_TEMPERAMENTS_PATH): void {
  const store = read(path);
  const tbl = { ...store[table] };
  if (seats.size) tbl[squad] = Object.fromEntries([...seats].sort(([a], [b]) => a.localeCompare(b)));
  else delete tbl[squad];
  if (Object.keys(tbl).length) store[table] = tbl;
  else delete store[table];
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`);
  renameSync(tmp, path);
}
