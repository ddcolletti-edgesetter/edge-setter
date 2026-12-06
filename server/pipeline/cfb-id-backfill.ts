/**
 * Edge Setter — move CFB games still stored under legacy (mascot-slice) ids to
 * the codes #152 writes now.
 *
 * Before #152 the odds adapter coded a CFB school with no hand-map entry by
 * the first three letters of its mascot: Liberty Flames -> FLA, Fresno State
 * Bulldogs -> BUL, Florida Gators -> GAT. #152 writes ESPN's abbreviation
 * instead (LIB, FRES, FLA), but deliberately left every stored row alone, and
 * kept a fixture on its legacy id when a row already existed under it. This
 * module plans moving those rows; script/backfill-cfb-ids.ts runs it.
 *
 * WHICH ROWS. A CFB games row is a candidate only when it is provably a
 * legacy odds-adapter row: both stored names present, both stored codes equal
 * to what the legacy rule makes of those names (legacyTeamCode), the id equal
 * to `CFB_<date>_<away>_<home>` with those codes, and the #152 rule
 * (teamCode) giving a different code for at least one side. The id keeps its
 * own date: a rescheduled game's game_time can differ from the date it was
 * minted with. Rows written by other adapters (ESPN historical, ESPN codes
 * already) are never candidates.
 *
 * WHAT IS NEVER MOVED (skipped and listed, never merged):
 *   collision  a code in the new id is also a legacy token of a DIFFERENT
 *              school, so the new id would still not say which school it is.
 *              Either a new code ("new code") or a side the #152 rule leaves on
 *              its shared mascot slice ("kept shared token", FCS schools).
 *              Florida's new FLA is Liberty's and Kent State's legacy FLA; The
 *              Citadel keeps BUL, the legacy token of Buffalo, Fresno State,
 *              Louisiana Tech and USF. Also a collision: two rows would land on
 *              one new id, or the new id is another candidate's old id.
 *   duplicate  the new id already exists as a separate games row (the fixture
 *              was stored twice). Merging two rows is a different decision.
 *   pinned     an append-only `situations` row holds the old id. Its game_id
 *              cannot be updated (situations_no_update aborts), and situation
 *              reads join games on COALESCE(s.game_id, resolved) with the real
 *              game_id winning, so moving the game would cut the situation off
 *              from it (an upcoming game's situations would leave the board).
 *
 * WHAT A MOVE UPDATES (pipeline.db only, see CFB_ID_COLUMNS):
 *   games.id / away_team / home_team / spread_team
 *   odds_snapshots.game_id / spread_team
 *   raw_events.game_id / team / payload.matchup ("<away> @ <home>", exact)
 *   live_signals.game_id / team / matchup (exact) / headline prefix
 *     ("<code>:" or "<away> @ <home>:" at the start, exact, nothing else)
 *   outcomes.game_id
 *   situation_game_resolution.resolved_game_id
 *
 * Everything else that holds a CFB game id or code is counted and left; each
 * entry in CFB_ID_COLUMNS says why.
 *
 * A leaf module: no store import (store imports storage, which opens
 * edge_setter.db read-write on import), so a dry run stays read-only.
 */

import Database from "better-sqlite3";
import { closeSync, existsSync, mkdirSync, openSync, statSync, unlinkSync } from "fs";
import { dirname } from "path";
import { legacyTeamCode, teamCode, ODDS_API_CFB_NAME_ALIASES } from "./odds-team-codes";
import { cfbTeamFor } from "./cfb-game-tokens";
import { CFB_ESPN_TEAM_BY_ID } from "./cfb-espn-teams.generated";

export interface CfbGameRow {
  readonly id: string;
  readonly home_team: string;
  readonly away_team: string;
  readonly home_team_name: string | null;
  readonly away_team_name: string | null;
  readonly spread_team: string | null;
  readonly game_time: string | null;
}

export interface CfbIdMove {
  readonly oldId: string;
  readonly newId: string;
  readonly old: { readonly away: string; readonly home: string };
  readonly next: { readonly away: string; readonly home: string };
  readonly names: { readonly away: string; readonly home: string };
}

export type SkipReason = "collision" | "duplicate" | "pinned";

export interface CfbIdSkip extends CfbIdMove {
  readonly reasons: readonly SkipReason[];
  readonly details: readonly string[];
}

export interface CfbIdPlan {
  readonly cfbGames: number;
  /** Rows missing a stored name: no code can be derived, so never a candidate. */
  readonly unnamed: readonly string[];
  /** Named rows whose codes are not the legacy rule's (other writers, or already moved). */
  readonly notLegacy: number;
  /** Legacy rows whose codes the #152 rule leaves the same (hand-mapped schools, FCS slices). */
  readonly unchanged: number;
  readonly moves: readonly CfbIdMove[];
  readonly skipped: readonly CfbIdSkip[];
  /** Legacy codes retired by at least one planned or skipped row. */
  readonly retiredTokens: readonly string[];
}

const ID_PREFIX = /^CFB_\d{4}_\d{2}_\d{2}$/;

/** One school, whatever spelling a row used: ESPN's team id, else the name. */
function schoolKey(name: string): string {
  const team = cfbTeamFor(ODDS_API_CFB_NAME_ALIASES[name] ?? name);
  return team ? `espn:${team.abbr}` : `name:${name.trim().toLowerCase()}`;
}

/**
 * Every legacy token and the schools it stood for: the generated FBS table's
 * `stored` codes, plus what the legacy rule makes of every name in the table
 * (FCS opponents are not in the generated table).
 */
function legacyTokenOwners(rows: readonly CfbGameRow[], handMap: Readonly<Record<string, string>>): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>();
  const add = (token: string, key: string) => owners.set(token, (owners.get(token) ?? new Set()).add(key));
  for (const team of Object.values(CFB_ESPN_TEAM_BY_ID)) add(team.stored, schoolKey(team.name));
  for (const row of rows) {
    for (const name of [row.home_team_name, row.away_team_name]) {
      if (name) add(legacyTeamCode(name, handMap), schoolKey(name));
    }
  }
  return owners;
}

/**
 * The plan. `existingIds` is every games id in the table (any league), for the
 * duplicate check; `pinnedIds` the game ids an append-only situations row holds.
 */
export function planCfbIdBackfill(
  rows: readonly CfbGameRow[],
  handMap: Readonly<Record<string, string>>,
  existingIds: ReadonlySet<string>,
  pinnedIds: ReadonlySet<string>,
): CfbIdPlan {
  const unnamed: string[] = [];
  let notLegacy = 0;
  let unchanged = 0;
  const candidates: CfbIdMove[] = [];

  for (const row of rows) {
    const awayName = row.away_team_name?.trim();
    const homeName = row.home_team_name?.trim();
    if (!awayName || !homeName) { unnamed.push(row.id); continue; }
    const old = { away: legacyTeamCode(awayName, handMap), home: legacyTeamCode(homeName, handMap) };
    const prefix = row.id.slice(0, -(`_${old.away}_${old.home}`.length));
    const isLegacy = row.away_team === old.away
      && row.home_team === old.home
      && row.id === `${prefix}_${old.away}_${old.home}`
      && ID_PREFIX.test(prefix);
    if (!isLegacy) { notLegacy++; continue; }
    const next = { away: teamCode("CFB", awayName, handMap), home: teamCode("CFB", homeName, handMap) };
    if (next.away === old.away && next.home === old.home) { unchanged++; continue; }
    candidates.push({
      oldId: row.id,
      newId: `${prefix}_${next.away}_${next.home}`,
      old,
      next,
      names: { away: awayName, home: homeName },
    });
  }

  const owners = legacyTokenOwners(rows, handMap);
  const byNewId = new Map<string, number>();
  for (const move of candidates) byNewId.set(move.newId, (byNewId.get(move.newId) ?? 0) + 1);
  const oldIds = new Set(candidates.map((move) => move.oldId));

  const moves: CfbIdMove[] = [];
  const skipped: CfbIdSkip[] = [];
  for (const move of candidates) {
    const reasons = new Set<SkipReason>();
    const details: string[] = [];
    for (const side of ["away", "home"] as const) {
      const code = move.next[side];
      const self = schoolKey(move.names[side]);
      const others = [...(owners.get(code) ?? [])].filter((key) => key !== self);
      if (others.length) {
        reasons.add("collision");
        const kind = code === move.old[side] ? "kept shared token" : "new code";
        details.push(`${kind}: ${side} ${code} (${move.names[side]}) is also the legacy token of ${others.map((key) => key.replace(/^(espn|name):/, "")).join(", ")}`);
      }
    }
    if ((byNewId.get(move.newId) ?? 0) > 1) { reasons.add("collision"); details.push(`${byNewId.get(move.newId)} rows would move to ${move.newId}`); }
    if (oldIds.has(move.newId)) { reasons.add("collision"); details.push(`${move.newId} is another candidate's old id`); }
    else if (existingIds.has(move.newId)) { reasons.add("duplicate"); details.push(`${move.newId} already exists as a separate games row`); }
    if (pinnedIds.has(move.oldId)) { reasons.add("pinned"); details.push(`an append-only situations row holds ${move.oldId}`); }
    if (reasons.size) skipped.push({ ...move, reasons: [...reasons], details });
    else moves.push(move);
  }

  const retired = new Set<string>();
  for (const move of candidates) {
    if (move.old.away !== move.next.away) retired.add(move.old.away);
    if (move.old.home !== move.next.home) retired.add(move.old.home);
  }

  return { cfbGames: rows.length, unnamed, notLegacy, unchanged, moves, skipped, retiredTokens: [...retired].sort() };
}

/* ─── Inventory: every column that holds a CFB game id or team code ─────── */

export interface CfbIdColumn {
  readonly db: "pipeline.db" | "edge_setter.db";
  readonly table: string;
  readonly columns: string;
  readonly action: "update" | "left";
  readonly why: string;
  /** Rows of this table that are CFB, or all rows when the table has no league. */
  readonly scopeSql: string;
  /** Rows holding one of the ids in json array @ids (or, for codes-only, a token in @tokens). */
  readonly onIdsSql: string;
}

const IDS = "(SELECT value FROM json_each(@ids))";
const TOKENS = "(SELECT value FROM json_each(@tokens))";

export const CFB_ID_COLUMNS: readonly CfbIdColumn[] = [
  { db: "pipeline.db", table: "games", columns: "id, away_team, home_team, spread_team", action: "update", why: "the row itself",
    scopeSql: "SELECT COUNT(*) FROM games WHERE league='CFB'", onIdsSql: `SELECT COUNT(*) FROM games WHERE id IN ${IDS}` },
  { db: "pipeline.db", table: "odds_snapshots", columns: "game_id, spread_team", action: "update", why: "opener / closing line lookups are by game_id",
    scopeSql: "SELECT COUNT(*) FROM odds_snapshots WHERE league='CFB'", onIdsSql: `SELECT COUNT(*) FROM odds_snapshots WHERE game_id IN ${IDS}` },
  { db: "pipeline.db", table: "raw_events", columns: "game_id, team, payload.matchup", action: "update", why: "events re-processed or replayed must find the game",
    scopeSql: "SELECT COUNT(*) FROM raw_events WHERE league='CFB'", onIdsSql: `SELECT COUNT(*) FROM raw_events WHERE game_id IN ${IDS}` },
  { db: "pipeline.db", table: "live_signals", columns: "game_id, team, matchup, headline prefix", action: "update", why: "settlement and the boards read game_id; dedupe reads team",
    scopeSql: "SELECT COUNT(*) FROM live_signals WHERE league='CFB'", onIdsSql: `SELECT COUNT(*) FROM live_signals WHERE game_id IN ${IDS}` },
  { db: "pipeline.db", table: "outcomes", columns: "game_id", action: "update", why: "settlement rows for the game",
    scopeSql: "SELECT COUNT(*) FROM outcomes o JOIN live_signals s ON s.id = o.signal_id WHERE s.league='CFB'", onIdsSql: `SELECT COUNT(*) FROM outcomes WHERE game_id IN ${IDS}` },
  { db: "pipeline.db", table: "situation_game_resolution", columns: "resolved_game_id", action: "update", why: "re-runnable backfill artifact, not append-only",
    scopeSql: "SELECT COUNT(*) FROM situation_game_resolution", onIdsSql: `SELECT COUNT(*) FROM situation_game_resolution WHERE resolved_game_id IN ${IDS}` },
  { db: "pipeline.db", table: "situations", columns: "game_id", action: "left", why: "append-only (situations_no_update); games it holds are skipped as pinned",
    scopeSql: "SELECT COUNT(*) FROM situations WHERE league='CFB'", onIdsSql: `SELECT COUNT(*) FROM situations WHERE game_id IN ${IDS}` },
  { db: "pipeline.db", table: "situations", columns: "teams_json", action: "left", why: "append-only, and situation_id / canonical_hash are hashes of teams",
    scopeSql: "SELECT COUNT(*) FROM situations WHERE league='CFB'", onIdsSql: `SELECT COUNT(*) FROM situations s WHERE league='CFB' AND EXISTS (SELECT 1 FROM json_each(s.teams_json) t WHERE t.value IN ${TOKENS})` },
  { db: "pipeline.db", table: "situation_events", columns: "payload_json", action: "left", why: "append-only; replay_hash / lineage_hash cover the payload",
    scopeSql: "SELECT COUNT(*) FROM situation_events e JOIN situations s ON s.situation_id = e.situation_id WHERE s.league='CFB'", onIdsSql: `SELECT COUNT(*) FROM situation_events WHERE json_valid(payload_json) AND json_extract(payload_json,'$.game_id') IN ${IDS}` },
  { db: "pipeline.db", table: "outcome_regrades", columns: "game_id", action: "left", why: "audit history of regrade runs, kept as written",
    scopeSql: "SELECT COUNT(*) FROM outcome_regrades WHERE league='CFB'", onIdsSql: `SELECT COUNT(*) FROM outcome_regrades WHERE game_id IN ${IDS}` },
  ...["replay_audits", "replay_archive_manifests", "replay_evolution_metrics", "replay_forensic_intelligence_records"].map((table): CfbIdColumn => ({
    db: "pipeline.db", table, columns: "game_id", action: "left", why: "forensic records whose stored hashes cover the game id",
    scopeSql: `SELECT COUNT(*) FROM ${table} WHERE game_id LIKE 'CFB\\_%' ESCAPE '\\'`, onIdsSql: `SELECT COUNT(*) FROM ${table} WHERE game_id IN ${IDS}`,
  })),
  { db: "pipeline.db", table: "live_signals (no game)", columns: "team, matchup", action: "left", why: "no game_id: a retired token alone does not say which school",
    scopeSql: "SELECT COUNT(*) FROM live_signals WHERE league='CFB' AND game_id IS NULL", onIdsSql: `SELECT COUNT(*) FROM live_signals WHERE league='CFB' AND game_id IS NULL AND team IN ${TOKENS}` },
  { db: "pipeline.db", table: "raw_events (no game)", columns: "team", action: "left", why: "no game_id: a retired token alone does not say which school",
    scopeSql: "SELECT COUNT(*) FROM raw_events WHERE league='CFB' AND game_id IS NULL", onIdsSql: `SELECT COUNT(*) FROM raw_events WHERE league='CFB' AND game_id IS NULL AND team IN ${TOKENS}` },
  { db: "edge_setter.db", table: "settled_outcomes", columns: "game_id, team", action: "left", why: "another file (no atomic commit across WAL databases); keyed and joined by signal_id",
    scopeSql: "SELECT COUNT(*) FROM settled_outcomes WHERE league='CFB'", onIdsSql: `SELECT COUNT(*) FROM settled_outcomes WHERE game_id IN ${IDS}` },
];

export interface CfbIdColumnCount {
  readonly db: string;
  readonly table: string;
  readonly columns: string;
  readonly action: "update" | "left";
  readonly why: string;
  readonly rows: number | null;
  readonly onMovedIds: number | null;
  readonly onSkippedIds: number | null;
}

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table.replace(/ \(.*\)$/, "")));
}

function count(db: Database.Database, sql: string, ids: readonly string[], tokens: readonly string[]): number {
  const params: Record<string, string> = {};
  if (sql.includes("@ids")) params.ids = JSON.stringify(ids);
  if (sql.includes("@tokens")) params.tokens = JSON.stringify(tokens);
  return (db.prepare(sql).pluck().get(params) as number) ?? 0;
}

/** Per-table counts. `storage` is edge_setter.db when the caller opened it. */
export function countCfbIdColumns(plan: CfbIdPlan, pipeline: Database.Database, storage: Database.Database | null): CfbIdColumnCount[] {
  const moved = plan.moves.map((move) => move.oldId);
  const skipped = plan.skipped.map((skip) => skip.oldId);
  return CFB_ID_COLUMNS.map((column) => {
    const db = column.db === "pipeline.db" ? pipeline : storage;
    if (!db || !tableExists(db, column.table)) {
      return { ...column, rows: null, onMovedIds: null, onSkippedIds: null };
    }
    // The no-game rows are matched by retired token, not by id.
    const tokensOnly = column.table.endsWith("(no game)") || column.columns === "teams_json";
    return {
      db: column.db, table: column.table, columns: column.columns, action: column.action, why: column.why,
      rows: count(db, column.scopeSql, [], []),
      onMovedIds: tokensOnly ? count(db, column.onIdsSql, [], plan.retiredTokens) : count(db, column.onIdsSql, moved, []),
      onSkippedIds: tokensOnly ? null : count(db, column.onIdsSql, skipped, []),
    };
  });
}

/* ─── Read and apply ─────────────────────────────────────────────────────── */

export function readCfbIdInputs(db: Database.Database): { rows: CfbGameRow[]; existingIds: Set<string>; pinnedIds: Set<string> } {
  const rows = db.prepare(`
    SELECT id, home_team, away_team, home_team_name, away_team_name, spread_team, game_time
    FROM games WHERE league = 'CFB' ORDER BY game_time, id
  `).all() as CfbGameRow[];
  const existingIds = new Set(db.prepare("SELECT id FROM games").pluck().all() as string[]);
  const pinnedIds = tableExists(db, "situations")
    ? new Set(db.prepare("SELECT DISTINCT game_id FROM situations WHERE game_id IS NOT NULL").pluck().all() as string[])
    : new Set<string>();
  return { rows, existingIds, pinnedIds };
}

export interface CfbIdApplyCounts { [table: string]: number }

/**
 * The moves as a TEMP table, one row per move keyed by old id, for the tables
 * updated in ONE joined pass (MOVE_JOIN_SQL). Dropped by applyCfbIdMoves.
 */
const MOVES_TABLE_DDL = `
  DROP TABLE IF EXISTS temp.cfb_id_moves;
  CREATE TEMP TABLE cfb_id_moves (
    old_id TEXT PRIMARY KEY, new_id TEXT NOT NULL,
    oa TEXT NOT NULL, oh TEXT NOT NULL, na TEXT NOT NULL, nh TEXT NOT NULL,
    old_matchup TEXT NOT NULL, new_matchup TEXT NOT NULL
  ) WITHOUT ROWID;`;

/**
 * Tables with no index leading with the moved column: raw_events.game_id is
 * indexed only by partial indexes (event_type = 'line_move' / 'lineup_confirm')
 * and situation_game_resolution.resolved_game_id not at all. One UPDATE per
 * move was one full scan per move, inside the write lock (618 moves on prod
 * on 2026-12-03). Each is ONE scan of the table here, each row looking its move
 * up by the TEMP table's primary key. The other moved tables are updated per
 * move by an index on game_id (games PK, idx_odds_snapshots_game_time,
 * idx_live_signals_game_outcome, idx_outcomes_game).
 */
export const MOVE_JOIN_SQL = {
  raw_events: `
    UPDATE raw_events AS r SET
      game_id = m.new_id,
      team = CASE r.team WHEN m.oh THEN m.nh WHEN m.oa THEN m.na ELSE r.team END,
      payload = CASE WHEN json_valid(r.payload) AND json_extract(r.payload, '$.matchup') = m.old_matchup
                     THEN json_set(r.payload, '$.matchup', m.new_matchup) ELSE r.payload END
    FROM temp.cfb_id_moves AS m
    WHERE r.game_id = m.old_id`,
  situation_game_resolution: `
    UPDATE situation_game_resolution AS r SET resolved_game_id = m.new_id
    FROM temp.cfb_id_moves AS m
    WHERE r.resolved_game_id = m.old_id`,
} as const;

/**
 * Applies every move. The caller owns the transaction: run it inside
 * db.transaction(), so any error rolls every table back together (the TEMP
 * table's creation included).
 */
export function applyCfbIdMoves(db: Database.Database, moves: readonly CfbIdMove[]): CfbIdApplyCounts {
  const counts: CfbIdApplyCounts = {
    games: 0, odds_snapshots: 0, raw_events: 0, live_signals: 0, live_signals_headline: 0, outcomes: 0, situation_game_resolution: 0,
  };
  const has = (table: string) => tableExists(db, table);
  db.exec(MOVES_TABLE_DDL);
  try {
    const load = db.prepare(`INSERT INTO temp.cfb_id_moves (old_id, new_id, oa, oh, na, nh, old_matchup, new_matchup)
      VALUES (@oldId, @newId, @oa, @oh, @na, @nh, @oldMatchup, @newMatchup)`);
    for (const move of moves) load.run(moveParams(move));
    applyPerMove(db, moves, counts, has);
    if (has("raw_events")) counts.raw_events = db.prepare(MOVE_JOIN_SQL.raw_events).run().changes;
    if (has("situation_game_resolution")) {
      counts.situation_game_resolution = db.prepare(MOVE_JOIN_SQL.situation_game_resolution).run().changes;
    }
  } finally {
    db.exec("DROP TABLE IF EXISTS temp.cfb_id_moves");
  }
  return counts;
}

function moveParams(move: CfbIdMove) {
  return {
    oldId: move.oldId, newId: move.newId,
    oa: move.old.away, oh: move.old.home, na: move.next.away, nh: move.next.home,
    oldMatchup: `${move.old.away} @ ${move.old.home}`, newMatchup: `${move.next.away} @ ${move.next.home}`,
  };
}

/** The tables with an index on the moved id: one indexed UPDATE per move. */
function applyPerMove(db: Database.Database, moves: readonly CfbIdMove[], counts: CfbIdApplyCounts, has: (table: string) => boolean): void {
  const swap = (column: string) => `CASE ${column} WHEN @oh THEN @nh WHEN @oa THEN @na ELSE ${column} END`;
  const games = db.prepare(`UPDATE games SET id = @newId, away_team = @na, home_team = @nh, spread_team = ${swap("spread_team")} WHERE id = @oldId`);
  const snapshots = has("odds_snapshots") ? db.prepare(`UPDATE odds_snapshots SET game_id = @newId, spread_team = ${swap("spread_team")} WHERE game_id = @oldId`) : null;
  const signals = has("live_signals") ? db.prepare(`
    UPDATE live_signals SET game_id = @newId, team = ${swap("team")},
      matchup = CASE matchup WHEN @oldMatchup THEN @newMatchup ELSE matchup END
    WHERE game_id = @oldId`) : null;
  const headlines = has("live_signals") ? db.prepare("SELECT id, headline FROM live_signals WHERE game_id = ?") : null;
  const setHeadline = has("live_signals") ? db.prepare("UPDATE live_signals SET headline = ? WHERE id = ?") : null;
  const outcomes = has("outcomes") ? db.prepare("UPDATE outcomes SET game_id = @newId WHERE game_id = @oldId") : null;

  for (const move of moves) {
    const p = moveParams(move);
    const moved = games.run(p).changes;
    if (moved !== 1) throw new Error(`games ${move.oldId}: expected 1 row, updated ${moved}`);
    counts.games += moved;
    counts.odds_snapshots += snapshots?.run(p).changes ?? 0;
    counts.live_signals += signals?.run(p).changes ?? 0;
    for (const row of (headlines?.all(move.newId) ?? []) as { id: string; headline: string | null }[]) {
      const next = renamedHeadline(row.headline, move);
      if (next !== null) { setHeadline!.run(next, row.id); counts.live_signals_headline++; }
    }
    counts.outcomes += outcomes?.run(p).changes ?? 0;
  }
}

/**
 * A headline that starts with the old matchup or one old code followed by a
 * colon ("BUL @ AZT: Opening line", "AZT: +3 → +4.5 — market movement"), with
 * the new code(s) in its place; null when it starts with neither.
 */
export function renamedHeadline(headline: string | null, move: CfbIdMove): string | null {
  if (!headline) return null;
  const pairs: Array<[string, string]> = [
    [`${move.old.away} @ ${move.old.home}:`, `${move.next.away} @ ${move.next.home}:`],
    [`${move.old.home}:`, `${move.next.home}:`],
    [`${move.old.away}:`, `${move.next.away}:`],
  ];
  for (const [from, to] of pairs) {
    if (from !== to && headline.startsWith(from)) return to + headline.slice(from.length);
  }
  return null;
}

/** The adapter's hand map, read from its source the way the logo generator does. */
export function handMapFromSource(source: string): Record<string, string> {
  const start = source.indexOf("const NAME_TO_CODE");
  if (start === -1) throw new Error("NAME_TO_CODE not found in the odds adapter source");
  const block = source.slice(start, source.indexOf("};", start));
  return Object.fromEntries([...block.matchAll(/"([^"]+)":\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
}

/* ─── Backup ─────────────────────────────────────────────────────────────── */

export interface BackupTableCount {
  /** Live rows just before VACUUM INTO. */
  readonly before: number;
  /** Rows in the copy. */
  readonly copy: number;
  /** Live rows just after VACUUM INTO. */
  readonly after: number;
}

export interface BackupResult {
  readonly path: string;
  readonly bytes: number;
  readonly dbFileBytes: number;
  /**
   * (page_count - freelist_count) * page_size. Printed, NOT a floor: VACUUM
   * INTO also repacks half-full b-tree pages, so a complete copy of a
   * fragmented database is smaller than this.
   */
  readonly liveBytes: number;
  /** Every table apply updates that exists in the database. */
  readonly tables: Readonly<Record<string, BackupTableCount>>;
}

/** The tables applyCfbIdMoves updates: the backup must hold all of their rows. */
export const BACKUP_CHECKED_TABLES = ["games", "odds_snapshots", "raw_events", "live_signals", "outcomes", "situation_game_resolution"] as const;

export interface BackupHooks {
  /** Tests only: runs after VACUUM INTO, before the after-counts and the copy checks (a throw here is a failed check). */
  readonly afterVacuumInto?: (db: Database.Database, target: string) => void;
}

/**
 * VACUUM INTO `target`, then refuse (throw) unless the copy is complete:
 *   - the target must not exist: it is claimed with an exclusive create (an
 *     empty file, which VACUUM INTO accepts), so a file that appears between
 *     the check and the copy is refused too, never written over;
 *   - the copy must pass quick_check;
 *   - every table apply updates (BACKUP_CHECKED_TABLES, games included): the
 *     copy's row count lies between the live counts taken just before and
 *     just after VACUUM INTO. The service keeps writing (raw_events above
 *     all, games when a feed adds one) while the copy is taken, so the copy's
 *     snapshot can sit anywhere in that range; outside it, rows are missing
 *     or extra. Either order is accepted, for a table shrinking meanwhile (a
 *     retention sweep).
 * Any failure once the target is claimed (VACUUM INTO itself, or a check)
 * deletes the file this call created, so a refused copy is never left where
 * it could be restored from. A file that existed before the call is never
 * touched.
 * The file sizes are returned and printed, never compared: see liveBytes.
 */
export function takeVacuumBackup(db: Database.Database, target: string, mainFile: string, hooks: BackupHooks = {}): BackupResult {
  if (existsSync(target)) throw new Error(`backup ${target} already exists; refusing to overwrite it`);
  mkdirSync(dirname(target), { recursive: true });
  try {
    closeSync(openSync(target, "wx"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`backup ${target} already exists; refusing to overwrite it`);
    throw err;
  }
  try {
    return copyAndCheck(db, target, mainFile, hooks);
  } catch (err) {
    let removed: string;
    try {
      unlinkSync(target);
      removed = `deleted the refused backup ${target}`;
    } catch (unlinkErr) {
      removed = `could NOT delete the refused backup ${target} (${(unlinkErr as Error).message}); delete it by hand, never restore from it`;
    }
    throw new Error(`${(err as Error).message}; ${removed}`);
  }
}

/** takeVacuumBackup's copy and checks, into a target it has already claimed. */
function copyAndCheck(db: Database.Database, target: string, mainFile: string, hooks: BackupHooks): BackupResult {
  const tableNames = BACKUP_CHECKED_TABLES.filter((table) => tableExists(db, table));
  const countAll = (on: Database.Database) =>
    Object.fromEntries(tableNames.map((table) => [table, on.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number]));
  const before = countAll(db);
  db.prepare("VACUUM INTO ?").run(target);
  hooks.afterVacuumInto?.(db, target);
  const after = countAll(db);
  const bytes = statSync(target).size;
  const pageSize = db.pragma("page_size", { simple: true }) as number;
  const pages = db.pragma("page_count", { simple: true }) as number;
  const free = db.pragma("freelist_count", { simple: true }) as number;
  const liveBytes = (pages - free) * pageSize;
  const dbFileBytes = statSync(mainFile).size;
  const copy = new Database(target, { readonly: true, fileMustExist: true });
  const tables: Record<string, BackupTableCount> = {};
  try {
    const check = copy.pragma("quick_check", { simple: true });
    if (check !== "ok") throw new Error(`backup quick_check: ${String(check)}`);
    const copied = countAll(copy);
    for (const table of tableNames) {
      tables[table] = { before: before[table], copy: copied[table], after: after[table] };
    }
    for (const table of tableNames) {
      const low = Math.min(before[table], after[table]);
      const high = Math.max(before[table], after[table]);
      if (copied[table] < low || copied[table] > high) {
        throw new Error(`backup holds ${copied[table]} ${table} rows, outside the database's ${before[table]} before and ${after[table]} after the copy`);
      }
    }
  } finally {
    copy.close();
  }
  return { path: target, bytes, dbFileBytes, liveBytes, tables };
}

/* ─── One run ────────────────────────────────────────────────────────────── */

/**
 * /var/data/backups/pre-cfb-backfill-<UTC stamp>.db, e.g.
 * pre-cfb-backfill-20261205T201530Z.db: a second run never collides with the
 * first one's backup (takeVacuumBackup refuses an existing target).
 */
export function defaultBackupPath(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
  return `/var/data/backups/pre-cfb-backfill-${stamp}.db`;
}

export interface CfbIdRunOptions {
  readonly dbPath: string;
  readonly storageDbPath?: string | null;
  readonly handMap: Readonly<Record<string, string>>;
  readonly apply?: boolean;
  readonly backupPath?: string;
  /** Tests only: runs after the per-table count, before the write lock is taken. */
  readonly beforeWriteLock?: (db: Database.Database) => void;
  /** Tests only: runs inside the transaction after every update, before commit. */
  readonly beforeCommit?: (db: Database.Database) => void;
}

/** What a plan moves and skips, for comparing the counted plan to the applied one. */
function planKey(plan: CfbIdPlan): string {
  return JSON.stringify({
    moves: plan.moves.map((m) => [m.oldId, m.newId]),
    skipped: plan.skipped.map((s) => [s.oldId, s.newId, s.reasons]),
  });
}

export interface CfbIdRunResult {
  readonly mode: "dry-run" | "apply";
  readonly plan: CfbIdPlan;
  readonly columns: readonly CfbIdColumnCount[];
  readonly backup: BackupResult | null;
  readonly applied: CfbIdApplyCounts | null;
  readonly restoreCommand: string | null;
}

export function restoreCommandFor(backupPath: string, dbPath: string): string {
  // The -wal / -shm files must go too: left in place, SQLite would replay the
  // post-backfill WAL over the restored file.
  return `# stop the service first, then:\ncp '${backupPath}' '${dbPath}' && rm -f '${dbPath}-wal' '${dbPath}-shm'`;
}

export function runCfbIdBackfill(options: CfbIdRunOptions): CfbIdRunResult {
  const apply = options.apply === true;
  const db = new Database(options.dbPath, { readonly: !apply, fileMustExist: true });
  const storage = options.storageDbPath && existsSync(options.storageDbPath)
    ? new Database(options.storageDbPath, { readonly: true, fileMustExist: true })
    : null;
  try {
    db.pragma("busy_timeout = 5000");
    storage?.pragma("busy_timeout = 5000");
    const planNow = () => {
      const inputs = readCfbIdInputs(db);
      return planCfbIdBackfill(inputs.rows, options.handMap, inputs.existingIds, inputs.pinnedIds);
    };
    if (!apply) {
      const plan = planNow();
      return { mode: "dry-run", plan, columns: countCfbIdColumns(plan, db, storage), backup: null, applied: null, restoreCommand: null };
    }

    const backupPath = options.backupPath ?? defaultBackupPath();
    // Throws (and nothing is written) when the backup is missing, short or bad.
    const backup = takeVacuumBackup(db, backupPath, options.dbPath);
    // The per-table counts are full scans of the largest tables (raw_events,
    // situation_events) and only inform the report, so they run BEFORE the
    // write lock, against a plan made then. They are as of that moment.
    const counted = planNow();
    const columns = countCfbIdColumns(counted, db, storage);
    options.beforeWriteLock?.(db);
    let plan: CfbIdPlan | null = null;
    let applied: CfbIdApplyCounts | null = null;
    // One write transaction for every table; any throw rolls all of it back.
    db.transaction(() => {
      plan = planNow(); // re-planned under the write lock
      // The report would describe a different plan than the one applied.
      if (planKey(plan) !== planKey(counted)) {
        throw new Error("the plan changed between the per-table count and the write lock (CFB games were written meanwhile); nothing applied, run again with a new --backup");
      }
      applied = applyCfbIdMoves(db, plan.moves);
      options.beforeCommit?.(db);
    }).immediate();
    return { mode: "apply", plan: plan!, columns, backup, applied, restoreCommand: restoreCommandFor(backupPath, options.dbPath) };
  } finally {
    storage?.close();
    db.close();
  }
}

/* ─── Report ─────────────────────────────────────────────────────────────── */

export function formatCfbIdReport(result: CfbIdRunResult): string {
  const { plan } = result;
  const lines: string[] = [];
  const move = (m: CfbIdMove) => `${m.oldId} -> ${m.newId}   (${m.names.away} @ ${m.names.home})`;
  lines.push(`[cfb-id-backfill] mode=${result.mode}`);
  lines.push(`CFB games rows: ${plan.cfbGames}`);
  lines.push(`  no stored team name (never a candidate): ${plan.unnamed.length}`);
  lines.push(`  not legacy-coded (other writer, or already moved): ${plan.notLegacy}`);
  lines.push(`  legacy, code unchanged by #152 rule: ${plan.unchanged}`);
  lines.push(`  legacy, id would change: ${plan.moves.length + plan.skipped.length}`);
  lines.push(`    move: ${plan.moves.length}`);
  for (const reason of ["collision", "duplicate", "pinned"] as const) {
    lines.push(`    skip (${reason}): ${plan.skipped.filter((s) => s.reasons.includes(reason)).length}`);
  }
  const withDetail = (prefix: string) => plan.skipped.filter((s) => s.details.some((d) => d.startsWith(prefix))).length;
  lines.push(`      collisions on a new code: ${withDetail("new code")}; on a kept shared (FCS) token: ${withDetail("kept shared token")}`);
  lines.push("      (a row can be skipped for more than one reason)");
  lines.push(`retired legacy tokens: ${plan.retiredTokens.join(" ") || "(none)"}`);
  lines.push("");
  lines.push("Per table (rows = CFB rows in the table; moved/skipped = rows on those game ids, or holding a retired token for team-only rows):");
  lines.push("  action  db              table.columns                                         rows  on-moved  on-skipped  why");
  for (const c of result.columns) {
    const n = (v: number | null) => (v === null ? "-" : String(v));
    lines.push(`  ${c.action.padEnd(6)}  ${c.db.padEnd(14)}  ${`${c.table}.${c.columns}`.padEnd(52)} ${n(c.rows).padStart(5)}  ${n(c.onMovedIds).padStart(8)}  ${n(c.onSkippedIds).padStart(10)}  ${c.why}`);
  }
  if (result.backup) {
    lines.push("");
    lines.push(`backup: ${result.backup.path} ${result.backup.bytes} bytes (db file ${result.backup.dbFileBytes} bytes, live data ${result.backup.liveBytes} bytes)`);
    lines.push(`backup rows (live before / copy / live after): ${Object.entries(result.backup.tables).map(([t, c]) => `${t} ${c.before}/${c.copy}/${c.after}`).join("  ")}`);
  }
  if (result.applied) {
    lines.push("");
    lines.push(`applied: ${Object.entries(result.applied).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  }
  lines.push("");
  lines.push(`MOVES (${plan.moves.length}):`);
  for (const m of plan.moves) lines.push(`  ${move(m)}`);
  for (const reason of ["collision", "duplicate", "pinned"] as const) {
    const rows = plan.skipped.filter((s) => s.reasons.includes(reason));
    lines.push("");
    lines.push(`SKIPPED ${reason.toUpperCase()} (${rows.length}):`);
    for (const s of rows) lines.push(`  ${move(s)}\n      ${s.details.join("; ")}`);
  }
  if (plan.unnamed.length) {
    lines.push("");
    lines.push(`NO STORED NAME (${plan.unnamed.length}): ${plan.unnamed.join(" ")}`);
  }
  if (result.restoreCommand) {
    lines.push("");
    lines.push("RESTORE:");
    lines.push(result.restoreCommand);
  }
  return lines.join("\n");
}
