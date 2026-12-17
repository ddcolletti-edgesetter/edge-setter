/**
 * Reads stored odds rows for the Matchup line. pipeline.db is opened
 * { readonly, fileMustExist } with PRAGMA query_only; no app store is imported
 * (importing store.ts opens the DB read-write).
 *
 * Returns every stored row for each game; pickPregameLine (build-matchup.ts)
 * keeps only rows strictly before kickoff, so in-play rows can never be used.
 */
import Database from "better-sqlite3";
import type { OddsRowIn } from "./build-matchup";

export interface StoredOdds {
  /** false = the DB has no odds_snapshots table. */
  tableExists: boolean;
  byGame: Map<string, OddsRowIn[]>;
}

export function readStoredOdds(dbPath: string, gameIds: string[]): StoredOdds {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    db.pragma("query_only = ON");
    const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'odds_snapshots'`).get();
    const byGame = new Map<string, OddsRowIn[]>();
    if (!exists) return { tableExists: false, byGame };
    const cols = new Set((db.prepare(`PRAGMA table_info(odds_snapshots)`).all() as Array<{ name: string }>).map((c) => c.name));
    const source = cols.has("market_source") ? "market_source" : "NULL AS market_source";
    const ml = (c: string) => (cols.has(c) ? c : `NULL AS ${c}`);
    const stmt = db.prepare(
      `SELECT sportsbook, ${source}, spread_line, spread_team, total_line, ${ml("moneyline_home")}, ${ml("moneyline_away")}, snapshot_at
         FROM odds_snapshots WHERE game_id = ? ORDER BY snapshot_at ASC`,
    );
    for (const id of gameIds) byGame.set(id, stmt.all(id) as OddsRowIn[]);
    return { tableExists: true, byGame };
  } finally {
    db.close();
  }
}
