import { describe, expect, it, beforeAll, beforeEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * games.home_team_name / away_team_name — the feed's own team names, stored
 * beside the codes we derive from them.
 *
 * WHY THIS EXISTS. home_team/away_team hold shortCode() of the odds-API name.
 * For 88 of 136 FBS teams that code is a three-letter slice of the MASCOT:
 * "Rice Owls" -> "OWL", "Pittsburgh Panthers" -> "PAN". A CFB board printed
 * "OWL vs PAN" at readers. The client can map many of those tokens back to a
 * school, but 16 are shared by more than one school and are unrecoverable in
 * principle — and the adapter had the real name in hand the whole time.
 *
 * What this suite holds down:
 *   1. The columns exist on a fresh DB, nullable, with no default — so an
 *      unnamed row reads back NULL rather than "" or a placeholder.
 *      (The migration path for a DB that predates them has its own file,
 *      stored-team-names-migration.test.ts, because it has to build the old
 *      schema before the store opens the file.)
 *   2. The odds adapter stores both names on the pre-kickoff path, and the
 *      token columns are byte-identical to what they were before.
 *   3. It stores them on the POST-kickoff path too (touchGameSchedule), which
 *      is safe because a team's name is not market data — and the market
 *      columns are still NULL there.
 *   4. THE MLB CASE. ingestMLBSchedule upserts every MLB game on the slate and
 *      has no team name to pass. With a plain home_team_name=excluded.* clause
 *      it would blank the name the odds adapter wrote minutes earlier, once per
 *      cycle, forever. COALESCE makes naming one-way. This test fails on plain
 *      assignment.
 *   5. upsertHistoricalGame follows the same COALESCE rule: it stores a name
 *      the caller passes (the CFB and NBA historical adapters do), and a call
 *      with no name — MLB's historical adapter — can never erase one.
 *   6. A name is filled in where it is missing, survives a nameless writer,
 *      and is replaced only by another writer that actually has one.
 *   7. Replay hashes do not move. The hash reads live_signals and
 *      odds_snapshots; this is a games column, and the test proves the hash is
 *      byte-identical across a write that sets both names — while still moving
 *      when the replay state really changes.
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "es-stored-names-"));
process.env.PIPELINE_DATA_DIR = TMP_DIR;
process.env.THE_ODDS_API_KEY = "test-key";

vi.mock("../../storage", () => ({
  markBackfillPhase: vi.fn(),
  getBackfillPhase: vi.fn(),
  getAllBackfillProgress: vi.fn(() => []),
  resetBackfillPhases: vi.fn(),
}));

type StoreMod = typeof import("../store");
type OddsMod = typeof import("../adapters/the-odds-api");
type MlbMod = typeof import("../adapters/mlb-statsapi");
type ReplayMod = typeof import("../replay");

let store: StoreMod;
let odds: OddsMod;
let mlb: MlbMod;
let replay: ReplayMod;

beforeAll(async () => {
  store = await import("../store");
  odds = await import("../adapters/the-odds-api");
  mlb = await import("../adapters/mlb-statsapi");
  replay = await import("../replay");
});

/* ─── Fixture ───────────────────────────────────────────────────────── */

/**
 * Both CFB names fall through NAME_TO_CODE to the mascot slice, which is the
 * population this column exists for: TIG is Memphis Tigers here and also LSU,
 * Auburn, Missouri and Towson, so no lookup table can ever name it.
 */
const CFB_HOME = "Memphis Tigers";
const CFB_AWAY = "Houston Cougars";
// ESPN's abbreviations since odds-team-codes.ts (were the mascot slices TIG / COU).
const CFB_HOME_CODE = "MEM";
const CFB_AWAY_CODE = "HOU";

const MLB_HOME = "New York Yankees";
const MLB_AWAY = "Boston Red Sox";

/** Far enough ahead that no cycle clock can cross it mid-test. */
const FUTURE = new Date(Date.now() + 72 * 3600 * 1000).toISOString();
const PAST = "2026-10-08T19:00:00.000Z";

function oddsPayload(o: { commenceTime: string; home: string; away: string; sportKey: string }) {
  return [{
    id: "src-1",
    sport_key: o.sportKey,
    sport_title: "T",
    commence_time: o.commenceTime,
    home_team: o.home,
    away_team: o.away,
    bookmakers: [{
      key: "pinnacle",
      title: "Pinnacle",
      markets: [
        { key: "spreads", outcomes: [{ name: o.home, point: -3.5 }, { name: o.away, point: 3.5 }] },
        { key: "totals", outcomes: [{ name: "Over", point: 57.5 }, { name: "Under", point: 57.5 }] },
        { key: "h2h", outcomes: [{ name: o.home, price: -160 }, { name: o.away, price: 140 }] },
      ],
    }],
  }];
}

function stubFetch(payload: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    status: 200,
    headers: { get: (h: string) => (h === "x-requests-remaining" ? "500" : null) },
    json: async () => payload,
  }) as any));
}

/** One odds cycle. Clears the throttle first so cycles can be chained. */
async function runOddsCycle(league: "CFB" | "NFL" | "NBA" | "MLB", payload: unknown) {
  store.getPipelineDb().prepare("DELETE FROM odds_fetch_state").run();
  stubFetch(payload);
  return odds.ingestOdds(league as any);
}

const canonicalId = (league: string, iso: string, away: string, home: string) =>
  [league, iso.slice(0, 10).replace(/-/g, "_"), away, home].join("_");

type NameRow = { home_team: string; away_team: string; home_team_name: string | null; away_team_name: string | null };

const readNames = (id: string): NameRow =>
  store.getPipelineDb()
    .prepare("SELECT home_team, away_team, home_team_name, away_team_name FROM games WHERE id=?")
    .get(id) as NameRow;

beforeEach(() => {
  const db = store.getPipelineDb();
  for (const t of ["games", "odds_snapshots", "raw_events", "live_signals", "replay_audits", "odds_fetch_state"]) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/* ─── 1. The columns ────────────────────────────────────────────────── */

describe("the columns themselves", () => {
  it("exist on a fresh DB as nullable TEXT with no default", () => {
    const cols = store.getPipelineDb().prepare("PRAGMA table_info(games)").all() as Array<{
      name: string; type: string; notnull: number; dflt_value: unknown;
    }>;
    for (const name of ["home_team_name", "away_team_name"]) {
      const col = cols.find((c) => c.name === name);
      expect(col, `games.${name} missing`).toBeTruthy();
      expect(col!.type).toBe("TEXT");
      // NULL is the whole fallback contract on the client: no name stored means
      // print the token. A NOT NULL column with a '' default would make every
      // legacy row look named.
      expect(col!.notnull).toBe(0);
      expect(col!.dflt_value).toBeNull();
    }
  });
});

/* ─── CFB code cutover ──────────────────────────────────────────────── */

describe("a CFB fixture already stored under its mascot-slice codes", () => {
  it("keeps its id: the cycle updates the legacy row and mints no second one", async () => {
    // A games row written before odds-team-codes.ts: Houston @ Memphis as COU @ TIG.
    const legacyId = canonicalId("CFB", FUTURE, "COU", "TIG");
    store.upsertGame({
      id: legacyId, league: "CFB", home_team: "TIG", away_team: "COU", game_time: FUTURE, status: "scheduled",
      spread_line: -2.5, spread_team: "TIG", total_line: 55.5, open_spread: -2.5, open_total: 55.5,
      moneyline_home: null, moneyline_away: null, home_score: null, away_score: null, source_game_id: "src-1",
    } as any);
    await runOddsCycle("CFB", oddsPayload({ commenceTime: FUTURE, home: CFB_HOME, away: CFB_AWAY, sportKey: "americanfootball_ncaaf" }));
    const rows = store.getPipelineDb().prepare("SELECT id, home_team, away_team, spread_team, open_spread, spread_line FROM games WHERE league='CFB'").all() as any[];
    expect(rows.map((r) => r.id)).toEqual([legacyId]);
    expect(rows[0]).toMatchObject({ home_team: "TIG", away_team: "COU", spread_team: "TIG", open_spread: -2.5, spread_line: -3.5 });
    const snapshots = store.getPipelineDb().prepare("SELECT DISTINCT game_id FROM odds_snapshots").all() as any[];
    expect(snapshots.map((r) => r.game_id)).toEqual([legacyId]);
  });

  it("a new fixture takes ESPN's codes", async () => {
    await runOddsCycle("CFB", oddsPayload({ commenceTime: FUTURE, home: CFB_HOME, away: CFB_AWAY, sportKey: "americanfootball_ncaaf" }));
    const ids = (store.getPipelineDb().prepare("SELECT id FROM games WHERE league='CFB'").all() as any[]).map((r) => r.id);
    expect(ids).toEqual([canonicalId("CFB", FUTURE, "HOU", "MEM")]);
  });
});

/* ─── 2 & 3. The odds adapter ───────────────────────────────────────── */

describe("the odds adapter stores the feed's names", () => {
  it("names the row on the pre-kickoff path, leaving the token columns alone", async () => {
    await runOddsCycle("CFB", oddsPayload({ commenceTime: FUTURE, home: CFB_HOME, away: CFB_AWAY, sportKey: "americanfootball_ncaaf" }));

    const id = canonicalId("CFB", FUTURE, CFB_AWAY_CODE, CFB_HOME_CODE);
    const row = readNames(id);
    expect(row.home_team_name).toBe(CFB_HOME);
    expect(row.away_team_name).toBe(CFB_AWAY);
    // The identity columns are what settlement, matching and every id are built
    // from. They must read exactly as they did before this column existed.
    expect(row.home_team).toBe(CFB_HOME_CODE);
    expect(row.away_team).toBe(CFB_AWAY_CODE);
  });

  it("names the row on the post-kickoff path, and still writes no market data", async () => {
    await runOddsCycle("CFB", oddsPayload({ commenceTime: PAST, home: CFB_HOME, away: CFB_AWAY, sportKey: "americanfootball_ncaaf" }));

    const id = canonicalId("CFB", PAST, CFB_AWAY_CODE, CFB_HOME_CODE);
    const row = readNames(id);
    expect(row.home_team_name).toBe(CFB_HOME);
    expect(row.away_team_name).toBe(CFB_AWAY);

    // The kickoff guard still holds: a name is a schedule fact, a price is not.
    const market = store.getPipelineDb()
      .prepare("SELECT spread_line, total_line, moneyline_home, moneyline_away, open_spread, open_total FROM games WHERE id=?")
      .get(id) as Record<string, number | null>;
    for (const [col, value] of Object.entries(market)) {
      expect(value, `games.${col} should still be NULL after kickoff`).toBeNull();
    }
    expect(store.getPipelineDb().prepare("SELECT COUNT(*) c FROM odds_snapshots").get()).toMatchObject({ c: 0 });
  });
});

/* ─── 4 & 5. Writers that have no name to give ──────────────────────── */

describe("a nameless writer cannot blank a stored name", () => {
  /**
   * The two adapters write the SAME row: canonicalGameId collapses them onto
   * LEAGUE_DATE_AWAY_HOME, and 147/111 are the StatsAPI ids for the Yankees and
   * the Red Sox, whose canonical codes (NYY/BOS) are what shortCode() produces
   * from the odds-API names too.
   */
  function mlbSchedulePayload(gameDate: string) {
    return {
      dates: [{
        date: gameDate.slice(0, 10),
        games: [{
          gamePk: 777001,
          gameDate,
          status: { abstractGameState: "Preview" },
          teams: {
            home: { team: { id: 147, name: MLB_HOME, abbreviation: "NYY" } },
            away: { team: { id: 111, name: MLB_AWAY, abbreviation: "BOS" } },
          },
        }],
      }],
    };
  }

  it("ingestMLBSchedule does not erase the name the odds adapter wrote", async () => {
    await runOddsCycle("MLB", oddsPayload({ commenceTime: FUTURE, home: MLB_HOME, away: MLB_AWAY, sportKey: "baseball_mlb" }));

    const id = canonicalId("MLB", FUTURE, "BOS", "NYY");
    expect(readNames(id)).toMatchObject({ home_team_name: MLB_HOME, away_team_name: MLB_AWAY });

    stubFetch(mlbSchedulePayload(FUTURE));
    const result = await mlb.ingestMLBSchedule();

    // The schedule pass really did reach this row — otherwise the assertion
    // below would pass for the wrong reason.
    expect(result).toMatchObject({ games: 1 });
    expect(store.getPipelineDb().prepare("SELECT COUNT(*) c FROM games").get()).toMatchObject({ c: 1 });

    // THIS is the assertion that fails with a plain =excluded assignment.
    expect(readNames(id)).toMatchObject({ home_team_name: MLB_HOME, away_team_name: MLB_AWAY });
  });

  it("upsertHistoricalGame writes a name it is given, and never erases one", () => {
    const id = "cfb_hist_401";
    const base = {
      id,
      league: "CFB" as const,
      home_team: "MEM",
      away_team: "HOU",
      game_time: PAST,
      status: "final" as const,
      spread_line: null, spread_team: null, total_line: null,
      moneyline_home: null, moneyline_away: null, open_spread: null, open_total: null,
      home_score: 27,
      away_score: 24,
      source_game_id: "401",
    };
    store.upsertHistoricalGame({ ...base, home_team_name: CFB_HOME, away_team_name: CFB_AWAY });
    expect(readNames(id)).toMatchObject({ home_team_name: CFB_HOME, away_team_name: CFB_AWAY });

    // A later pass with no names (MLB's historical adapter has none) keeps them.
    store.upsertHistoricalGame({ ...base, home_score: 30 });
    expect(readNames(id)).toMatchObject({ home_team_name: CFB_HOME, away_team_name: CFB_AWAY });
    expect(store.getGame(id)?.home_score).toBe(30);
  });

  it("upsertHistoricalGame fills an empty name only, and never replaces one already there", () => {
    const id = "nba_9001";
    const base = {
      id,
      league: "NBA" as const,
      home_team: "LAC",
      away_team: "BOS",
      game_time: PAST,
      status: "final" as const,
      spread_line: null, spread_team: null, total_line: null,
      moneyline_home: null, moneyline_away: null, open_spread: null, open_total: null,
      home_score: 101,
      away_score: 99,
      source_game_id: "9001",
    };
    // The odds adapter named home first; away is still empty.
    store.upsertGame({ ...base, home_team_name: "Los Angeles Clippers", away_team_name: null });
    store.upsertHistoricalGame({ ...base, home_team_name: "LA Clippers", away_team_name: "Boston Celtics" });
    expect(readNames(id)).toMatchObject({ home_team_name: "Los Angeles Clippers", away_team_name: "Boston Celtics" });
  });

  it("upsertHistoricalGame without names neither writes a name nor erases one", () => {
    const id = "CFB_2026_10_08_COU_TIG";
    const historical = {
      id,
      league: "CFB" as const,
      home_team: CFB_HOME_CODE,
      away_team: CFB_AWAY_CODE,
      game_time: PAST,
      status: "final" as const,
      spread_line: -3.5,
      spread_team: CFB_HOME_CODE,
      total_line: 57.5,
      moneyline_home: -160,
      moneyline_away: 140,
      open_spread: -3.5,
      open_total: 57.5,
      home_score: 27,
      away_score: 24,
      source_game_id: "hist-1",
    };

    // Insert with no names: the row reads back NULL, not "" or a placeholder.
    store.upsertHistoricalGame(historical);
    expect(readNames(id)).toMatchObject({ home_team_name: null, away_team_name: null });

    // Conflict, on a row the odds adapter has since named: COALESCE keeps the
    // name through a nameless historical pass.
    store.upsertGame({ ...historical, home_team_name: CFB_HOME, away_team_name: CFB_AWAY });
    store.upsertHistoricalGame({ ...historical, home_score: 31 });
    expect(readNames(id)).toMatchObject({ home_team_name: CFB_HOME, away_team_name: CFB_AWAY });
    expect(store.getGame(id)?.home_score).toBe(31);
  });
});

/* ─── 6. Fill, never replace ────────────────────────────────────────── */

describe("a name can be set or corrected, never blanked", () => {
  const base = {
    id: "NFL_2026_11_22_NYG_DAL",
    league: "NFL" as const,
    home_team: "DAL",
    away_team: "NYG",
    game_time: FUTURE,
    status: "scheduled" as const,
    spread_line: null,
    spread_team: null,
    total_line: null,
    moneyline_home: null,
    moneyline_away: null,
    open_spread: null,
    open_total: null,
    home_score: null,
    away_score: null,
    source_game_id: "nfl-1",
  };

  it("upsertGame fills a NULL name, keeps it through a nameless cycle, and takes a correction", () => {
    store.upsertGame(base);
    expect(readNames(base.id)).toMatchObject({ home_team_name: null, away_team_name: null });

    store.upsertGame({ ...base, home_team_name: "Dallas Cowboys", away_team_name: "New York Giants" });
    expect(readNames(base.id)).toMatchObject({ home_team_name: "Dallas Cowboys", away_team_name: "New York Giants" });

    // A nameless cycle — the MLB case — changes nothing.
    store.upsertGame(base);
    expect(readNames(base.id)).toMatchObject({ home_team_name: "Dallas Cowboys", away_team_name: "New York Giants" });

    // A cycle that DOES carry a name wins, per side. That is the behaviour
    // COALESCE gives and the behaviour we want: the Athletics were renamed
    // twice in two seasons, and a frozen first name would still read
    // "Oakland Athletics" today. A NULL beside it still cannot blank.
    store.upsertGame({ ...base, home_team_name: "Dallas Cowboys (renamed)", away_team_name: null });
    expect(readNames(base.id)).toMatchObject({
      home_team_name: "Dallas Cowboys (renamed)",
      away_team_name: "New York Giants",
    });
  });

  it("touchGameSchedule fills a NULL name and a nameless call cannot blank it", () => {
    store.upsertGame(base);
    store.touchGameSchedule({
      id: base.id,
      league: "NFL",
      home_team: "DAL",
      away_team: "NYG",
      home_team_name: "Dallas Cowboys",
      away_team_name: "New York Giants",
      game_time: FUTURE,
      status: "scheduled",
      source_game_id: "nfl-1",
    });
    expect(readNames(base.id)).toMatchObject({ home_team_name: "Dallas Cowboys", away_team_name: "New York Giants" });

    store.touchGameSchedule({
      id: base.id,
      league: "NFL",
      home_team: "DAL",
      away_team: "NYG",
      game_time: FUTURE,
      status: "scheduled",
      source_game_id: "nfl-1",
    });
    expect(readNames(base.id)).toMatchObject({ home_team_name: "Dallas Cowboys", away_team_name: "New York Giants" });
  });
});

/* ─── 7. Replay hashes ──────────────────────────────────────────────── */

describe("replay hashes", () => {
  const GAME_ID = "CFB_2026_10_09_COU_TIG";
  const AS_OF = "2026-10-09T23:00:00.000Z";

  function seedReplayFixture(): void {
    store.upsertGame({
      id: GAME_ID,
      league: "CFB",
      home_team: CFB_HOME_CODE,
      away_team: CFB_AWAY_CODE,
      game_time: "2026-10-09T19:00:00.000Z",
      status: "scheduled",
      spread_line: -4,
      spread_team: CFB_HOME_CODE,
      total_line: 57.5,
      moneyline_home: -170,
      moneyline_away: 150,
      open_spread: -3.5,
      open_total: 56.5,
      home_score: null,
      away_score: null,
      source_game_id: "src-1",
    });
    store.insertOddsSnapshot({
      game_id: GAME_ID,
      league: "CFB",
      sportsbook: "pinnacle",
      spread_line: -3.5,
      spread_team: CFB_HOME_CODE,
      total_line: 56.5,
      moneyline_home: -165,
      moneyline_away: 145,
      source_game_id: "src-1",
      snapshot_at: "2026-10-09T17:00:00.000Z",
    });
    store.upsertLiveSignal({
      id: "sig-replay-1",
      league: "CFB",
      game_id: GAME_ID,
      signal_type: "line_move",
      headline: "Line move",
      body: "",
      action_note: "",
      why_it_matters: "",
      team: CFB_HOME_CODE,
      player: null,
      matchup: `${CFB_AWAY_CODE} @ ${CFB_HOME_CODE}`,
      sources: [{ name: "Pinnacle", type: "sportsbook" }],
      source_count: 1,
      verdict: "review",
      confidence: 70,
      confirmation_strength: "Developing",
      line_movement: { open: -3.5, current: -4, delta: 0.5, direction: "down" },
      injury_designation: null,
      lineup_status: null,
      weather_note: null,
      betting_relevance: true,
      fantasy_relevance: false,
      score: 70,
      score_band: "Strong",
      urgency_label: "WATCH",
      urgency_reason: "seed",
      trust_label: "Developing",
      score_explanation: "",
      breakdown: {},
      raw_event_ids: [],
      signal_time: "2026-10-09T18:00:00.000Z",
      first_seen_at: "2026-10-09T18:00:00.000Z",
      created_at: "2026-10-09T18:00:00.000Z",
      updated_at: "2026-10-09T18:00:00.000Z",
      outcome_id: null,
    } as any);
  }

  /**
   * The hashes THIS call computed.
   *
   * It used to read the newest audit back with
   * `ORDER BY created_at DESC, id DESC LIMIT 1`. That ordering cannot do its
   * job, and the tests below were riding on a coin flip:
   *
   *   - `replay_audits.created_at` is `new Date().toISOString()` — milliseconds
   *     — and the work between two `getReplayState` calls on a one-game
   *     fixture is a handful of indexed reads. Measured here: 191 of 200 such
   *     pairs share a millisecond. So the tiebreak is reached almost always,
   *     not rarely.
   *   - the tiebreak is `id DESC`, and `replay_audits.id` is `randomUUID()`.
   *     Ordering two audits by a random string picks the OLDER row half the
   *     time, which is how "DO move" went red in CI on a client-only branch.
   *   - worse, it made "do not move" VACUOUS on that same half: that test
   *     asserts the hashes are EQUAL, and re-reading the before-row guarantees
   *     equality no matter what the engine did.
   *
   * The fix removes the ordering rather than repairing it. The table is
   * cleared first and the read asserts it found exactly one row, so the value
   * can only be the audit this call just wrote — there is nothing left to
   * order and no tie to break. Clearing is safe for what is being measured:
   * all four columns come from `buildReplayHashes(replay)`, which hashes the
   * reconstructed state (games, odds_snapshots, live_signals) and never reads
   * `replay_audits`. Only `lineage_json.parent_replay_hash` looks at the
   * previous audit, and this does not read that column. The
   * "is stable across repeated calls" test below pins that.
   */
  const hashes = () => {
    const db = store.getPipelineDb();
    db.prepare("DELETE FROM replay_audits").run();
    replay.getReplayState(GAME_ID, AS_OF);
    const rows = db.prepare(`
      SELECT replay_hash, timeline_hash, signal_hash, snapshot_hash
      FROM replay_audits WHERE game_id=?
    `).all(GAME_ID) as Array<Record<string, string>>;
    // If this is ever not 1, the helper is guessing again.
    expect(rows).toHaveLength(1);
    return rows[0];
  };

  it("reads back exactly the audit it just wrote, every time", () => {
    // The guard on the helper itself. Nothing about the replay state changes
    // between these calls, so any difference would mean hashes() is reading
    // some other row — the failure mode this helper was rewritten to remove.
    seedReplayFixture();
    const a = hashes();
    const b = hashes();
    const c = hashes();
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(a.replay_hash).toBeTruthy();
  });

  /**
   * The failure the rewrite removes, reproduced on the REAL code path.
   *
   * `created_at` is frozen so both audits of a before/after pair carry the
   * same millisecond — which is the only thing a faster runner than this one
   * does differently. On this machine `getReplayState` takes about 4ms and the
   * two timestamps never tie, which is why the old helper passed 25 of 25
   * local runs while going red in CI.
   *
   * Under the tie the old ordering returned the BEFORE hash in 18 of 30 runs,
   * about the coin flip two random uuids predict. The second assertion is the
   * one that matters: the two audits hold genuinely different hashes, so that
   * red was the read picking the wrong row, never the engine failing to move.
   */
  it("survives two audits written in the same millisecond", () => {
    const db = store.getPipelineDb();
    const sameMs = "2026-11-19T12:00:00.000Z";
    const freeze = () => vi.spyOn(Date.prototype, "toISOString").mockReturnValue(sameMs);

    seedReplayFixture();
    freeze();
    const before = hashes();
    vi.restoreAllMocks();

    store.insertOddsSnapshot({
      game_id: GAME_ID,
      league: "CFB",
      sportsbook: "pinnacle",
      spread_line: -4.5,
      spread_team: CFB_HOME_CODE,
      total_line: 57.5,
      moneyline_home: -175,
      moneyline_away: 155,
      source_game_id: "src-1",
      snapshot_at: "2026-10-09T20:00:00.000Z",
    });

    freeze();
    const after = hashes();
    vi.restoreAllMocks();

    // The clock really was frozen — without this the tie is never exercised
    // and this test passes for the same reason the old one did locally.
    expect(
      db.prepare(`SELECT created_at FROM replay_audits WHERE game_id=?`).all(GAME_ID),
    ).toEqual([{ created_at: sameMs }]);

    expect(after.replay_hash).not.toBe(before.replay_hash);
    expect(after.snapshot_hash).not.toBe(before.snapshot_hash);
  });

  it("do not move when a games row is named", () => {
    seedReplayFixture();
    const before = hashes();

    store.upsertGame({
      id: GAME_ID,
      league: "CFB",
      home_team: CFB_HOME_CODE,
      away_team: CFB_AWAY_CODE,
      home_team_name: CFB_HOME,
      away_team_name: CFB_AWAY,
      game_time: "2026-10-09T19:00:00.000Z",
      status: "scheduled",
      spread_line: -4,
      spread_team: CFB_HOME_CODE,
      total_line: 57.5,
      moneyline_home: -170,
      moneyline_away: 150,
      open_spread: -3.5,
      open_total: 56.5,
      home_score: null,
      away_score: null,
      source_game_id: "src-1",
    });
    // The write landed — without this the comparison below is vacuous.
    expect(readNames(GAME_ID)).toMatchObject({ home_team_name: CFB_HOME, away_team_name: CFB_AWAY });

    expect(hashes()).toEqual(before);
  });

  it("DO move when the replay state itself changes", () => {
    seedReplayFixture();
    const before = hashes();

    store.insertOddsSnapshot({
      game_id: GAME_ID,
      league: "CFB",
      sportsbook: "pinnacle",
      spread_line: -4.5,
      spread_team: CFB_HOME_CODE,
      total_line: 57.5,
      moneyline_home: -175,
      moneyline_away: 155,
      source_game_id: "src-1",
      snapshot_at: "2026-10-09T20:00:00.000Z",
    });

    const after = hashes();
    expect(after.replay_hash).not.toBe(before.replay_hash);
    expect(after.snapshot_hash).not.toBe(before.snapshot_hash);
  });
});
