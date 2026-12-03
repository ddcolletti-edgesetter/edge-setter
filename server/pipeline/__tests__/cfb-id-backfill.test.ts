import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import {
  handMapFromSource,
  planCfbIdBackfill,
  readCfbIdInputs,
  renamedHeadline,
  runCfbIdBackfill,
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
    expect(result.backup!.bytes).toBeGreaterThanOrEqual(result.backup!.liveBytes);
    expect(statSync(backup).size).toBe(result.backup!.bytes);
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

  it("refuses to run, writing nothing, when the backup cannot be taken", () => {
    const { db, backup } = freshCopy();
    const before = snapshot(db);
    copyFileSync(fixture, join(dir, "occupied.db"));
    expect(() => runCfbIdBackfill({ dbPath: db, handMap: HAND, apply: true, backupPath: join(dir, "occupied.db") }))
      .toThrow(/already exists/);
    expect(snapshot(db)).toEqual(before);
    expect(existsSync(backup)).toBe(false);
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
