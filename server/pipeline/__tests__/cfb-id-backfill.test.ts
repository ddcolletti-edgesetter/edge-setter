import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import {
  defaultBackupPath,
  handMapFromSource,
  MOVE_JOIN_SQL,
  planCfbIdBackfill,
  readCfbIdInputs,
  renamedHeadline,
  runCfbIdBackfill,
  takeVacuumBackup,
} from "../cfb-id-backfill";

/**
 * script/backfill-cfb-ids.ts on a copy of a prod-shaped fixture DB: prod's
 * column layout for every table it touches (and situations' append-only
 * triggers), and prod rows from /api/v2/games?league=CFB (2026-12-03) with the
 * odds adapter's own shapes for their snapshots, raw events, signals and
 * outcomes. Each test runs on a fresh copy.
 */

const HAND = handMapFromSource(readFileSync(resolve(__dirname, "../adapters/the-odds-api.ts"), "utf8"));

const DDL = `
CREATE TABLE games (id TEXT PRIMARY KEY, league TEXT NOT NULL, home_team TEXT NOT NULL, away_team TEXT NOT NULL,
  home_team_name TEXT, away_team_name TEXT, game_time TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'scheduled',
  spread_line REAL, spread_team TEXT, total_line REAL, moneyline_home REAL, moneyline_away REAL, open_spread REAL,
  open_total REAL, home_score REAL, away_score REAL, source_game_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE odds_snapshots (id TEXT PRIMARY KEY, game_id TEXT NOT NULL, league TEXT NOT NULL, sportsbook TEXT NOT NULL,
  market_source TEXT NOT NULL DEFAULT 'the_odds_api', spread_line REAL, spread_team TEXT, total_line REAL, moneyline_home REAL,
  moneyline_away REAL, source_game_id TEXT, snapshot_at TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE raw_events (id TEXT PRIMARY KEY, source_id TEXT NOT NULL, source_type TEXT NOT NULL, league TEXT NOT NULL,
  game_id TEXT, team TEXT, player TEXT, event_type TEXT NOT NULL, payload TEXT NOT NULL, processed INTEGER NOT NULL DEFAULT 0,
  processed_at TEXT, created_at TEXT NOT NULL, received_at TEXT NOT NULL);
CREATE TABLE live_signals (id TEXT PRIMARY KEY, league TEXT NOT NULL, game_id TEXT, signal_type TEXT NOT NULL,
  headline TEXT NOT NULL, team TEXT, matchup TEXT, signal_time TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  market TEXT);
CREATE TABLE outcomes (id TEXT PRIMARY KEY, signal_id TEXT NOT NULL, game_id TEXT NOT NULL, market TEXT NOT NULL DEFAULT 'spread',
  hit INTEGER, created_at TEXT NOT NULL);
CREATE TABLE situations (situation_id TEXT PRIMARY KEY, canonical_hash TEXT NOT NULL, sport TEXT NOT NULL, league TEXT NOT NULL,
  game_id TEXT, teams_json TEXT NOT NULL DEFAULT '[]', players_json TEXT NOT NULL DEFAULT '[]', situation_type TEXT NOT NULL,
  semantic_fingerprint TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TRIGGER situations_no_update BEFORE UPDATE ON situations BEGIN SELECT RAISE(ABORT, 'situations is append-only'); END;
CREATE TRIGGER situations_no_delete BEFORE DELETE ON situations BEGIN SELECT RAISE(ABORT, 'situations is append-only'); END;
CREATE TABLE situation_game_resolution (situation_id TEXT NOT NULL PRIMARY KEY, resolved_game_id TEXT NOT NULL,
  resolved_at TEXT NOT NULL DEFAULT (datetime('now')));
`;

type G = [id: string, away: string, home: string, awayName: string | null, homeName: string | null, time: string];
const GAMES: G[] = [
  // Moves: Liberty FLA -> LIB, James Madison DUK -> JMU.
  ["CFB_2026_09_05_FLA_DUK", "FLA", "DUK", "Liberty Flames", "James Madison Dukes", "2026-09-05T23:00:00Z"],
  // Collision, new code: Florida GAT -> FLA, still Liberty's / Kent State's legacy FLA.
  ["CFB_2026_09_05_OWL_GAT", "OWL", "GAT", "Florida Atlantic Owls", "Florida Gators", "2026-09-05T16:00:00Z"],
  // Collision, kept shared token: The Citadel keeps BUL (Buffalo, Fresno State, Louisiana Tech, USF).
  ["CFB_2026_09_05_BUL_49E", "BUL", "49E", "The Citadel Bulldogs", "Charlotte 49ers", "2026-09-05T22:00:00Z"],
  // Duplicate: the same fixture is already stored under the new id by the #152 adapter.
  ["CFB_2026_10_18_BUL_AZT", "BUL", "AZT", "Fresno State Bulldogs", "San Diego State Aztecs", "2026-10-18T02:30:00Z"],
  ["CFB_2026_10_18_FRES_SDSU", "FRES", "SDSU", "Fresno State Bulldogs", "San Diego State Aztecs", "2026-10-18T02:30:00Z"],
  // Pinned: an append-only situation holds this game id.
  ["CFB_2026_11_14_RAI_FLA", "RAI", "FLA", "Middle Tennessee Blue Raiders", "Liberty Flames", "2026-11-14T19:00:00Z"],
  // Unchanged: hand-mapped on both sides.
  ["CFB_2026_08_29_UNC_TCU", "UNC", "TCU", "North Carolina Tar Heels", "TCU Horned Frogs", "2026-08-29T16:00:00Z"],
  // No stored names: never a candidate.
  ["CFB_2026_09_12_HOR_GAT", "HOR", "GAT", null, null, "2026-09-12T16:00:00Z"],
  // Another league is never read.
  ["NFL_2026_11_29_KC_DEN", "KC", "DEN", "Kansas City Chiefs", "Denver Broncos", "2026-11-29T21:25:00Z"],
];

let dir: string;
let fixture: string;
let n = 0;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "cfb-id-backfill-"));
  fixture = join(dir, "fixture.db");
  const db = new Database(fixture);
  db.pragma("journal_mode = WAL");
  db.exec(DDL);
  const t = "2026-09-01T00:00:00Z";
  for (const [id, away, home, awayName, homeName, time] of GAMES) {
    db.prepare(`INSERT INTO games (id, league, home_team, away_team, home_team_name, away_team_name, game_time, spread_team, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, id.slice(0, id.indexOf("_")), home, away, homeName, awayName, time, home, t, t);
    db.prepare(`INSERT INTO odds_snapshots (id, game_id, league, sportsbook, spread_line, spread_team, snapshot_at, created_at)
      VALUES (?, ?, 'CFB', 'fanduel', -3.5, ?, ?, ?)`).run(`snap-${id}`, id, home, t, t);
    db.prepare(`INSERT INTO raw_events (id, source_id, source_type, league, game_id, team, event_type, payload, created_at, received_at)
      VALUES (?, 'the-odds-api', 'odds', 'CFB', ?, ?, 'line_move', ?, ?, ?)`)
      .run(`raw-${id}`, id, home, JSON.stringify({ matchup: `${away} @ ${home}`, open_line: -3.5, current_line: -6 }), t, t);
    db.prepare(`INSERT INTO live_signals (id, league, game_id, signal_type, headline, team, matchup, signal_time, created_at, updated_at, market)
      VALUES (?, 'CFB', ?, 'line_move', ?, ?, ?, ?, ?, ?, 'spread')`)
      .run(`sig-${id}`, id, `${home}: -3.5 → -6 — market movement`, home, `${away} @ ${home}`, t, t, t);
    db.prepare(`INSERT INTO live_signals (id, league, game_id, signal_type, headline, team, matchup, signal_time, created_at, updated_at)
      VALUES (?, 'CFB', ?, 'odds_open', ?, ?, ?, ?, ?, ?)`)
      .run(`open-${id}`, id, `${away} @ ${home}: Opening line -3.5 | O/U 51.5`, home, `${away} @ ${home}`, t, t, t);
    db.prepare("INSERT INTO outcomes (id, signal_id, game_id, created_at) VALUES (?, ?, ?, ?)").run(`out-${id}`, `sig-${id}`, id, t);
    db.prepare("INSERT INTO situation_game_resolution (situation_id, resolved_game_id) VALUES (?, ?)").run(`sit-res-${id}`, id);
  }
  db.prepare(`INSERT INTO situations (situation_id, canonical_hash, sport, league, game_id, teams_json, situation_type, semantic_fingerprint, created_at)
    VALUES ('sit_pinned', 'h', 'football', 'CFB', 'CFB_2026_11_14_RAI_FLA', '["RAI","FLA"]', 'market', 'f', ?)`).run(t);
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.close();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function freshCopy(): { db: string; backup: string } {
  n++;
  const db = join(dir, `run-${n}.db`);
  copyFileSync(fixture, db);
  return { db, backup: join(dir, "backups", `pre-cfb-backfill-${n}.db`) };
}

function snapshot(path: string) {
  const db = new Database(path, { readonly: true });
  try {
    const all = (sql: string) => db.prepare(sql).all();
    return {
      games: all("SELECT * FROM games ORDER BY id"),
      odds: all("SELECT * FROM odds_snapshots ORDER BY id"),
      raw: all("SELECT * FROM raw_events ORDER BY id"),
      signals: all("SELECT * FROM live_signals ORDER BY id"),
      outcomes: all("SELECT * FROM outcomes ORDER BY id"),
      situations: all("SELECT * FROM situations ORDER BY situation_id"),
      resolution: all("SELECT situation_id, resolved_game_id FROM situation_game_resolution ORDER BY situation_id"),
    };
  } finally {
    db.close();
  }
}

const one = (path: string, sql: string, ...params: unknown[]) => {
  const db = new Database(path, { readonly: true });
  try { return db.prepare(sql).get(...params) as Record<string, unknown> | undefined; } finally { db.close(); }
};

describe("plan", () => {
  it("dry run classifies every fixture row and writes nothing", () => {
    const { db } = freshCopy();
    const before = readFileSync(db);
    const result = runCfbIdBackfill({ dbPath: db, handMap: HAND });
    expect(readFileSync(db).equals(before)).toBe(true);
    const { plan } = result;
    expect(plan.cfbGames).toBe(8);
    expect(plan.unnamed).toEqual(["CFB_2026_09_12_HOR_GAT"]);
    expect(plan.unchanged).toBe(1); // UNC @ TCU
    expect(plan.notLegacy).toBe(1); // FRES @ SDSU, already on #152 codes
    expect(plan.moves.map((m) => `${m.oldId} -> ${m.newId}`)).toEqual(["CFB_2026_09_05_FLA_DUK -> CFB_2026_09_05_LIB_JMU"]);
    const skip = Object.fromEntries(plan.skipped.map((s) => [s.oldId, s]));
    expect(skip.CFB_2026_09_05_OWL_GAT.reasons).toEqual(["collision"]);
    expect(skip.CFB_2026_09_05_OWL_GAT.details[0]).toMatch(/^new code: home FLA \(Florida Gators\) is also the legacy token of .*KENT.*LIB|^new code: home FLA \(Florida Gators\) is also the legacy token of .*LIB.*KENT/);
    expect(skip.CFB_2026_09_05_BUL_49E.reasons).toEqual(["collision"]);
    expect(skip.CFB_2026_09_05_BUL_49E.details[0]).toMatch(/^kept shared token: away BUL \(The Citadel Bulldogs\)/);
    expect(skip.CFB_2026_10_18_BUL_AZT.newId).toBe("CFB_2026_10_18_FRES_SDSU");
    expect(skip.CFB_2026_10_18_BUL_AZT.reasons).toEqual(["duplicate"]);
    expect(skip.CFB_2026_11_14_RAI_FLA.newId).toBe("CFB_2026_11_14_MTSU_LIB");
    expect(skip.CFB_2026_11_14_RAI_FLA.reasons).toEqual(["pinned"]);
    const games = result.columns.find((c) => c.table === "games")!;
    expect(games).toMatchObject({ rows: 8, onMovedIds: 1, onSkippedIds: 4 });
  });

  it("two rows that would land on one new id are both skipped as a collision", () => {
    const row = (id: string) => ({ id, away_team: "FLA", home_team: "DUK", away_team_name: "Liberty Flames", home_team_name: "James Madison Dukes", spread_team: null, game_time: "2026-09-05T23:00:00Z" });
    // Same date prefix, same names: both map to CFB_2026_09_05_LIB_JMU. (A
    // second row with an identical id cannot exist; this one is shaped by hand
    // to reach the many-to-one guard.)
    const plan = planCfbIdBackfill([row("CFB_2026_09_05_FLA_DUK"), { ...row("CFB_2026_09_05_FLA_DUK") }], HAND, new Set(), new Set());
    expect(plan.moves).toEqual([]);
    expect(plan.skipped.every((s) => s.reasons.includes("collision"))).toBe(true);
  });

  it("renames only a headline that starts with the old matchup or code", () => {
    const move = { oldId: "x", newId: "y", old: { away: "FLA", home: "DUK" }, next: { away: "LIB", home: "JMU" }, names: { away: "", home: "" } };
    expect(renamedHeadline("DUK: -3.5 → -6 — market movement", move)).toBe("JMU: -3.5 → -6 — market movement");
    expect(renamedHeadline("FLA @ DUK: Opening line -3.5 | O/U 51.5", move)).toBe("LIB @ JMU: Opening line -3.5 | O/U 51.5");
    expect(renamedHeadline("Liberty QB out — FLA depth", move)).toBeNull();
  });
});

describe("--apply", () => {
  it("moves a legacy id everywhere it is stored, and leaves skipped rows alone", () => {
    const { db, backup } = freshCopy();
    const before = snapshot(db);
    const result = runCfbIdBackfill({ dbPath: db, handMap: HAND, apply: true, backupPath: backup });
    expect(result.applied).toEqual({
      games: 1, odds_snapshots: 1, raw_events: 1, live_signals: 2, live_signals_headline: 2, outcomes: 1, situation_game_resolution: 1,
    });
    expect(one(db, "SELECT id FROM games WHERE id = 'CFB_2026_09_05_FLA_DUK'")).toBeUndefined();
    expect(one(db, "SELECT away_team, home_team, spread_team, away_team_name FROM games WHERE id = 'CFB_2026_09_05_LIB_JMU'"))
      .toEqual({ away_team: "LIB", home_team: "JMU", spread_team: "JMU", away_team_name: "Liberty Flames" });
    expect(one(db, "SELECT game_id, spread_team FROM odds_snapshots WHERE id = 'snap-CFB_2026_09_05_FLA_DUK'"))
      .toEqual({ game_id: "CFB_2026_09_05_LIB_JMU", spread_team: "JMU" });
    const raw = one(db, "SELECT game_id, team, payload FROM raw_events WHERE id = 'raw-CFB_2026_09_05_FLA_DUK'")!;
    expect(raw).toMatchObject({ game_id: "CFB_2026_09_05_LIB_JMU", team: "JMU" });
    expect(JSON.parse(String(raw.payload))).toEqual({ matchup: "LIB @ JMU", open_line: -3.5, current_line: -6 });
    expect(one(db, "SELECT game_id, team, matchup, headline FROM live_signals WHERE id = 'sig-CFB_2026_09_05_FLA_DUK'"))
      .toEqual({ game_id: "CFB_2026_09_05_LIB_JMU", team: "JMU", matchup: "LIB @ JMU", headline: "JMU: -3.5 → -6 — market movement" });
    expect(one(db, "SELECT headline FROM live_signals WHERE id = 'open-CFB_2026_09_05_FLA_DUK'"))
      .toEqual({ headline: "LIB @ JMU: Opening line -3.5 | O/U 51.5" });
    expect(one(db, "SELECT game_id FROM outcomes WHERE id = 'out-CFB_2026_09_05_FLA_DUK'")).toEqual({ game_id: "CFB_2026_09_05_LIB_JMU" });
    expect(one(db, "SELECT resolved_game_id FROM situation_game_resolution WHERE situation_id = 'sit-res-CFB_2026_09_05_FLA_DUK'"))
      .toEqual({ resolved_game_id: "CFB_2026_09_05_LIB_JMU" });

    // Every skipped, unchanged, unnamed and other-league row is byte-identical.
    const after = snapshot(db);
    const moved = (r: unknown) => JSON.stringify(r).includes("FLA_DUK") || JSON.stringify(r).includes("LIB_JMU");
    for (const key of Object.keys(before) as (keyof typeof before)[]) {
      expect(after[key].filter((r) => !moved(r))).toEqual(before[key].filter((r) => !moved(r)));
    }
    expect(after.situations).toEqual(before.situations);
    expect(one(db, "SELECT COUNT(*) n FROM games WHERE id IN ('CFB_2026_10_18_BUL_AZT','CFB_2026_10_18_FRES_SDSU')")).toEqual({ n: 2 }); // never merged
  });

  it("takes a VACUUM INTO backup first and prints the restore command", () => {
    const { db, backup } = freshCopy();
    const result = runCfbIdBackfill({ dbPath: db, handMap: HAND, apply: true, backupPath: backup });
    expect(existsSync(backup)).toBe(true);
    expect(statSync(backup).size).toBe(result.backup!.bytes);
    // Every table apply updates is counted live before, in the copy, live after.
    const same = (n: number) => ({ before: n, copy: n, after: n });
    expect(result.backup!.tables).toEqual({
      games: same(9), odds_snapshots: same(9), raw_events: same(9), live_signals: same(18), outcomes: same(9), situation_game_resolution: same(9),
    });
    // The backup is the pre-backfill state.
    expect(one(backup, "SELECT id FROM games WHERE id = 'CFB_2026_09_05_FLA_DUK'")).toEqual({ id: "CFB_2026_09_05_FLA_DUK" });
    expect(result.restoreCommand).toContain(`cp '${backup}' '${db}'`);
    expect(result.restoreCommand).toContain(`rm -f '${db}-wal' '${db}-shm'`);
  });

  it("is idempotent: a second run moves nothing and changes nothing", () => {
    const { db, backup } = freshCopy();
    runCfbIdBackfill({ dbPath: db, handMap: HAND, apply: true, backupPath: backup });
    const once = snapshot(db);
    const again = runCfbIdBackfill({ dbPath: db, handMap: HAND, apply: true, backupPath: `${backup}.second` });
    expect(again.plan.moves).toEqual([]);
    expect(again.applied).toEqual({ games: 0, odds_snapshots: 0, raw_events: 0, live_signals: 0, live_signals_headline: 0, outcomes: 0, situation_game_resolution: 0 });
    expect(again.plan.skipped.map((s) => s.oldId).sort()).toEqual(
      ["CFB_2026_09_05_BUL_49E", "CFB_2026_09_05_OWL_GAT", "CFB_2026_10_18_BUL_AZT", "CFB_2026_11_14_RAI_FLA"],
    );
    expect(snapshot(db)).toEqual(once);
  });

  it("rolls every table back on a forced error inside the transaction", () => {
    const { db, backup } = freshCopy();
    const before = snapshot(db);
    let sawMove = false;
    expect(() => runCfbIdBackfill({
      dbPath: db, handMap: HAND, apply: true, backupPath: backup,
      beforeCommit: (open) => {
        sawMove = Boolean(open.prepare("SELECT 1 FROM games WHERE id = 'CFB_2026_09_05_LIB_JMU'").get());
        throw new Error("forced");
      },
    })).toThrow("forced");
    expect(sawMove).toBe(true); // the updates had run
    expect(snapshot(db)).toEqual(before);
  });

  it("counts before the write lock, and refuses (writing nothing) if the plan changed since", () => {
    const { db, backup } = freshCopy();
    const before = snapshot(db);
    expect(() => runCfbIdBackfill({
      dbPath: db, handMap: HAND, apply: true, backupPath: backup,
      // Another writer adds a legacy-coded game between the count and the lock.
      beforeWriteLock: (open) => {
        open.prepare(`INSERT INTO games (id, league, home_team, away_team, home_team_name, away_team_name, game_time, created_at, updated_at)
          VALUES ('CFB_2026_09_19_FLA_DUK', 'CFB', 'DUK', 'FLA', 'James Madison Dukes', 'Liberty Flames', '2026-09-19T23:00:00Z', 't', 't')`).run();
      },
    })).toThrow(/plan changed between the per-table count and the write lock/);
    const after = snapshot(db);
    expect({ ...after, games: after.games.filter((g) => (g as { id: string }).id !== "CFB_2026_09_19_FLA_DUK") }).toEqual(before);
  });

  it("the default backup name carries the run's UTC time, not a fixed date", () => {
    expect(defaultBackupPath(new Date("2026-12-05T20:15:30.123Z"))).toBe("/var/data/backups/pre-cfb-backfill-20261205T201530Z.db");
    expect(defaultBackupPath(new Date("2027-01-02T03:04:05Z"))).toBe("/var/data/backups/pre-cfb-backfill-20270102T030405Z.db");
  });

  it("refuses to run, writing nothing, when the backup cannot be taken", () => {
    const { db, backup } = freshCopy();
    const before = snapshot(db);
    const occupied = join(dir, "occupied.db");
    copyFileSync(fixture, occupied);
    const occupiedBytes = readFileSync(occupied);
    expect(() => runCfbIdBackfill({ dbPath: db, handMap: HAND, apply: true, backupPath: occupied }))
      .toThrow(/already exists/);
    expect(snapshot(db)).toEqual(before);
    expect(existsSync(backup)).toBe(false);
    // A file that was there before the run is never deleted or written.
    expect(readFileSync(occupied).equals(occupiedBytes)).toBe(true);
  });
});

describe("backup row-count bracket", () => {
  const rawInsert = `INSERT INTO raw_events (id, source_id, source_type, league, game_id, team, event_type, payload, created_at, received_at)
    VALUES (?, 'espn', 'news', 'NFL', NULL, 'KC', 'news', '{}', 't', 't')`;
  const gameInsert = `INSERT INTO games (id, league, home_team, away_team, game_time, created_at, updated_at)
    VALUES ('NFL_2026_12_06_A_B', 'NFL', 'B', 'A', '2026-12-06T18:00:00Z', 't', 't')`;
  type Hook = (live: Database.Database, target: string) => void;
  /**
   * takeVacuumBackup on a fresh copy, with `hook` run right after VACUUM INTO
   * and `beforeCall` on the live connection before the call.
   */
  const attempt = (hook: Hook, beforeCall?: (live: Database.Database) => void) => {
    const { db, backup } = freshCopy();
    const live = new Database(db);
    try {
      beforeCall?.(live);
      return { backup, result: takeVacuumBackup(live, backup, db, { afterVacuumInto: hook }), error: null };
    } catch (error) {
      return { backup, result: null, error: error as Error };
    } finally {
      if (live.inTransaction) live.prepare("ROLLBACK").run();
      live.close();
    }
  };
  const accepted = (hook: Hook) => {
    const { backup, result, error } = attempt(hook);
    expect(error).toBeNull();
    expect(existsSync(backup)).toBe(true);
    return result!;
  };
  /** Refused with `message`, and the file this call created is deleted. */
  const refused = (hook: Hook, message: string, beforeCall?: (live: Database.Database) => void) => {
    const { backup, error } = attempt(hook, beforeCall);
    expect(error?.message).toContain(message);
    expect(error?.message).toContain(`deleted the refused backup ${backup}`);
    expect(existsSync(backup)).toBe(false);
  };
  /** Edits the copy: a stand-in for a copy that lost or gained rows. */
  const editCopy = (target: string, sql: string) => {
    const copy = new Database(target);
    try { copy.prepare(sql).run(); } finally { copy.close(); }
  };

  it("accepts a copy taken while the service wrote: copy = before, live after = before + 1", () => {
    const result = accepted((live) => { live.prepare(rawInsert).run("written-during-copy"); });
    expect(result.tables.raw_events).toEqual({ before: 9, copy: 9, after: 10 });
  });

  it("accepts a table shrinking meanwhile: live after = before - 1", () => {
    const result = accepted((live) => { live.prepare("DELETE FROM odds_snapshots WHERE id = 'snap-NFL_2026_11_29_KC_DEN'").run(); });
    expect(result.tables.odds_snapshots).toEqual({ before: 9, copy: 9, after: 8 });
  });

  it("games is bracketed too: a games row written during the copy is accepted", () => {
    const result = accepted((live) => { live.prepare(gameInsert).run(); });
    expect(result.tables.games).toEqual({ before: 9, copy: 9, after: 10 });
  });

  it("refuses, and deletes the copy, when games falls outside the bracket", () => {
    refused((_live, target) => editCopy(target, "DELETE FROM games WHERE id = 'CFB_2026_09_05_FLA_DUK'"),
      "backup holds 8 games rows, outside the database's 9 before and 9 after the copy");
    refused((live, target) => { live.prepare(gameInsert).run(); editCopy(target, "DELETE FROM games WHERE id = 'CFB_2026_09_05_FLA_DUK'"); },
      "backup holds 8 games rows, outside the database's 9 before and 10 after the copy");
  });

  it("refuses, and deletes the copy, when it holds fewer rows than both live counts", () => {
    refused((_live, target) => editCopy(target, "DELETE FROM raw_events WHERE id = 'raw-CFB_2026_09_05_FLA_DUK'"),
      "backup holds 8 raw_events rows, outside the database's 9 before and 9 after the copy");
  });

  it("refuses, and deletes the copy, when it holds more rows than both live counts", () => {
    refused((_live, target) => editCopy(target, "INSERT INTO situation_game_resolution (situation_id, resolved_game_id) VALUES ('extra', 'x')"),
      "backup holds 10 situation_game_resolution rows, outside the database's 9 before and 9 after the copy");
  });

  it("checks every table apply updates (live_signals, outcomes too)", () => {
    refused((_live, target) => editCopy(target, "DELETE FROM live_signals WHERE id = 'open-CFB_2026_09_05_FLA_DUK'"),
      "backup holds 17 live_signals rows, outside the database's 18 before and 18 after the copy");
    refused((_live, target) => editCopy(target, "DELETE FROM outcomes WHERE id = 'out-CFB_2026_09_05_FLA_DUK'"),
      "backup holds 8 outcomes rows, outside the database's 9 before and 9 after the copy");
  });

  it("deletes a copy that fails quick_check", () => {
    // Zero every page after the header page: the copy is no longer a whole database.
    refused((_live, target) => {
      const size = statSync(target).size;
      const fd = openSync(target, "r+");
      try { writeSync(fd, Buffer.alloc(size - 4096), 0, size - 4096, 4096); } finally { closeSync(fd); }
    }, "backup quick_check: ");
  });

  it("deletes the file it claimed when VACUUM INTO itself fails", () => {
    refused(() => {}, "cannot VACUUM from within a transaction", (live) => { live.prepare("BEGIN").run(); });
  });
});

describe("inputs", () => {
  it("reads only CFB games, all ids for the duplicate check, and situation-held ids", () => {
    const { db } = freshCopy();
    const open = new Database(db, { readonly: true });
    try {
      const inputs = readCfbIdInputs(open);
      expect(inputs.rows.every((r) => r.id.startsWith("CFB_"))).toBe(true);
      expect(inputs.existingIds.has("NFL_2026_11_29_KC_DEN")).toBe(true);
      expect([...inputs.pinnedIds]).toEqual(["CFB_2026_11_14_RAI_FLA"]);
    } finally {
      open.close();
    }
  });
});

/* ─── At prod scale: one pass over raw_events, not one per move ─────────── */

describe("--apply at prod scale", () => {
  // Prod on 2026-12-03: 618 moves. raw_events has only PARTIAL indexes
  // leading with game_id, so a per-move UPDATE was a full scan per move.
  const MOVES = 618;
  const FILLER = 200_000;
  // prod's raw_events indexes (store.ts), so the planner sees what prod's sees.
  const PROD_RAW_EVENT_INDEXES = `
    CREATE INDEX idx_raw_events_processed ON raw_events(processed);
    CREATE INDEX idx_raw_events_league ON raw_events(league);
    CREATE INDEX idx_raw_events_source_received ON raw_events(source_id, received_at);
    CREATE INDEX idx_raw_events_league_received ON raw_events(league, received_at);
    CREATE INDEX idx_raw_events_source_player ON raw_events(source_id, player);
    CREATE INDEX idx_raw_events_league_processed_received ON raw_events(league, processed, received_at);
    CREATE INDEX idx_raw_events_lineup_confirm_combo ON raw_events(game_id, team, player) WHERE event_type='lineup_confirm';
    CREATE INDEX idx_raw_events_line_move_game ON raw_events(game_id, received_at) WHERE event_type='line_move';
    CREATE INDEX idx_odds_snapshots_game_time ON odds_snapshots(game_id, snapshot_at DESC);
    CREATE INDEX idx_outcomes_game ON outcomes(game_id, signal_id);
    CREATE INDEX idx_live_signals_game_outcome ON live_signals(game_id);
  `;
  let big: string;

  /** 618 Liberty @ James Madison games on distinct dates: every one moves FLA_DUK -> LIB_JMU. */
  const gameId = (i: number) => {
    const d = new Date(Date.UTC(2019, 0, 1) + i * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "_");
    return `CFB_${d}_FLA_DUK`;
  };

  beforeAll(() => {
    big = join(dir, "prod-scale.db");
    const db = new Database(big);
    db.pragma("journal_mode = WAL");
    db.exec(DDL + PROD_RAW_EVENT_INDEXES);
    const t = "2026-09-01T00:00:00Z";
    const game = db.prepare(`INSERT INTO games (id, league, home_team, away_team, home_team_name, away_team_name, game_time, spread_team, created_at, updated_at)
      VALUES (?, 'CFB', 'DUK', 'FLA', 'James Madison Dukes', 'Liberty Flames', ?, 'DUK', ?, ?)`);
    const raw = db.prepare(`INSERT INTO raw_events (id, source_id, source_type, league, game_id, team, event_type, payload, created_at, received_at)
      VALUES (?, ?, 'odds', ?, ?, ?, ?, ?, ?, ?)`);
    const res = db.prepare("INSERT INTO situation_game_resolution (situation_id, resolved_game_id) VALUES (?, ?)");
    db.transaction(() => {
      for (let i = 0; i < MOVES; i++) {
        const id = gameId(i);
        game.run(id, t, t, t);
        raw.run(`raw-${id}`, "the-odds-api", "CFB", id, "DUK", "line_move", JSON.stringify({ matchup: "FLA @ DUK", open_line: -3.5, current_line: -6 }), t, t);
        res.run(`sit-res-${id}`, id);
      }
      const leagues = ["NFL", "NBA", "MLB", "NHL", "CFB"];
      const types = ["line_move", "injury_report", "lineup_confirm", "news"];
      for (let i = 0; i < FILLER; i++) {
        const league = leagues[i % leagues.length];
        raw.run(`filler-${i}`, i % 3 ? "espn" : "the-odds-api", league, i % 4 ? `${league}_2026_11_${String(1 + (i % 28)).padStart(2, "0")}_A${i % 97}_H${i % 89}` : null,
          `T${i % 50}`, types[i % types.length], JSON.stringify({ matchup: `A${i % 97} @ H${i % 89}`, note: "x".repeat(200), i }), t, t);
      }
      for (let i = 0; i < 5_000; i++) res.run(`filler-res-${i}`, `NFL_2026_11_01_A${i}_H${i}`);
    })();
    db.pragma("wal_checkpoint(TRUNCATE)");
    db.close();
  }, 120_000);

  it("plans raw_events and situation_game_resolution as one scan each, the move found by primary key", () => {
    const db = new Database(join(dir, "plan.db"));
    try {
      db.exec(DDL + PROD_RAW_EVENT_INDEXES);
      db.exec("CREATE TEMP TABLE cfb_id_moves (old_id TEXT PRIMARY KEY, new_id TEXT NOT NULL, oa TEXT NOT NULL, oh TEXT NOT NULL, na TEXT NOT NULL, nh TEXT NOT NULL, old_matchup TEXT NOT NULL, new_matchup TEXT NOT NULL) WITHOUT ROWID");
      for (const sql of Object.values(MOVE_JOIN_SQL)) {
        const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail);
        expect(plan).toEqual(["SCAN r", "SEARCH m USING PRIMARY KEY (old_id=?)"]);
      }
    } finally {
      db.close();
    }
  });

  it(`applies ${MOVES} moves over ${FILLER} filler raw_events rows`, () => {
    const copy = join(dir, "prod-scale-run.db");
    copyFileSync(big, copy);
    const started = performance.now();
    const result = runCfbIdBackfill({ dbPath: copy, handMap: HAND, apply: true, backupPath: join(dir, "backups", "prod-scale.db") });
    const ms = performance.now() - started;
    console.log(`[cfb-id-backfill test] apply: ${MOVES} moves, ${FILLER + MOVES} raw_events rows, ${ms.toFixed(0)}ms (backup + count + transaction)`);
    // Uncompacted fixture: the inserts leave half-full b-tree pages and VACUUM
    // INTO repacks them, so the complete copy is SMALLER than the live pages.
    // The old size floor refused exactly this; the row-count bracket accepts it.
    expect(result.backup!.bytes).toBeLessThan(result.backup!.liveBytes);
    expect(result.backup!.tables.raw_events).toEqual({ before: FILLER + MOVES, copy: FILLER + MOVES, after: FILLER + MOVES });
    expect(result.plan.moves).toHaveLength(MOVES);
    expect(result.applied).toMatchObject({ games: MOVES, raw_events: MOVES, situation_game_resolution: MOVES, odds_snapshots: 0, outcomes: 0 });
    expect(one(copy, "SELECT COUNT(*) n FROM raw_events WHERE game_id GLOB 'CFB_*_LIB_JMU'")).toEqual({ n: MOVES });
    expect(one(copy, "SELECT COUNT(*) n FROM raw_events WHERE game_id GLOB '*_FLA_DUK'")).toEqual({ n: 0 });
    expect(one(copy, `SELECT team, json_extract(payload, '$.matchup') matchup FROM raw_events WHERE id = 'raw-${gameId(0)}'`)).toEqual({ team: "JMU", matchup: "LIB @ JMU" });
    expect(one(copy, "SELECT COUNT(*) n FROM situation_game_resolution WHERE resolved_game_id GLOB '*_LIB_JMU'")).toEqual({ n: MOVES });
    // Filler untouched.
    expect(one(copy, "SELECT COUNT(*) n FROM raw_events WHERE id LIKE 'filler-%' AND game_id LIKE 'CFB%LIB%'")).toEqual({ n: 0 });
    expect(one(copy, "SELECT payload FROM raw_events WHERE id = 'filler-7'")).toEqual({
      payload: JSON.stringify({ matchup: "A7 @ H7", note: "x".repeat(200), i: 7 }),
    });
  }, 120_000);
});
