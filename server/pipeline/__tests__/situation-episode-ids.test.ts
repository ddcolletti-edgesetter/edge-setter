import { describe, expect, it, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * A new event that misses matching no longer folds into an old row of the same
 * identity. The base id has no time in it, so before this a missed event with a
 * known identity landed on that identity's row however old it was (INSERT OR
 * IGNORE). The engine now resolves the id on the miss path: the family row
 * (same canonical_hash) with evidence nearest the event is reused within the
 * episode gap; beyond it, a new episode id is minted.
 *
 * matchSituation is forced to miss in the engine tests below, so every event
 * goes through the resolver and the ids are the resolver's decision, not a
 * fuzzy match's. The match path itself is out of scope and untouched.
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "es-episode-ids-"));
process.env.PIPELINE_DATA_DIR = TMP_DIR;

const matching = vi.hoisted(() => ({ forceMiss: true, forceMatchFirst: false }));
vi.mock("../situations-matching", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../situations-matching")>();
  return {
    ...actual,
    matchSituation: (...args: Parameters<typeof actual.matchSituation>) => {
      if (matching.forceMatchFirst && args[1].length > 0) {
        return { matched_situation: args[1][0], match_confidence: 0.79, reasoning_breakdown: [] };
      }
      return matching.forceMiss
        ? { matched_situation: null, match_confidence: 0, reasoning_breakdown: [] }
        : actual.matchSituation(...args);
    },
  };
});

type EngineMod = typeof import("../situations-engine");
type StoreMod = typeof import("../store");
type SituationsStoreMod = typeof import("../situations-store");
type HashMod = typeof import("../situations-hash");
type EpisodeMod = typeof import("../situation-episode");
type ConfirmationMod = typeof import("../public-confirmation");
type Contract = typeof import("../situations-contract");

let engine: EngineMod;
let store: StoreMod;
let situationsStore: SituationsStoreMod;
let hash: HashMod;
let episode: EpisodeMod;
let confirmation: ConfirmationMod;

const T0 = Date.parse("2026-11-01T12:00:00.000Z");
const H = 3_600_000;
const GAP = 72 * H;
const iso = (ms: number) => new Date(ms).toISOString();

const IDENTITY = {
  sport: "football" as const,
  league: "NFL" as const,
  teams: ["DEN"],
  players: [] as string[],
  situation_type: "operator_note" as const,
  semantic_fingerprint: "operator_note coaching_note DEN",
};

function event(id: string, occurredMs: number, overrides: Partial<Contract["NormalizedEvent"]> = {}): Contract["NormalizedEvent"] {
  return {
    normalized_event_id: `ne_${id}`,
    raw_event_id: `raw_${id}`,
    source_id: `src_${id}`,
    source_type: "scrape",
    sport: IDENTITY.sport,
    league: IDENTITY.league,
    game_id: null,
    teams: IDENTITY.teams,
    players: IDENTITY.players,
    event_type: "coaching_note" as Contract["NormalizedEvent"]["event_type"],
    situation_type: IDENTITY.situation_type,
    semantic_fingerprint: IDENTITY.semantic_fingerprint,
    occurred_at: iso(occurredMs),
    received_at: iso(occurredMs),
    summary: `Broncos note ${id}`,
    payload: {},
    ...overrides,
  };
}

function evolve(e: Contract["NormalizedEvent"]) {
  return engine.evolveCanonicalSituation({
    event: e,
    confidence_input: {
      source_reliability: 60,
      independent_confirmations: 0,
      market_alignment: 0,
      validator_agreement: 0,
      official_confirmation: 0,
      freshness: 80,
      contradiction_penalty: 0,
      computed_at: e.received_at,
      situation_type: e.situation_type,
    },
  });
}

function count(table: string): number {
  return (store.getPipelineDb().prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n;
}

const BASE_ID = () => hash.generateCanonicalSituationId(IDENTITY);
const BASE_HASH = () => hash.canonicalSituationFingerprint(IDENTITY);

beforeAll(async () => {
  store = await import("../store");
  situationsStore = await import("../situations-store");
  engine = await import("../situations-engine");
  hash = await import("../situations-hash");
  episode = await import("../situation-episode");
  confirmation = await import("../public-confirmation");
});

let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  const db = store.getPipelineDb();
  situationsStore.ensureSituationSchema(db);
  // The situation tables are append-only by trigger; this throwaway DB drops the
  // guards so each test starts empty.
  const guards = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE '%_no_delete'").all() as Array<{ name: string }>;
  for (const { name } of guards) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
  for (const table of ["situations", "situation_events", "situation_snapshots", "situation_confidence_history",
    "situation_state_history", "situation_public_confirmations"]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  matching.forceMiss = true;
  matching.forceMatchFirst = false;
  delete process.env.SITUATION_EPISODE_IDS;
  logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  logSpy.mockRestore();
  delete process.env.SITUATION_EPISODE_IDS;
});

afterAll(() => {
  try { store.getPipelineDb().close(); } catch { /* already closed */ }
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* best effort */ }
});

function mintedLines(): string[] {
  return logSpy.mock.calls.map((c) => String(c[0])).filter((line) => line.includes("episode_minted"));
}

describe("generateCanonicalSituationId golden ids (unchanged from main 5f119a0)", () => {
  it.each([
    [{ sport: "football", league: "NFL", teams: ["DEN"], players: [], situation_type: "operator_note", semantic_fingerprint: "operator_note coaching_note DEN" }, "sit_b09106f27e6d511ae4faa9e4"],
    [{ sport: "football", league: "NFL", teams: ["KC", "BUF"], players: ["Patrick Mahomes", "Josh Allen"], situation_type: "injury", semantic_fingerprint: "injury injury_update Questionable ankle" }, "sit_e950ff7f3eeb3bcef9eb739b"],
    // Reversed team and player order: same identity, same id.
    [{ sport: "football", league: "NFL", teams: ["BUF", "KC"], players: ["Josh Allen", "Patrick Mahomes"], situation_type: "injury", semantic_fingerprint: "injury injury_update Questionable ankle" }, "sit_e950ff7f3eeb3bcef9eb739b"],
    [{ sport: "basketball", league: "NBA", teams: ["LAL"], players: ["LeBron James"], situation_type: "lineup", semantic_fingerprint: "lineup Starting Lineup" }, "sit_fa0dab55cfec5232ee81772e"],
    [{ sport: "football", league: "CFB", teams: ["TTU"], players: ["Brendan Sorsby"], situation_type: "roster", semantic_fingerprint: "roster eligibility_ruling Brendan Sorsby TTU" }, "sit_099765b12a3a7eb40bb27a17"],
    [{ sport: "baseball", league: "MLB", teams: ["NYY"], players: ["Aaron Judge"], situation_type: "transaction", semantic_fingerprint: "transaction IL-10 placed" }, "sit_f2af0d80d821ca3cd840545b"],
  ] as const)("%# %o", (identity, expected) => {
    expect(hash.generateCanonicalSituationId(identity as any)).toBe(expected);
    expect(hash.canonicalSituationFingerprint(identity as any).slice(0, 24)).toBe(expected.slice(4));
  });

  it("canonical_hash fingerprint for DEN is unchanged in full", () => {
    expect(hash.canonicalSituationFingerprint(IDENTITY)).toBe("b09106f27e6d511ae4faa9e42827f0b3890178cbe185c5d7ea13a31ce9516c0e");
  });
});

describe("generateEpisodeSituationId", () => {
  it("is deterministic, differs from the base id, and depends on the founding event", () => {
    const a = hash.generateEpisodeSituationId(IDENTITY, "ne_x");
    expect(a).toBe(hash.generateEpisodeSituationId({ ...IDENTITY, teams: ["DEN"] }, "ne_x"));
    expect(a).toMatch(/^sit_[0-9a-f]{24}$/);
    expect(a).not.toBe(BASE_ID());
    expect(a).not.toBe(hash.generateEpisodeSituationId(IDENTITY, "ne_y"));
  });
});

describe("chooseEpisodeTarget", () => {
  const row = (id: string, created: string, ...ms: number[]) => ({ situation_id: id, created_at: created, evidence_ms: ms });

  it("picks the nearest row, not the latest", () => {
    const choice = episode.chooseEpisodeTarget([row("old", iso(T0), T0), row("new", iso(T0 + 200 * H), T0 + 200 * H)], T0 + 10 * H, GAP);
    expect(choice).toEqual({ reuse_id: "old", nearest_id: "old", distance_ms: 10 * H });
  });

  it("exactly the gap reuses; one ms over mints", () => {
    expect(episode.chooseEpisodeTarget([row("a", iso(T0), T0)], T0 + GAP, GAP).reuse_id).toBe("a");
    expect(episode.chooseEpisodeTarget([row("a", iso(T0), T0)], T0 + GAP + 1, GAP).reuse_id).toBeNull();
  });

  it("breaks distance ties by older created_at, then smaller id", () => {
    const t = T0 + 10 * H;
    expect(episode.chooseEpisodeTarget([row("b", iso(T0 + 1), t - H), row("z", iso(T0), t + H)], t, GAP).reuse_id).toBe("z");
    expect(episode.chooseEpisodeTarget([row("b", iso(T0), t - H), row("a", iso(T0), t + H)], t, GAP).reuse_id).toBe("a");
  });

  it("places a row with no timed evidence at its created_at", () => {
    expect(episode.chooseEpisodeTarget([row("a", iso(T0))], T0 + H, GAP)).toEqual({ reuse_id: "a", nearest_id: "a", distance_ms: H });
  });

  it("has a gap of 72h for every type today", () => {
    for (const type of ["injury", "operator_note", "roster", "lineup", "transaction", "market"]) {
      expect(episode.episodeGapMsForType(type)).toBe(episode.EPISODE_GAP_MS);
    }
  });
});

describe("evolveCanonicalSituation miss path: episode ids", () => {
  it("first event gets the base id; +71h59m and exactly +72h join; +72h+1ms mints; +10h after that joins the episode", () => {
    const first = evolve(event("a", T0));
    expect(first.situation.situation_id).toBe(BASE_ID());
    expect(first.event.kind).toBe("situation_created");

    expect(evolve(event("b", T0 + GAP - 60_000)).situation.situation_id).toBe(BASE_ID());

    // Nearest evidence is now b (T0+71h59m), so measure from b for the next two.
    const lastB = T0 + GAP - 60_000;
    expect(evolve(event("c", lastB + GAP)).situation.situation_id).toBe(BASE_ID());

    const lastC = lastB + GAP;
    const minted = evolve(event("d", lastC + GAP + 1));
    const episodeId = hash.generateEpisodeSituationId(IDENTITY, "ne_d");
    expect(minted.situation.situation_id).toBe(episodeId);
    expect(minted.situation.canonical_hash).toBe(BASE_HASH());
    expect(minted.event.kind).toBe("situation_created");

    expect(evolve(event("e", lastC + GAP + 1 + 10 * H)).situation.situation_id).toBe(episodeId);

    const rows = store.getPipelineDb().prepare("SELECT situation_id, canonical_hash FROM situations ORDER BY created_at").all() as any[];
    expect(rows).toEqual([
      { situation_id: BASE_ID(), canonical_hash: BASE_HASH() },
      { situation_id: episodeId, canonical_hash: BASE_HASH() },
    ]);

    const lines = mintedLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(`[situations] episode_minted league=NFL type=operator_note family=${BASE_HASH().slice(0, 8)} prev=${BASE_ID()} gap_h=72`);
  });

  it("the gap boundary is the same one the read-time split uses", () => {
    // Exactly 72h apart: one episode at read time, one row at write time.
    expect(episode.currentEpisodeStartMs([T0, T0 + GAP])).toBe(T0);
    evolve(event("a", T0));
    expect(evolve(event("b", T0 + GAP)).situation.situation_id).toBe(BASE_ID());
  });

  it("event time is occurred_at, falling back to received_at", () => {
    evolve(event("a", T0));
    // Received a week later, but occurred inside the gap: joins.
    expect(evolve(event("b", T0 + H, { received_at: iso(T0 + 7 * 24 * H) })).situation.situation_id).toBe(BASE_ID());
    // Unparseable occurred_at: received_at decides. A week later mints.
    const late = evolve(event("c", T0, { occurred_at: "not a time", received_at: iso(T0 + 7 * 24 * H) }));
    expect(late.situation.situation_id).toBe(hash.generateEpisodeSituationId(IDENTITY, "ne_c"));
  });

  it("replaying the same ordered stream gives identical ids and no new situation rows", () => {
    const stream = [event("a", T0), event("b", T0 + 10 * H), event("c", T0 + 200 * H), event("d", T0 + 205 * H)];
    const first = stream.map((e) => evolve(e).situation.situation_id);
    const rows = count("situations");
    expect(rows).toBe(2);
    expect(mintedLines()).toHaveLength(1);

    const second = stream.map((e) => evolve(e).situation.situation_id);
    expect(second).toEqual(first);
    expect(count("situations")).toBe(rows);
    // Idempotent replays never log a mint.
    expect(mintedLines()).toHaveLength(1);
  });

  it("re-processing an old founding event after a newer episode exists returns its original id", () => {
    const a = event("a", T0);
    evolve(a);
    const episodeId = evolve(event("b", T0 + 200 * H)).situation.situation_id;
    expect(episodeId).not.toBe(BASE_ID());

    expect(evolve(a).situation.situation_id).toBe(BASE_ID());
    expect(count("situations")).toBe(2);
  });

  it("an out-of-order pair inside the gap founds no spurious episode", () => {
    evolve(event("late", T0 + 50 * H));
    expect(evolve(event("early", T0)).situation.situation_id).toBe(BASE_ID());
    expect(count("situations")).toBe(1);
    expect(mintedLines()).toHaveLength(0);
  });

  it("a late event near an old episode joins that episode, not the newest row", () => {
    evolve(event("a", T0));
    const episodeId = evolve(event("b", T0 + 300 * H)).situation.situation_id;
    expect(evolve(event("late", T0 + 5 * H)).situation.situation_id).toBe(BASE_ID());
    expect(evolve(event("next", T0 + 302 * H)).situation.situation_id).toBe(episodeId);
  });

  it("SITUATION_EPISODE_IDS=off restores the old behaviour (read per call)", () => {
    process.env.SITUATION_EPISODE_IDS = "off";
    evolve(event("a", T0));
    const far = evolve(event("b", T0 + 30 * 24 * H));
    expect(far.situation.situation_id).toBe(BASE_ID());
    expect(far.event.kind).toBe("situation_matched");
    expect(count("situations")).toBe(1);
    expect(mintedLines()).toHaveLength(0);

    // Flip it back on without a restart: the next far event mints.
    delete process.env.SITUATION_EPISODE_IDS;
    expect(evolve(event("c", T0 + 60 * 24 * H)).situation.situation_id).toBe(hash.generateEpisodeSituationId(IDENTITY, "ne_c"));
  });

  it("a different identity is not family", () => {
    evolve(event("a", T0));
    const other = evolve(event("b", T0 + 200 * H, { teams: ["KC"], semantic_fingerprint: "operator_note coaching_note KC" }));
    expect(other.situation.situation_id).toBe(hash.generateCanonicalSituationId({ ...IDENTITY, teams: ["KC"], semantic_fingerprint: "operator_note coaching_note KC" }));
    expect(mintedLines()).toHaveLength(0);
  });

  it("the match path is untouched: a match joins the matched row whatever the gap", () => {
    const old = evolve(event("a", T0)).situation;
    // A score >= 0.62 match (e.g. the ~0.79 same-family injury score) a month
    // later: the resolver never runs, the event joins the old row.
    matching.forceMatchFirst = true;
    const res = evolve(event("b", T0 + 30 * 24 * H));
    expect(res.matched).toBe(true);
    expect(res.situation.situation_id).toBe(old.situation_id);
    expect(count("situations")).toBe(1);
    expect(mintedLines()).toHaveLength(0);
  });

  it("assertIdempotentInsert passes when an episode founder is replayed (same id, same canonical_hash)", () => {
    evolve(event("a", T0));
    const b = event("b", T0 + 200 * H);
    const id = evolve(b).situation.situation_id;
    expect(() => evolve(b)).not.toThrow();
    const stored = store.getPipelineDb().prepare("SELECT canonical_hash FROM situations WHERE situation_id = ?").get(id) as any;
    expect(stored.canonical_hash).toBe(BASE_HASH());
  });

  it("resolves the family through idx_situations_canonical_hash", () => {
    const plan = store.getPipelineDb().prepare("EXPLAIN QUERY PLAN SELECT situation_id, created_at FROM situations WHERE canonical_hash = ?").all("x") as any[];
    expect(plan.map((r) => r.detail).join(" ")).toMatch(/idx_situations_canonical_hash/);
  });
});

describe("public confirmation per episode", () => {
  const WIRE_RAW = (id: string, atMs: number) => ({
    id,
    source_id: "x_adamschefter",
    source_type: "scrape",
    league: "NFL",
    game_id: null,
    team: "DEN",
    player: null,
    event_type: "coaching_note",
    payload: {
      author: "Adam Schefter",
      source_tier: "tier1",
      source_types: ["x", "social"],
      sources: [{ id: "x_adamschefter", name: "Adam Schefter (@AdamSchefter)", type: "social" }],
      published_at: iso(atMs),
    },
    processed: false,
    processed_at: null,
    created_at: iso(atMs),
    received_at: iso(atMs),
  }) as any;

  it("a confirmation in episode 1 does not block recording one in episode 2", () => {
    const db = store.getPipelineDb();
    const ep1 = evolve(event("a", T0)).situation;
    const c1 = confirmation.maybeRecordPublicConfirmation(WIRE_RAW("raw_w1", T0 + H), { matched: true, situation: ep1 }, db);
    expect(c1?.situation_id).toBe(BASE_ID());

    const ep2 = evolve(event("b", T0 + 200 * H)).situation;
    expect(ep2.situation_id).not.toBe(ep1.situation_id);
    const c2 = confirmation.maybeRecordPublicConfirmation(WIRE_RAW("raw_w2", T0 + 201 * H), { matched: true, situation: ep2 }, db);
    expect(c2?.situation_id).toBe(ep2.situation_id);
    expect(c2?.detection_lead_minutes).toBe(60);
    expect(count("situation_public_confirmations")).toBe(2);
  });
});
