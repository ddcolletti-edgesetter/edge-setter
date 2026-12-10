// @vitest-environment node
import { describe, expect, it, beforeAll, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { EPISODE_GAP_MS, currentEpisodeStartMs, splitSituationEpisode } from "../situation-episode";
import { canonicalVerifiedIsBacked, printedReportCount } from "../../../client/src/lib/reportCount";
import { boardSituationQualifiesToLead } from "../../../client/src/lib/leadEligibility";

/**
 * Read-time "current episode": a situation's counts read only the latest run
 * of evidence with no gap over 72h.
 *
 * The id hash has no time in it, so a team-only story that fails matching
 * (it can score at most ~0.46 against the 0.62 bar) gets the id of an old
 * situation and INSERT OR IGNORE folds it in. On prod 2026-12-09 "DEN
 * operator_note" held 141 rows, 128 of them joined that way, and three insiders
 * from three different weeks read as three corroborating sources.
 *
 * Real DB and the real engine (processCanonicalSituationSafe), so the fold-in
 * here is the real id collision, not a fixture.
 *
 * Since the miss-path episode resolver (situations-engine.ts), the engine no
 * longer folds a missed event into a row more than 72h away; it mints an
 * episode row instead. Prod still holds rows folded before it, and this view is
 * what reads them, so these fixtures are built the legacy way: ingest() runs
 * with SITUATION_EPISODE_IDS=off, the kill switch that restores the old ids.
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "es-sit-episode-"));
process.env.PIPELINE_DATA_DIR = TMP_DIR;

vi.mock("../../storage", () => ({
  markBackfillPhase: vi.fn(),
  getBackfillPhase: vi.fn(),
  getAllBackfillProgress: vi.fn(() => []),
  resetBackfillPhases: vi.fn(),
  storage: { recordSignalStateTransition: vi.fn() },
}));
vi.mock("../../agents", () => ({ sourceScorerOnOutcome: vi.fn(async () => undefined) }));

type Types = typeof import("../types");
let store: typeof import("../store");
let processor: typeof import("../processor");
let api: typeof import("../situations-api");
let situationsStore: typeof import("../situations-store");
let publicConfirmation: typeof import("../public-confirmation");

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const NOW = Date.now();

/** A team-only insider post about one team: identical fingerprint, so one situation id. */
function insider(id: string, team: string, handle: string, name: string, at: number, tier = "tier1"): Types["RawEvent"] {
  const iso = new Date(at).toISOString();
  return {
    id,
    source_id: `x_${handle.toLowerCase()}`,
    source_type: "x",
    league: "NFL",
    game_id: null,
    team,
    player: null,
    event_type: "coaching_change",
    payload: {
      headline: `${team} coaching staff change`,
      author: name,
      author_handle: handle,
      source_tier: tier,
      published_at: iso,
      source_types: ["x", "social"],
      source_labels: [`${name} (@${handle})`],
      sources: [{ id: `x_${handle.toLowerCase()}`, name, type: "social" }],
    },
    processed: false,
    processed_at: null,
    created_at: iso,
    received_at: iso,
  } as Types["RawEvent"];
}

function signalFor(raw: Types["RawEvent"]): Types["LiveSignal"] {
  return {
    id: `sig-${raw.id}`,
    headline: String((raw.payload as any).headline ?? ""),
    body: "",
    matchup: null,
    line_movement: null,
    confidence: 80,
    sources: (raw.payload as any).sources ?? [],
    source_count: 1,
    verdict: "likely",
    confirmation_strength: "Corroborated",
  } as unknown as Types["LiveSignal"];
}

/** Ingest the legacy way (time-free id, so a missed event folds in), as prod's pre-resolver rows were built. */
function ingest(raws: Types["RawEvent"][], episodeIds: "off" | "on" = "off"): void {
  const previous = process.env.SITUATION_EPISODE_IDS;
  if (episodeIds === "off") process.env.SITUATION_EPISODE_IDS = "off";
  else delete process.env.SITUATION_EPISODE_IDS;
  try {
    for (const raw of raws) {
      store.insertRawEvent?.(raw);
      processor.processCanonicalSituationSafe(raw, signalFor(raw), 0);
    }
  } finally {
    if (previous === undefined) delete process.env.SITUATION_EPISODE_IDS;
    else process.env.SITUATION_EPISODE_IDS = previous;
  }
}

function situationIdsFor(team: string): string[] {
  return (store.getPipelineDb()
    .prepare("SELECT situation_id FROM situations WHERE teams_json LIKE ?")
    .all(`%"${team}"%`) as { situation_id: string }[]).map((row) => row.situation_id);
}

function boardRow(situation: any) {
  return { kind: "canonical", canonicalSituation: situation, distinctRealSources: situation.distinctRealSources } as any;
}

beforeAll(async () => {
  store = await import("../store");
  processor = await import("../processor");
  api = await import("../situations-api");
  situationsStore = await import("../situations-store");
  publicConfirmation = await import("../public-confirmation");

  // DEN: three different insiders, three different weeks.
  ingest([
    insider("raw-den-1", "DEN", "RapSheet", "Ian Rapoport", NOW - 15 * DAY),
    insider("raw-den-2", "DEN", "AdamSchefter", "Adam Schefter", NOW - 8 * DAY),
    insider("raw-den-3", "DEN", "AlbertBreer", "Albert Breer", NOW - 1 * HOUR),
  ]);
  // KC: the same three insiders inside 72h.
  ingest([
    insider("raw-kc-1", "KC", "RapSheet", "Ian Rapoport", NOW - 50 * HOUR),
    insider("raw-kc-2", "KC", "AdamSchefter", "Adam Schefter", NOW - 20 * HOUR),
    insider("raw-kc-3", "KC", "AlbertBreer", "Albert Breer", NOW - 1 * HOUR),
  ]);
}, 60_000);

afterAll(() => {
  try { store.getPipelineDb().close(); } catch { /* already closed */ }
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* best effort */ }
});

describe("splitSituationEpisode (pure)", () => {
  const ev = (kind: string, raw: string | null, observedMs: number, recordedMs = observedMs) => ({
    kind, raw_event_id: raw, observed_at: new Date(observedMs).toISOString(), recorded_at: new Date(recordedMs).toISOString(),
  });

  it("walks back from the newest evidence until a gap over 72h", () => {
    expect(currentEpisodeStartMs([0, 10 * DAY, 10 * DAY + 70 * HOUR])).toBe(10 * DAY);
    expect(currentEpisodeStartMs([0, 72 * HOUR])).toBe(0); // exactly 72h is not a gap
    expect(currentEpisodeStartMs([0, 72 * HOUR + 1])).toBe(72 * HOUR + 1);
    expect(currentEpisodeStartMs([])).toBeNull();
    expect(EPISODE_GAP_MS).toBe(72 * HOUR);
  });

  it("engine rows follow their raw event; rows with no raw event follow their recorded time", () => {
    const events = [
      ev("situation_created", "r1", 0),
      ev("snapshot_created", null, 0),
      ev("state_changed", "r1", 0),
      ev("situation_matched", "r2", 10 * DAY),
      ev("snapshot_created", null, 10 * DAY),
      ev("confidence_changed", "r2", 10 * DAY),
    ];
    const split = splitSituationEpisode(events);
    expect(split.current.map((e) => `${e.kind}:${e.raw_event_id}`)).toEqual([
      "situation_matched:r2", "snapshot_created:null", "confidence_changed:r2",
    ]);
    expect(split.earlier).toHaveLength(3);
    expect(split.founding?.raw_event_id).toBe("r2");
    expect(split.startedAt).toBe(new Date(10 * DAY).toISOString());
  });

  it("no timed evidence: everything is current", () => {
    const split = splitSituationEpisode([ev("snapshot_created", null, 0)]);
    expect(split.current).toHaveLength(1);
    expect(split.startedAt).toBeNull();
  });
});

describe("a bucket folded across weeks reads its current episode only", () => {
  it("the engine folded the three DEN posts into one situation (the id collision)", () => {
    expect(situationIdsFor("DEN")).toHaveLength(1);
    expect(situationIdsFor("KC")).toHaveLength(1);
  });

  it("3 insiders in 3 different weeks: 1 source, earlier reports kept, no Verified", () => {
    const [id] = situationIdsFor("DEN");
    const [situation] = api.getCanonicalSituationApiResponse(id);
    expect(situation.distinctRealSources).toBe(1);
    expect(situation.sourceTrail.map((entry) => entry.source_id)).toEqual(["x_albertbreer"]);
    expect(situation.earlierSourceTrail.map((entry) => entry.source_id).sort()).toEqual(["x_adamschefter", "x_rapsheet"]);
    expect(Date.parse(situation.episodeStartedAt!)).toBe(NOW - HOUR);
    // "Posted" is the current episode's post, not the one from two weeks ago.
    expect(situation.source_published_at).toBe(new Date(NOW - HOUR).toISOString());

    const client = situation as any;
    expect(printedReportCount({ ...client, kind: "canonical" })).toBe(1);
    expect(canonicalVerifiedIsBacked(client)).toBe(false);
    // Engine: the lifecycle input counts one source, so it cannot reach "confirmed" (needs 3).
    expect(situationsStore.summarizeSituationEvidence(id).distinctSourceCount).toBe(1);
    expect(situation.lifecycleState).not.toBe("confirmed");
    // Lead check: it no longer qualifies as corroborated (2+ sources). It still
    // qualifies on the separate single-report rule (#151: one non-odds report
    // may lead). That rule is not changed here.
    expect(boardSituationQualifiesToLead(boardRow({ ...client, distinctRealSources: 2 }))).toBe(true);
    expect(boardSituationQualifiesToLead(boardRow(client))).toBe(true);
  });

  it("with episode ids on (the default) the same three weeks land in three rows instead", () => {
    ingest([
      insider("raw-sea-1", "SEA", "RapSheet", "Ian Rapoport", NOW - 15 * DAY),
      insider("raw-sea-2", "SEA", "AdamSchefter", "Adam Schefter", NOW - 8 * DAY),
      insider("raw-sea-3", "SEA", "AlbertBreer", "Albert Breer", NOW - 1 * HOUR),
    ], "on");
    expect(situationIdsFor("SEA")).toHaveLength(3);
  });

  it("3 insiders within 72h still get 3 sources", () => {
    const [id] = situationIdsFor("KC");
    const [situation] = api.getCanonicalSituationApiResponse(id);
    expect(situation.distinctRealSources).toBe(3);
    expect(situation.earlierSourceTrail).toEqual([]);
    expect(Date.parse(situation.episodeStartedAt!)).toBe(NOW - 50 * HOUR);
    expect(canonicalVerifiedIsBacked(situation as any)).toBe(true);
    expect(situationsStore.summarizeSituationEvidence(id).distinctSourceCount).toBe(3);
  });
});

describe("public confirmation: founding event = first event of the current episode", () => {
  it("a wire report that founded an earlier episode does not block confirming the current one", () => {
    // LV week 1: Schefter (a wire) founds the situation. Week 3: a tier2 beat
    // reporter starts a new episode; 2h later Rapoport (a wire) confirms it.
    const beat = insider("raw-lv-2", "LV", "BeatWriterLV", "LV Beat Writer", NOW - 5 * HOUR, "tier2");
    const wire = insider("raw-lv-3", "LV", "RapSheet", "Ian Rapoport", NOW - 3 * HOUR);
    ingest([insider("raw-lv-1", "LV", "AdamSchefter", "Adam Schefter", NOW - 20 * DAY), beat, wire]);
    const [id] = situationIdsFor("LV");
    const situation = situationsStore.getCanonicalSituationRecord(id)!;

    const recorded = publicConfirmation.maybeRecordPublicConfirmation(wire, { matched: true, situation });
    expect(recorded?.source_name).toMatch(/Ian Rapoport/);
    // Lead is measured from the current episode's first sighting, not 20 days.
    expect(recorded?.detection_lead_minutes).toBe(120);
  });

  it("a wire report that opens a new episode is the detection, not a confirmation", () => {
    const wire = insider("raw-nyj-2", "NYJ", "AdamSchefter", "Adam Schefter", NOW - 2 * HOUR);
    ingest([insider("raw-nyj-1", "NYJ", "BeatWriterNYJ", "NYJ Beat Writer", NOW - 30 * DAY, "tier2"), wire]);
    const [id] = situationIdsFor("NYJ");
    const situation = situationsStore.getCanonicalSituationRecord(id)!;
    expect(publicConfirmation.maybeRecordPublicConfirmation(wire, { matched: true, situation })).toBeNull();
  });
});
