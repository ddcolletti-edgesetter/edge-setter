import { describe, expect, it, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * The lifecycle "official" state is earned only by a real official source
 * (team/league feed, "... Official"). A tier1 wire report (Schefter,
 * Rapoport, ...) matched by matchConfirmationSource as reason "tier1_wire" is a
 * public pickup: it takes the normal evidence path and still records
 * publicConfirmation exactly as before. LIFECYCLE_WIRE_OFFICIAL=on restores the
 * old behavior (any match → official).
 *
 * Drives the real processor entry point against a throwaway pipeline DB.
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "es-official-lifecycle-"));
process.env.PIPELINE_DATA_DIR = TMP_DIR;

vi.mock("../../storage", () => ({
  markBackfillPhase: vi.fn(),
  getBackfillPhase: vi.fn(),
  getAllBackfillProgress: vi.fn(() => []),
  resetBackfillPhases: vi.fn(),
  storage: { recordSignalStateTransition: vi.fn() },
}));
vi.mock("../../agents", () => ({ sourceScorerOnOutcome: vi.fn(async () => undefined) }));

type ProcessorMod = typeof import("../processor");
type PubConfMod = typeof import("../public-confirmation");
type StoreMod = typeof import("../store");
type SituationsStoreMod = typeof import("../situations-store");
type Types = typeof import("../types");

let processor: ProcessorMod;
let pubconf: PubConfMod;
let store: StoreMod;
let situationsStore: SituationsStoreMod;

const T0 = Date.parse("2026-12-08T16:00:00.000Z");
let seq = 0;

const HEADLINE = "Chiefs QB Patrick Mahomes ruled out Sunday with an ankle injury";

function raw(sourceId: string, payload: Record<string, unknown>, sourceType = "x"): Types["RawEvent"] {
  seq += 1;
  const at = new Date(T0 + seq * 10 * 60_000).toISOString();
  return {
    id: `raw-offlife-${seq}`,
    source_id: sourceId,
    source_type: sourceType,
    league: "NFL",
    game_id: null,
    team: "KC",
    player: "Patrick Mahomes",
    event_type: "injury",
    payload: { headline: HEADLINE, published_at: at, ...payload },
    processed: false,
    processed_at: null,
    created_at: at,
    received_at: at,
  } as Types["RawEvent"];
}

function signalFor(event: Types["RawEvent"]): Types["LiveSignal"] {
  return {
    id: `sig-${event.id}`,
    headline: HEADLINE,
    body: "",
    matchup: null,
    line_movement: null,
    confidence: 60,
    sources: [],
    source_count: 1,
    verdict: "review",
    confirmation_strength: "Developing",
  } as unknown as Types["LiveSignal"];
}

const BEAT_WRITER = () => raw("x_kc_beat", {
  author: "Some Beat Writer",
  source_tier: "tier2",
  source_types: ["x", "social"],
  sources: [{ id: "x_kc_beat", name: "Some Beat Writer (@kcbeat)", type: "social" }],
});
const SCHEFTER = () => raw("x_adamschefter", {
  author: "Adam Schefter",
  source_tier: "tier1",
  source_types: ["x", "social"],
  sources: [{ id: "x_adamschefter", name: "Adam Schefter (@AdamSchefter)", type: "social" }],
});
const CHIEFS_OFFICIAL = () => raw("x_chiefs", {
  author: "Kansas City Chiefs Official",
  source_types: ["team_official"],
  sources: [{ id: "x_chiefs", name: "Kansas City Chiefs Official", type: "team_official" }],
});
const ESPN_RSS = () => raw("rss_espn_nfl_rss", {
  rss_feed: "espn_nfl_rss",
  source_labels: ["ESPN NFL"],
  sources: [{ id: "rss_espn_nfl_rss", name: "ESPN NFL", type: "rss" }],
}, "rss");
const ESPN_API = () => raw("espn_nfl_injuries", {
  source_types: ["sports_api"],
  sources: [{ id: "espn_nfl_injuries", name: "ESPN NFL", type: "sports_api" }],
}, "sports_api");

function ingest(event: Types["RawEvent"]): void {
  processor.processCanonicalSituationSafe(event, signalFor(event), 0);
}

function onlySituationId(): string {
  const rows = store.getPipelineDb().prepare("SELECT situation_id FROM situations").all() as Array<{ situation_id: string }>;
  expect(rows).toHaveLength(1);
  return rows[0].situation_id;
}

function stateHistory(situationId: string): Array<{ new_state: string; trigger: string }> {
  const rows = store.getPipelineDb().prepare(
    "SELECT new_state, metadata_json FROM situation_state_history WHERE situation_id = ? ORDER BY created_at ASC, history_id ASC",
  ).all(situationId) as Array<{ new_state: string; metadata_json: string }>;
  return rows.map((r) => ({ new_state: r.new_state, trigger: JSON.parse(r.metadata_json).trigger }));
}

function publicConfirmation(situationId: string): { source_name: string; confirmation_reason: string } | undefined {
  return store.getPipelineDb().prepare(
    "SELECT source_name, confirmation_reason FROM situation_public_confirmations WHERE situation_id = ?",
  ).get(situationId) as any;
}

beforeAll(async () => {
  store = await import("../store");
  situationsStore = await import("../situations-store");
  pubconf = await import("../public-confirmation");
  processor = await import("../processor");
});

beforeEach(() => {
  delete process.env.LIFECYCLE_WIRE_OFFICIAL;
  const db = store.getPipelineDb();
  situationsStore.ensureSituationSchema(db);
  const guards = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE '%_no_delete'").all() as Array<{ name: string }>;
  for (const { name } of guards) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
  for (const table of ["situations", "situation_events", "situation_snapshots", "situation_confidence_history",
    "situation_state_history", "situation_public_confirmations"]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
});

afterEach(() => {
  delete process.env.LIFECYCLE_WIRE_OFFICIAL;
});

afterAll(() => {
  try { store.getPipelineDb().close(); } catch { /* already closed */ }
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* best effort */ }
});

describe("officialLifecycleTrigger", () => {
  it("official → official_confirmation; tier1_wire → none; no match → none", () => {
    expect(processor.officialLifecycleTrigger({ name: "Chiefs Official", reason: "official" })).toBe("official_confirmation");
    expect(processor.officialLifecycleTrigger({ name: "Adam Schefter", reason: "tier1_wire" })).toBeUndefined();
    expect(processor.officialLifecycleTrigger(null)).toBeUndefined();
  });

  it("LIFECYCLE_WIRE_OFFICIAL=on restores the wire trigger; read per call", () => {
    process.env.LIFECYCLE_WIRE_OFFICIAL = "on";
    expect(processor.officialLifecycleTrigger({ name: "Adam Schefter", reason: "tier1_wire" })).toBe("official_confirmation");
    process.env.LIFECYCLE_WIRE_OFFICIAL = "off";
    expect(processor.officialLifecycleTrigger({ name: "Adam Schefter", reason: "tier1_wire" })).toBeUndefined();
  });
});

describe("matched situation: lifecycle official only from a real official source", () => {
  it("a tier1 wire event does not reach official, and records publicConfirmation as before", () => {
    ingest(BEAT_WRITER());
    const id = onlySituationId();
    ingest(SCHEFTER());

    expect(onlySituationId()).toBe(id); // the wire joined the existing situation
    const history = stateHistory(id);
    expect(history).toHaveLength(2);
    expect(history[1].trigger).toBe("evidence_added");
    expect(history.map((h) => h.new_state)).not.toContain("official");

    const pc = publicConfirmation(id);
    expect(pc?.source_name).toBe("Adam Schefter");
    expect(pc?.confirmation_reason).toBe("tier1_wire");
  });

  it("a real team-official event still reaches official", () => {
    ingest(BEAT_WRITER());
    const id = onlySituationId();
    ingest(CHIEFS_OFFICIAL());

    const history = stateHistory(id);
    expect(history[1]).toEqual({ new_state: "official", trigger: "official_confirmation" });
    expect(publicConfirmation(id)?.confirmation_reason).toBe("official");
  });

  it("ESPN own-feed events (RSS and sports_api) are no match: no official, no publicConfirmation", () => {
    expect(pubconf.matchConfirmationSource(ESPN_RSS())).toBeNull();
    expect(pubconf.matchConfirmationSource(ESPN_API())).toBeNull();

    ingest(BEAT_WRITER());
    const id = onlySituationId();
    ingest(ESPN_RSS());
    ingest(ESPN_API());

    const history = stateHistory(id);
    expect(history).toHaveLength(3);
    expect(history.map((h) => h.new_state)).not.toContain("official");
    expect(history.slice(1).map((h) => h.trigger)).toEqual(["evidence_added", "evidence_added"]);
    expect(publicConfirmation(id)).toBeUndefined();
  });

  it("kill switch on: the wire event drives the situation to official (old behavior)", () => {
    process.env.LIFECYCLE_WIRE_OFFICIAL = "on";
    ingest(BEAT_WRITER());
    const id = onlySituationId();
    ingest(SCHEFTER());

    const history = stateHistory(id);
    expect(history[1]).toEqual({ new_state: "official", trigger: "official_confirmation" });
    expect(publicConfirmation(id)?.source_name).toBe("Adam Schefter");
  });
});
