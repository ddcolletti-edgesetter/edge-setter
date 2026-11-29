import { describe, expect, it, beforeAll, beforeEach, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * An event with no team and no player must not found or join a canonical
 * situation.
 *
 * Its situation id hashes only (sport, league, type, fingerprint), so before
 * this gate every keyless event of a type shared one bucket. On prod that is 12
 * situations: sit_cec5ec1b ("roster transaction", 430 pieces of evidence across
 * unrelated teams) and sit_570483e7 ("injury injury_update Questionable") among
 * them. Each such join is new evidence, so the bucket's lifecycle escalates on
 * stories it has nothing to do with. (It does not earn a public confirmation:
 * those need a fuzzy match, and a keyless event only ever joins through the
 * shared id.)
 *
 * The tests drive the real processor entry point (processCanonicalSituationSafe)
 * against a throwaway pipeline DB, so they exercise normalization, the gate and
 * the engine together.
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "es-keyless-gate-"));
process.env.PIPELINE_DATA_DIR = TMP_DIR;

vi.mock("../../storage", () => ({
  markBackfillPhase: vi.fn(),
  getBackfillPhase: vi.fn(),
  getAllBackfillProgress: vi.fn(() => []),
  resetBackfillPhases: vi.fn(),
  storage: { recordSignalStateTransition: vi.fn() },
}));

const sourceScorerOnOutcome = vi.fn(async () => undefined);
vi.mock("../../agents", () => ({ sourceScorerOnOutcome: (...args: unknown[]) => sourceScorerOnOutcome(...(args as [])) }));

type ProcessorMod = typeof import("../processor");
type AdapterMod = typeof import("../situations-adapter");
type EngineMod = typeof import("../situations-engine");
type StoreMod = typeof import("../store");
type SituationsStoreMod = typeof import("../situations-store");
type Types = typeof import("../types");

let processor: ProcessorMod;
let adapter: AdapterMod;
let engine: EngineMod;
let store: StoreMod;
let situationsStore: SituationsStoreMod;

const RECEIVED_AT = "2026-11-28T16:12:00.000Z";
let seq = 0;

function raw(overrides: Partial<Types["RawEvent"]> = {}, payload: Record<string, unknown> = {}): Types["RawEvent"] {
  seq += 1;
  return {
    id: `raw-keyless-${seq}`,
    source_id: "rss_espn_nfl_rss",
    source_type: "rss",
    league: "NFL",
    game_id: null,
    team: null,
    player: null,
    event_type: "transaction",
    payload: { headline: "Roster moves", ...payload },
    processed: false,
    processed_at: null,
    created_at: new Date(Date.parse(RECEIVED_AT) + seq * 60_000).toISOString(),
    received_at: new Date(Date.parse(RECEIVED_AT) + seq * 60_000).toISOString(),
    ...overrides,
  } as Types["RawEvent"];
}

function signalFor(event: Types["RawEvent"]): Types["LiveSignal"] {
  return {
    id: `sig-${event.id}`,
    headline: String((event.payload as any).headline ?? ""),
    body: "",
    matchup: null,
    line_movement: null,
    confidence: 70,
    sources: [],
    source_count: 1,
    verdict: "review",
    confirmation_strength: "Developing",
  } as unknown as Types["LiveSignal"];
}

function ingest(event: Types["RawEvent"]): void {
  processor.processCanonicalSituationSafe(event, signalFor(event), 0);
}

function count(table: string): number {
  return (store.getPipelineDb().prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n;
}

function situationRows(): Array<{ situation_id: string; teams_json: string; players_json: string }> {
  return store.getPipelineDb().prepare("SELECT situation_id, teams_json, players_json FROM situations").all() as any;
}

beforeAll(async () => {
  store = await import("../store");
  situationsStore = await import("../situations-store");
  adapter = await import("../situations-adapter");
  engine = await import("../situations-engine");
  processor = await import("../processor");
});

beforeEach(() => {
  const db = store.getPipelineDb();
  situationsStore.ensureSituationSchema(db);
  // The situation tables are append-only by trigger; this throwaway DB drops the
  // guards so each test starts empty. A failed DELETE fails the test.
  const guards = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE '%_no_delete'").all() as Array<{ name: string }>;
  for (const { name } of guards) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
  for (const table of ["situations", "situation_events", "situation_snapshots", "situation_confidence_history",
    "situation_state_history", "situation_public_confirmations"]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  sourceScorerOnOutcome.mockClear();
});

afterAll(() => {
  try { store.getPipelineDb().close(); } catch { /* already closed */ }
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* best effort */ }
});

describe("isKeylessSituationEvent", () => {
  it("is true only when both teams and players normalize to nothing", () => {
    expect(adapter.isKeylessSituationEvent({ teams: [], players: [] })).toBe(true);
    expect(adapter.isKeylessSituationEvent({ teams: ["  "], players: [""] })).toBe(true);
    expect(adapter.isKeylessSituationEvent({ teams: ["BAL"], players: [] })).toBe(false);
    expect(adapter.isKeylessSituationEvent({ teams: [], players: ["Jacoby Brissett"] })).toBe(false);
  });
});

describe("processCanonicalSituationSafe keyless gate", () => {
  it("a keyless event founds no situation and writes no situation rows", () => {
    ingest(raw());

    expect(count("situations")).toBe(0);
    expect(count("situation_events")).toBe(0);
    expect(count("situation_snapshots")).toBe(0);
    // The signal side is untouched: the source rescore still runs.
    expect(sourceScorerOnOutcome).toHaveBeenCalledTimes(1);
  });

  it("keyless events from unrelated feeds do not pile into one shared bucket", () => {
    for (const source of ["rss_ravens_official", "rss_chiefs_official", "rss_espn_nfl_rss"]) {
      ingest(raw({ source_id: source }));
    }
    expect(count("situations")).toBe(0);
  });

  it("a keyless item cannot join a keyless bucket left over from before the gate", () => {
    // A bucket as prod has 12 of, founded before this change.
    const founding = raw({ source_id: "x_some_reporter", source_type: "x" });
    const normalized = adapter.rawEventToNormalizedEvent(founding, signalFor(founding));
    const bucket = engine.evolveCanonicalSituation({
      event: normalized,
      confidence_input: adapter.confidenceInputFromRawEvent(founding, signalFor(founding), 0),
    }).situation;
    const before = situationsStore.summarizeSituationEvidence(bucket.situation_id).evidenceCount;
    const rowsBefore = count("situation_events");

    // Same fingerprint, a different feed: before the gate this hashed to the
    // bucket's id and was appended to it as new evidence.
    ingest(raw({ source_id: "rss_ravens_official" }));

    expect(count("situation_events")).toBe(rowsBefore);
    expect(situationsStore.summarizeSituationEvidence(bucket.situation_id).evidenceCount).toBe(before);
  });

  // Non-vacuity: the same harness DOES write situations when the event has a key,
  // so the zero counts above come from the gate, not from a harness that never writes.
  it("a team-only event still founds a situation", () => {
    ingest(raw({ team: "BAL" }, { headline: "Ravens Finalize Trade for Jacoby Brissett" }));
    const rows = situationRows();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].teams_json)).toEqual(["BAL"]);
    expect(count("situation_events")).toBeGreaterThan(0);
  });

  it("a player-only event still founds a situation", () => {
    ingest(raw({ player: "Jacoby Brissett" }));
    const rows = situationRows();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].players_json)).toEqual(["Jacoby Brissett"]);
  });

  it("an event keyed only by the gazetteer player_candidate still founds a situation", () => {
    ingest(raw({ player_candidate: "Jacoby Brissett" } as any));
    expect(situationRows()).toHaveLength(1);
  });
});
