import { describe, expect, it, beforeAll, beforeEach, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * distinctRealSources on the situation payload: distinct source_ids over the
 * situation's events, leaving out the engine's own snapshot_created events.
 *
 * sourceCount counts every event's source_id, and the engine writes a
 * snapshot_created event under "canonical_situation_engine" for every piece of
 * evidence, so a story from one feed reads sourceCount 2. On prod (2026-11-29)
 * 31 of the 35 cards printing "Consensus forming" had one real source.
 *
 * Driven through the real processor and engine, so the snapshot events are the
 * ones the engine actually writes, not hand-built fixtures.
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "es-real-sources-"));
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
    id: `raw-real-src-${seq}`,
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


function ingestFrom(sourceId: string): void {
  ingest(raw({ source_id: sourceId, team: "BAL", event_type: "transaction" },
    { headline: "Ravens Finalize Trade for Jacoby Brissett" }));
}

async function onlySituation() {
  const api = await import("../situations-api");
  api.resetSituationsApiBuildCaches();
  const all = api.listCanonicalSituationApiResponses({ limit: 50 });
  expect(all).toHaveLength(1);
  return all[0];
}

function eventSources(): Array<{ kind: string; source_id: string }> {
  return store.getPipelineDb().prepare("SELECT kind, source_id FROM situation_events ORDER BY rowid").all() as any;
}

describe("distinctRealSources", () => {
  it("one feed: sourceCount reads 2 (feed + engine), distinctRealSources reads 1", async () => {
    ingestFrom("rss_ravens_official");
    ingestFrom("rss_ravens_official"); // the same feed again is still one source
    // Non-vacuity for the exclusion: the engine's snapshot events really are in
    // the log, under their own source_id, so there is something to exclude.
    const snapshots = eventSources().filter((e) => e.kind === "snapshot_created");
    expect(snapshots.length).toBeGreaterThan(0);
    expect(new Set(snapshots.map((e) => e.source_id))).toEqual(new Set(["canonical_situation_engine"]));

    const situation = await onlySituation();
    expect(situation.sourceCount).toBe(2);
    expect(situation.distinctRealSources).toBe(1);
  });

  it("two feeds: distinctRealSources reads 2, and sourceCount is unchanged (3)", async () => {
    ingestFrom("rss_ravens_official");
    ingestFrom("rss_espn_nfl_rss");
    const situation = await onlySituation();
    expect(situation.sourceCount).toBe(3);
    expect(situation.distinctRealSources).toBe(2);
  });
});
