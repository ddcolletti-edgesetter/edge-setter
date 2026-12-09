// @vitest-environment node
import { describe, expect, it, beforeAll, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import type { AddressInfo } from "net";
import type { Server } from "http";

/**
 * GET /api/v2/situations/:id reads one situation by its id.
 *
 * It used to build the 500-row list (capped to 250, all leagues, newest update
 * first, started games dropped) and search it. On prod 2026-12-09 the NFL board
 * showed "LAC: coaching firing" (sit_acae2271…, last updated 12-07 18:19Z)
 * while its story page answered 404: 250 newer updates across the leagues had
 * pushed it out of that list.
 *
 * Real DB, real engine, the real route on a real Express app. No worker under
 * vitest, so the lookup runs in-thread (the same function the worker runs).
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "es-sit-by-id-"));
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
let server: Server;
let base: string;
let targetId: string;

const FILLERS = 260; // more than the old route's 250-row window

function raw(): Types["RawEvent"] {
  const at = "2026-11-01T16:00:00.000Z";
  return {
    id: "raw-by-id-target",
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
    created_at: at,
    received_at: at,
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

/** Copy a row under new values, whatever the table's columns are. */
function cloneRow(table: string, row: Record<string, unknown>, changes: Record<string, unknown>) {
  const next = { ...row, ...changes };
  const cols = Object.keys(next);
  store.getPipelineDb()
    .prepare(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
    .run(...cols.map((c) => next[c]));
}

beforeAll(async () => {
  store = await import("../store");
  const processor = await import("../processor");
  processor.processCanonicalSituationSafe(raw(), signalFor(raw()), 0);

  const db = store.getPipelineDb();
  const situation = db.prepare("SELECT * FROM situations").get() as Record<string, unknown>;
  const snapshot = db.prepare("SELECT * FROM situation_snapshots WHERE situation_id = ?").get(situation.situation_id) as Record<string, unknown>;
  targetId = String(situation.situation_id);

  // 260 situations updated after the target (other leagues included), so the
  // target is outside the old route's window.
  for (let i = 0; i < FILLERS; i++) {
    const id = `sit_filler_${String(i).padStart(4, "0")}`;
    const at = new Date(Date.parse("2026-12-01T00:00:00Z") + i * 60_000).toISOString();
    cloneRow("situations", situation, { situation_id: id, league: i % 2 ? "NBA" : "CFB", created_at: at });
    cloneRow("situation_snapshots", snapshot, { snapshot_id: `snap_${id}`, situation_id: id, created_at: at });
  }

  const express = (await import("express")).default;
  const { registerPipelineRoutes } = await import("../routes");
  const app = express();
  app.use(express.json());
  registerPipelineRoutes(app);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try { store.getPipelineDb().close(); } catch { /* already closed */ }
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* best effort */ }
});

describe("GET /api/v2/situations/:id", () => {
  it("non-vacuity: the target is outside the old 250-row window", async () => {
    const api = await import("../situations-api");
    // What the old route searched: limit 500 → capped to 250, newest first.
    const oldWindow = api.listCanonicalSituationApiResponses({ limit: 500 });
    expect(oldWindow).toHaveLength(250);
    expect(oldWindow.some((s) => s.id === targetId)).toBe(false);
  });

  it("a situation outside the recent window loads, by id and by the board's canonical- id", async () => {
    for (const id of [targetId, `canonical-${targetId}`]) {
      const res = await fetch(`${base}/api/v2/situations/${id}`);
      expect(res.status, id).toBe(200);
      const body = await res.json();
      expect(body.id).toBe(targetId);
      expect(body.league).toBe("NFL");
    }
  });

  it("maps the same situation exactly as a list build does", async () => {
    const api = await import("../situations-api");
    const fromList = api.listCanonicalSituationApiResponses({ league: "NFL", limit: 100 }).find((s) => s.id === targetId);
    expect(fromList).toBeDefined();
    const body = await (await fetch(`${base}/api/v2/situations/${targetId}`)).json();
    expect(body).toEqual(JSON.parse(JSON.stringify(fromList)));
  });

  it("does not put a key per id into the shared cache (board shapes stay)", async () => {
    const cache = await import("../situations-cache");
    // A board shape in the cache first, so "unchanged" means something.
    await cache.getSituationsPayload({ league: "NFL", limit: 100, activeOnly: false, orderBy: "operational_visibility_score" });
    const before = cache.situationsCacheStats().entries;
    expect(before).toBeGreaterThan(0);
    await fetch(`${base}/api/v2/situations/${targetId}`);
    await fetch(`${base}/api/v2/situations/sit_filler_0001`);
    expect(cache.situationsCacheStats().entries).toBe(before);
  });

  it("an unknown id answers 404", async () => {
    const res = await fetch(`${base}/api/v2/situations/sit_does_not_exist`);
    expect(res.status).toBe(404);
  });

  it("a situation whose game has started still opens", async () => {
    const db = store.getPipelineDb();
    db.prepare("INSERT INTO games (id, league, home_team, away_team, game_time, status, created_at, updated_at) VALUES (?, 'NFL', 'BAL', 'PIT', ?, 'final', ?, ?)")
      .run("nfl_started_game", "2026-11-02 18:00:00", "2026-11-01T00:00:00Z", "2026-11-01T00:00:00Z");
    db.prepare("INSERT INTO situation_game_resolution (situation_id, resolved_game_id) VALUES (?, ?)").run(targetId, "nfl_started_game");
    // Non-vacuity: the list (and so the old route) now drops it.
    const api = await import("../situations-api");
    expect(api.listCanonicalSituationApiResponses({ league: "NFL", limit: 100 }).some((s) => s.id === targetId)).toBe(false);

    const res = await fetch(`${base}/api/v2/situations/${targetId}`);
    expect(res.status).toBe(200);
    expect((await res.json()).id).toBe(targetId);
  });
});
