// @vitest-environment node
import { describe, expect, it, beforeAll, beforeEach, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import type { AddressInfo } from "net";
import type { Server } from "http";

/**
 * Stopgap: CFB market situations and CFB line-move signals whose team codes a
 * reader cannot read are not delivered by the list APIs.
 *
 * Prod 2026-12-10: Dec 22 Delaware @ Miami (OH) is stored under its legacy id
 * CFB_2026_12_22_HEN_RED with codes HEN/RED, and every line move on it prints
 * "RED: -2.5 → +2.5" / "HEN @ RED" / "HEN / RED: line move". Jan 2 Ohio @
 * North Dakota State carries BIS, a mascot slice (NDSU is not in ESPN's FBS
 * data). Readable = the code equals NAME_TO_CODE[name] ?? ESPN abbr(name) for
 * the game row's stored name; no game row or no names = unreadable.
 *
 * Real DB, real routes on a real Express app (no worker under vitest, so the
 * list build runs in-thread: the same function the worker runs).
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "es-cfb-unreadable-"));
process.env.PIPELINE_DATA_DIR = TMP_DIR;

vi.mock("../../storage", () => ({
  markBackfillPhase: vi.fn(),
  getBackfillPhase: vi.fn(),
  getAllBackfillProgress: vi.fn(() => []),
  resetBackfillPhases: vi.fn(),
  storage: { recordSignalStateTransition: vi.fn() },
}));
vi.mock("../../agents", () => ({ sourceScorerOnOutcome: vi.fn(async () => undefined) }));

type StoreMod = typeof import("../store");
type Types = typeof import("../types");

let store: StoreMod;
let codes: typeof import("../cfb-unreadable-codes");
let api: typeof import("../situations-api");
let cache: typeof import("../situations-cache");
let server: Server;
let base: string;

const KICKOFF = new Date(Date.now() + 5 * 86_400_000).toISOString();
const SIGNAL_TIME = new Date(Date.now() - 60 * 60_000).toISOString();

interface GameFixture {
  id: string;
  league: string;
  away: string;
  home: string;
  awayName: string | null;
  homeName: string | null;
}

const GAMES: Record<string, GameFixture> = {
  henRed: { id: "CFB_2026_12_22_HEN_RED", league: "CFB", away: "HEN", home: "RED", awayName: "Delaware Blue Hens", homeName: "Miami (OH) RedHawks" },
  ohioBis: { id: "CFB_2027_01_02_OHIO_BIS", league: "CFB", away: "OHIO", home: "BIS", awayName: "Ohio Bobcats", homeName: "North Dakota State Bison" },
  noName: { id: "CFB_2026_12_20_TTU_BAY", league: "CFB", away: "TTU", home: "BAY", awayName: null, homeName: null },
  good: { id: "CFB_2026_12_23_DEL_MOH", league: "CFB", away: "DEL", home: "MOH", awayName: "Delaware Blue Hens", homeName: "Miami (OH) RedHawks" },
  // RED as Illinois State (FCS keeps its mascot slice): the same token, another school.
  ilst: { id: "CFB_2026_12_24_RED_HUS", league: "CFB", away: "RED", home: "HUS", awayName: "Illinois State Redbirds", homeName: "Northern Illinois Huskies" },
  nfl: { id: "NFL_2026_12_20_BAL_PIT", league: "NFL", away: "BAL", home: "PIT", awayName: null, homeName: null },
  nba: { id: "NBA_2026_12_20_BOS_NYK", league: "NBA", away: "BOS", home: "NYK", awayName: null, homeName: null },
  mlb: { id: "MLB_2026_12_20_NYY_BOS", league: "MLB", away: "NYY", home: "BOS", awayName: null, homeName: null },
};

function raw(): Types["RawEvent"] {
  return {
    id: "raw-cfb-unreadable-base",
    source_id: "rss_ravens_official",
    source_type: "rss",
    league: "NFL",
    game_id: null,
    team: "BAL",
    player: null,
    event_type: "transaction",
    payload: { headline: "Ravens Finalize Trade for Jacoby Brissett" },
    processed: false,
    processed_at: null,
    created_at: SIGNAL_TIME,
    received_at: SIGNAL_TIME,
  } as Types["RawEvent"];
}

function cloneRow(table: string, row: Record<string, unknown>, changes: Record<string, unknown>) {
  const next = { ...row, ...changes };
  const cols = Object.keys(next);
  store.getPipelineDb()
    .prepare(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
    .run(...cols.map((c) => next[c]));
}

function signal(id: string, game: GameFixture | null, overrides: Record<string, unknown> = {}) {
  const team = game?.home ?? "RED";
  store.upsertLiveSignal({
    id,
    league: game?.league ?? "CFB",
    game_id: game?.id ?? null,
    signal_type: "line_move",
    headline: `${team}: -2.5 → +2.5 — market movement`,
    body: "", action_note: "", why_it_matters: "",
    team,
    player: null,
    matchup: game ? `${game.away} @ ${game.home}` : null,
    sources: [{ name: "The Odds API", type: "market" }],
    source_count: 1,
    verdict: "review",
    confidence: 60,
    confirmation_strength: "Developing",
    line_movement: { open: -2.5, current: 2.5, delta: 5, direction: "up" },
    injury_designation: null,
    lineup_status: null,
    weather_note: null,
    betting_relevance: true,
    fantasy_relevance: false,
    score: 60,
    score_band: "watch",
    urgency_label: "", urgency_reason: "", trust_label: "", score_explanation: "",
    breakdown: {},
    raw_event_ids: [],
    signal_time: SIGNAL_TIME,
    first_seen_at: SIGNAL_TIME,
    created_at: SIGNAL_TIME,
    updated_at: SIGNAL_TIME,
    outcome_id: null,
    ...overrides,
  } as any);
}

/** Every stored row the GETs could touch, in a stable order. */
function storedState(): string {
  const db = store.getPipelineDb();
  const dump = (table: string, order: string) => db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all();
  return JSON.stringify({
    situations: dump("situations", "situation_id"),
    situation_snapshots: dump("situation_snapshots", "snapshot_id"),
    situation_events: dump("situation_events", "event_id"),
    live_signals: dump("live_signals", "id"),
    games: dump("games", "id"),
  });
}

const SIT = {
  henRed: "sit_market_hen_red",
  ohioBis: "sit_market_ohio_bis",
  noName: "sit_market_no_name",
  noGame: "sit_market_no_game",
  good: "sit_market_good",
  goodWithStrayRed: "sit_market_good_stray_red",
  ilst: "sit_market_ilst",
  cfbInjuryOnHenRed: "sit_injury_hen_red",
  nfl: "sit_market_nfl",
  nba: "sit_market_nba",
  mlb: "sit_market_mlb",
};

beforeAll(async () => {
  store = await import("../store");
  codes = await import("../cfb-unreadable-codes");
  api = await import("../situations-api");
  cache = await import("../situations-cache");
  const processor = await import("../processor");
  processor.processCanonicalSituationSafe(raw(), { id: "sig-base", headline: "x", sources: [], source_count: 1, confidence: 70 } as any, 0);

  const db = store.getPipelineDb();
  const insertGame = db.prepare(`INSERT INTO games (id, league, home_team, away_team, home_team_name, away_team_name, game_time, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`);
  for (const g of Object.values(GAMES)) insertGame.run(g.id, g.league, g.home, g.away, g.homeName, g.awayName, KICKOFF, SIGNAL_TIME, SIGNAL_TIME);

  const situation = db.prepare("SELECT * FROM situations").get() as Record<string, unknown>;
  const snapshot = db.prepare("SELECT * FROM situation_snapshots WHERE situation_id = ?").get(situation.situation_id) as Record<string, unknown>;
  const addSituation = (id: string, league: string, type: string, teams: string[], gameId: string | null) => {
    cloneRow("situations", situation, {
      situation_id: id, canonical_hash: `hash_${id}`, league, sport: league === "NBA" ? "basketball" : league === "MLB" ? "baseball" : "football",
      situation_type: type, teams_json: JSON.stringify(teams), players_json: "[]", game_id: gameId, created_at: SIGNAL_TIME,
    });
    cloneRow("situation_snapshots", snapshot, { snapshot_id: `snap_${id}`, situation_id: id, created_at: SIGNAL_TIME });
  };
  addSituation(SIT.henRed, "CFB", "market", ["HEN", "RED"], GAMES.henRed.id);
  addSituation(SIT.ohioBis, "CFB", "market", ["BIS", "OHIO"], GAMES.ohioBis.id);
  addSituation(SIT.noName, "CFB", "market", ["BAY", "TTU"], GAMES.noName.id);
  addSituation(SIT.noGame, "CFB", "market", ["DEL", "MOH"], null);
  addSituation(SIT.good, "CFB", "market", ["DEL", "MOH"], GAMES.good.id);
  addSituation(SIT.goodWithStrayRed, "CFB", "market", ["DEL", "RED"], GAMES.good.id);
  addSituation(SIT.ilst, "CFB", "market", ["HUS", "RED"], GAMES.ilst.id);
  addSituation(SIT.cfbInjuryOnHenRed, "CFB", "injury", ["HEN"], GAMES.henRed.id);
  addSituation(SIT.nfl, "NFL", "market", ["BAL", "PIT"], GAMES.nfl.id);
  addSituation(SIT.nba, "NBA", "market", ["BOS", "NYK"], GAMES.nba.id);
  addSituation(SIT.mlb, "MLB", "market", ["BOS", "NYY"], GAMES.mlb.id);

  signal("lm_hen_red", GAMES.henRed);
  signal("lm_ohio_bis", GAMES.ohioBis);
  signal("lm_no_name", GAMES.noName);
  signal("lm_no_game", null);
  signal("lm_good", GAMES.good);
  signal("lm_ilst", GAMES.ilst);
  signal("inj_hen_red", GAMES.henRed, { signal_type: "injury_update", headline: "HEN: availability update", player: "Some Player" });
  signal("lm_nfl", GAMES.nfl);
  signal("lm_nba", GAMES.nba);
  signal("lm_mlb", GAMES.mlb);

  const express = (await import("express")).default;
  const { registerPipelineRoutes } = await import("../routes");
  const app = express();
  app.use(express.json());
  registerPipelineRoutes(app);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

beforeEach(() => {
  delete process.env.CFB_HIDE_UNREADABLE_CODES;
  cache.resetSituationsCache();
});

afterAll(async () => {
  delete process.env.CFB_HIDE_UNREADABLE_CODES;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try { store.getPipelineDb().close(); } catch { /* already closed */ }
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* best effort */ }
});

async function listedSituationIds(query = "limit=250"): Promise<string[]> {
  const res = await fetch(`${base}/api/v2/situations?${query}`);
  expect(res.status).toBe(200);
  return ((await res.json()).situations as Array<{ id: string }>).map((s) => s.id);
}

async function listedSignalIds(query = "limit=200"): Promise<string[]> {
  const res = await fetch(`${base}/api/v2/signals?${query}`);
  expect(res.status).toBe(200);
  return ((await res.json()).signals as Array<{ id: string }>).map((s) => s.id);
}

describe("readable CFB codes (pure)", () => {
  const game = (g: GameFixture) => ({ id: g.id, home_team: g.home, away_team: g.away, home_team_name: g.homeName, away_team_name: g.awayName });

  it("a code is readable only when it is the current code of the game row's named team", () => {
    expect(codes.readableCfbCode("Delaware Blue Hens")).toBe("DEL");
    expect(codes.readableCfbCode("Miami (OH) RedHawks")).toBe("MOH");
    expect(codes.readableCfbCode("North Dakota State Bison")).toBeNull(); // mascot slice only
    expect(codes.readableCfbCode("")).toBeNull();
    expect(codes.cfbCodesReadable(game(GAMES.good), ["DEL", "MOH"])).toBe(true);
    expect(codes.cfbCodesReadable(game(GAMES.henRed), ["HEN", "RED"])).toBe(false);
    expect(codes.cfbCodesReadable(game(GAMES.ohioBis), ["OHIO"])).toBe(false);
    expect(codes.cfbCodesReadable(game(GAMES.noName), [])).toBe(false);
    expect(codes.cfbCodesReadable(null, ["DEL"])).toBe(false);
  });

  it("never maps a token by itself: RED is Illinois State here, and a stray RED on a DEL/MOH game is not MOH", () => {
    expect(codes.cfbCodesReadable(game(GAMES.ilst), ["RED"])).toBe(false);
    expect(codes.cfbCodesReadable(game(GAMES.good), ["DEL", "RED"])).toBe(false);
  });
});

describe("GET /api/v2/situations (list)", () => {
  it("withholds CFB market rows with an unreadable code; delivers readable CFB markets and every other league", async () => {
    const ids = await listedSituationIds();
    for (const hidden of [SIT.henRed, SIT.ohioBis, SIT.noName, SIT.noGame, SIT.goodWithStrayRed, SIT.ilst]) {
      expect(ids, hidden).not.toContain(hidden);
    }
    for (const shown of [SIT.good, SIT.nfl, SIT.nba, SIT.mlb]) expect(ids, shown).toContain(shown);
  });

  it("other CFB situation types are untouched (an injury on the HEN_RED game is delivered)", async () => {
    expect(await listedSituationIds()).toContain(SIT.cfbInjuryOnHenRed);
  });

  it("the league-filtered CFB board shape withholds the same rows", async () => {
    const ids = await listedSituationIds("league=CFB&limit=100&orderBy=operational_visibility_score");
    expect(ids).toContain(SIT.good);
    expect(ids).not.toContain(SIT.henRed);
    expect(ids).not.toContain(SIT.ohioBis);
  });

  it("CFB_HIDE_UNREADABLE_CODES=off delivers everything as before (read per call)", () => {
    process.env.CFB_HIDE_UNREADABLE_CODES = "off";
    const off = api.listCanonicalSituationApiResponses({ limit: 250 }).map((s) => s.id);
    for (const id of Object.values(SIT)) expect(off, id).toContain(id);
    delete process.env.CFB_HIDE_UNREADABLE_CODES;
    const on = api.listCanonicalSituationApiResponses({ limit: 250 }).map((s) => s.id);
    expect(on).not.toContain(SIT.henRed);
  });

  it("story by id is unchanged: an old junk row still opens by direct link, with its stored teams", async () => {
    const res = await fetch(`${base}/api/v2/situations/${SIT.henRed}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(SIT.henRed);
    expect(body.teams).toEqual(["HEN", "RED"]);
  });

  it("a delivered row is byte-identical to its kill-switch-off form (teams, replayHash, every field)", () => {
    const on = api.listCanonicalSituationApiResponses({ limit: 250 }).find((s) => s.id === SIT.good);
    process.env.CFB_HIDE_UNREADABLE_CODES = "off";
    const off = api.listCanonicalSituationApiResponses({ limit: 250 }).find((s) => s.id === SIT.good);
    expect(on).toBeDefined();
    expect(on).toEqual(off);
  });
});

describe("GET /api/v2/signals", () => {
  it("withholds CFB line moves with an unreadable code; delivers readable CFB moves and every other league", async () => {
    const ids = await listedSignalIds();
    for (const hidden of ["lm_hen_red", "lm_ohio_bis", "lm_no_name", "lm_no_game", "lm_ilst"]) expect(ids, hidden).not.toContain(hidden);
    for (const shown of ["lm_good", "lm_nfl", "lm_nba", "lm_mlb"]) expect(ids, shown).toContain(shown);
  });

  it("other CFB signal types are untouched (an injury update on the HEN_RED game is delivered)", async () => {
    expect(await listedSignalIds()).toContain("inj_hen_red");
  });

  it("the CFB league feed withholds the same rows", async () => {
    const ids = await listedSignalIds("league=CFB&limit=200");
    expect(ids).toContain("lm_good");
    expect(ids).not.toContain("lm_hen_red");
  });

  it("CFB_HIDE_UNREADABLE_CODES=off delivers everything as before (read per call)", async () => {
    process.env.CFB_HIDE_UNREADABLE_CODES = "off";
    const off = await listedSignalIds();
    for (const id of ["lm_hen_red", "lm_ohio_bis", "lm_no_name", "lm_no_game", "lm_ilst"]) expect(off, id).toContain(id);
    delete process.env.CFB_HIDE_UNREADABLE_CODES;
    expect(await listedSignalIds()).not.toContain("lm_hen_red");
  });

  it("signal by id is unchanged", async () => {
    const res = await fetch(`${base}/api/v2/signals/lm_hen_red`);
    expect(res.status).toBe(200);
    expect((await res.json()).matchup).toBe("HEN @ RED");
  });
});

describe("delivery never writes", () => {
  it("stored rows are byte-identical after every GET", async () => {
    const before = storedState();
    await listedSituationIds();
    await listedSituationIds("league=CFB&limit=100&orderBy=operational_visibility_score");
    await listedSignalIds();
    await listedSignalIds("league=CFB&limit=200");
    await fetch(`${base}/api/v2/situations/${SIT.henRed}`);
    await fetch(`${base}/api/v2/signals/lm_hen_red`);
    expect(storedState()).toBe(before);
  });
});
