/**
 * Reads the replay demo's inputs from pipeline.db. Shared by the export and
 * audit scripts so both see exactly the same rows.
 *
 * Opens the file { readonly, fileMustExist } with PRAGMA query_only, and
 * imports no app store (importing store.ts opens the DB read-write).
 */
import Database from "better-sqlite3";
import type { DemoEspnRow, DemoGameRow, DemoNewsRow } from "./build-snapshot";

/** String compare margin: stored ISO strings differ in precision ("…00.000Z" vs "…00Z"). The builder re-filters exactly. */
const widen = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();

export interface DemoInputs {
  games: DemoGameRow[];
  espnRows: DemoEspnRow[];
  newsRows: DemoNewsRow[];
  /** NFL roster_players full names (today's rosters; used only to see that a text names another player). */
  knownPlayerNames: string[];
}

export function readDemoInputs(dbPath: string, start: string, end: string, clock: string): DemoInputs {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    db.pragma("query_only = ON");
    const cols = (table: string) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => c.name));
    const gameCols = cols("games");
    const rawCols = cols("raw_events");
    const nameCol = (c: string) => (gameCols.has(c) ? c : `NULL AS ${c}`);

    const games = db.prepare(
      `SELECT id, home_team, away_team, ${nameCol("home_team_name")}, ${nameCol("away_team_name")}, game_time, created_at
         FROM games WHERE league = 'NFL' AND game_time >= ? AND game_time < ?`,
    ).all(widen(start, -1), widen(end, 1)) as DemoGameRow[];

    const espnRows = db.prepare(
      `SELECT id, player, team, received_at,
              CASE WHEN json_valid(payload) THEN json_extract(payload, '$.designation') END AS designation,
              CASE WHEN json_valid(payload) THEN json_extract(payload, '$.body_part') END AS body_part
         FROM raw_events
        WHERE league = 'NFL' AND source_id = 'espn' AND event_type = 'injury_update'
          AND player IS NOT NULL AND received_at <= ?`,
    ).all(widen(clock, 1)) as DemoEspnRow[];

    const candidate = rawCols.has("player_candidate") ? "player_candidate" : "NULL AS player_candidate";
    const newsRaw = db.prepare(
      `SELECT id, source_id, team, player, ${candidate}, received_at, payload
         FROM raw_events
        WHERE league = 'NFL' AND (source_id LIKE 'x\\_%' ESCAPE '\\' OR source_id LIKE 'rss\\_%' ESCAPE '\\')
          AND received_at >= ? AND received_at <= ?`,
    ).all(widen(start, -1), widen(clock, 1)) as Array<Omit<DemoNewsRow, "payload"> & { payload: string }>;

    const newsRows: DemoNewsRow[] = newsRaw.map((r) => {
      let payload: Record<string, unknown> = {};
      try { payload = JSON.parse(r.payload) ?? {}; } catch { payload = {}; }
      return { ...r, payload };
    });
    const hasRoster = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'roster_players'`).get();
    const knownPlayerNames = hasRoster
      ? (db.prepare(`SELECT DISTINCT full_name FROM roster_players WHERE league = 'NFL' AND full_name IS NOT NULL`).all() as Array<{ full_name: string }>).map((r) => r.full_name)
      : [];
    return { games, espnRows, newsRows, knownPlayerNames };
  } finally {
    db.close();
  }
}
