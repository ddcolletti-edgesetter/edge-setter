/**
 * X ingestion hygiene, from the 2026-12-07 prod diagnosis:
 *  1. Every cycle logs reads / matched / dropped-by-reason / created for each
 *     tier and the SID batch (the SID batch read 40 billed posts a cycle and
 *     logged nothing about them).
 *  2. A first read (no since_id) asks X only for posts newer than
 *     X_MAX_POST_AGE_HOURS and drops older ones by their own published time
 *     (tier2's first run stored Dec 1–2 posts as new on Dec 7).
 *  3. Tier2 does at most X_TIER2_FIRST_READS_PER_RUN first-read accounts a run
 *     (one run read ~213 posts, then X answered 402).
 *  4. Chris_Lowenstein (16 chars, HTTP 400 every poll) is out of the manifest;
 *     a startup check logs any invalid handle. The four other 16-character
 *     handles (WilsonAlexander_, TomMcCulloughKFJ, RyanMcFadden_PSU,
 *     JimKreager_DHill) are removed too; no handle anywhere may be invalid.
 *  5. The USAGE_CAP alert carries an ERROR token (Render showed it as info).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.hoisted(() => { process.env.TWITTER_BEARER_TOKEN = "test-token"; });

const store = vi.hoisted(() => ({
  sinceIds: new Map<string, string>(),
  storedTweetIds: new Set<string>(),
  inserted: [] as any[],
  usage: new Map<string, { posts_read: number; requests: number }>(),
}));

vi.mock("../../store", () => ({
  insertRawEvent: vi.fn((e: any) => { store.inserted.push(e); return e; }),
  getRawEvents: vi.fn(() => []),
  loadXSinceIds: vi.fn(() => new Map(store.sinceIds)),
  saveXSinceId: vi.fn((h: string, id: string) => { store.sinceIds.set(h, id); }),
  deleteXSinceId: vi.fn((h: string) => { store.sinceIds.delete(h); }),
  loadStoredXTweetIds: vi.fn(() => new Set(store.storedTweetIds)),
  addXUsage: vi.fn((day: string, posts: number, reqs: number) => {
    const cur = store.usage.get(day) ?? { posts_read: 0, requests: 0 };
    store.usage.set(day, { posts_read: cur.posts_read + posts, requests: cur.requests + reqs });
  }),
  getXUsage: vi.fn((day: string) => store.usage.get(day) ?? { posts_read: 0, requests: 0 }),
}));

import {
  fetchRecentTweetsDetailed,
  ingestXTier1,
  ingestXTier2,
  checkXHandlesAtStartup,
  formatXReadTally,
  newXReadTally,
  addXDrop,
  droppedTotal,
  __resetXStateForTests,
} from "../x-twitter";
import { ingestCFBSchoolSIDFeeds } from "../cfb-school-sid";
import { POWER4_SOURCES } from "../cfb-school-sources";
import { ALL_NFL_SOURCES, ALL_CFB_SOURCES, ALL_SOURCES, invalidXHandles } from "../x-source-manifest";

const T0 = new Date("2026-12-07T15:00:00Z").getTime();
const HOUR = 3_600_000;
const nowSec = () => Math.floor(Date.now() / 1000);

function idAt(ms: number, seq = 0): string {
  return ((BigInt(ms - 1288834974657) << BigInt(22)) + BigInt(seq)).toString();
}

function headers(limit: number, remaining: number, resetSec: number) {
  return {
    "content-type": "application/json",
    "x-rate-limit-limit": String(limit),
    "x-rate-limit-remaining": String(remaining),
    "x-rate-limit-reset": String(resetSec),
  };
}

type Post = { id: string; text: string; created_at: string; author_id: string };
const post = (ms: number, text: string, seq = 0): Post =>
  ({ id: idAt(ms, seq), text, created_at: new Date(ms).toISOString(), author_id: "1" });

let fetchCalls: URL[] = [];
/** X search calls answer from `postsFor(handle)`; any other URL (SID press feeds) is a 404. */
function installX(postsFor: (handle: string, url: URL) => Post[], limit = 450) {
  fetchCalls = [];
  const reset = nowSec() + 900;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    if (!url.pathname.endsWith("/tweets/search/recent")) return new Response("", { status: 404 });
    fetchCalls.push(url);
    const handle = /from:(\S+)/.exec(url.searchParams.get("query") ?? "")![1];
    const data = postsFor(handle, url);
    const newest = data.reduce<string | null>((m, p) => (m === null || BigInt(p.id) > BigInt(m) ? p.id : m), null);
    return new Response(JSON.stringify(data.length
      ? { data, meta: { result_count: data.length, newest_id: newest } }
      : { meta: { result_count: 0 } }), {
      status: 200, headers: headers(limit, Math.max(0, limit - fetchCalls.length), reset),
    });
  }));
}

async function run<T>(p: Promise<T>): Promise<T> {
  let done = false;
  let out: T;
  p.then(v => { out = v; done = true; });
  while (!done) await vi.advanceTimersByTimeAsync(1000);
  return out!;
}

const handleOf = (u: URL) => /from:(\S+)/.exec(u.searchParams.get("query") ?? "")![1];
const uniq = <T,>(xs: T[]) => [...new Set(xs)];
const tierHandles = (tier: string) =>
  uniq([...ALL_NFL_SOURCES, ...ALL_CFB_SOURCES].filter(s => s.tier === tier).map(s => s.handle));
const logLines = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.map(c => String(c[0]));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  store.sinceIds.clear();
  store.storedTweetIds.clear();
  store.inserted.length = 0;
  store.usage.clear();
  __resetXStateForTests();
  delete process.env.X_MAX_POST_AGE_HOURS;
  delete process.env.X_TIER2_FIRST_READS_PER_RUN;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ─── 1. Per-cycle read accounting ────────────────────────────────────────────

describe("per-cycle read accounting", () => {
  it("tier1 logs requests, reads, matched, created and each drop reason; reads = created + dropped", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const t1 = tierHandles("tier1");
    const seenId = idAt(T0 - 2 * HOUR, 1);
    store.storedTweetIds.add(seenId);
    installX(h => h !== t1[0] ? [] : [
      post(T0 - 1 * HOUR, "Chiefs QB Patrick Mahomes injured, questionable for Sunday", 2), // created
      { ...post(T0 - 2 * HOUR, "Chiefs QB Patrick Mahomes injured", 1), id: seenId },     // seen
      post(T0 - 3 * HOUR, "What a game last night, folks", 3),                             // no_pattern
      post(T0 - 72 * HOUR, "Chiefs QB Patrick Mahomes injured, out for season", 4),       // too_old
    ]);

    const r = await run(ingestXTier1());
    expect(r.tally).toEqual({
      requests: 18, reads: 4, matched: 1, created: 1,
      dropped: { too_old: 1, seen: 1, no_pattern: 1 },
    });
    expect(r.tally.reads).toBe(r.tally.created + droppedTotal(r.tally));
    expect(logLines(log)).toContain(
      "[x-twitter] Tier1 reads: 18 requests, 4 posts read · 1 matched · 1 created · 3 dropped (too_old 1, seen 1, no_pattern 1) · first reads 18",
    );
    // Legacy counters still add up for ingestion.ts.
    expect(r).toMatchObject({ created: 1, skipped: 1, noise: 1 });
  });

  it("logs the line every cycle, also when nothing was read", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    installX(() => []);
    await run(ingestXTier1());
    expect(logLines(log)).toContain(
      "[x-twitter] Tier1 reads: 18 requests, 0 posts read · 0 matched · 0 created · 0 dropped · first reads 18",
    );
  });

  it("the SID batch logs its reads and why each post was dropped", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const batch = POWER4_SOURCES.slice(0, 4).map(s => s.sidTwitter.replace(/^@/, ""));
    installX(h => h !== batch[0] ? [] : [
      post(T0 - 1 * HOUR, "Head coach John Doe has been fired", 1),       // created (coaching_change)
      post(T0 - 2 * HOUR, "Tickets on sale now for Saturday", 2),         // ticket
      post(T0 - 3 * HOUR, "Gameday! Let's go!", 3),                        // no_pattern
      post(T0 - 4 * HOUR, "Pregame warmups underway", 4),                  // no_pattern
      post(T0 - 96 * HOUR, "Jane Roe granted eligibility by the NCAA", 5), // too_old
    ]);

    await ingestCFBSchoolSIDFeeds();
    expect(fetchCalls.map(handleOf)).toEqual(batch);
    expect(store.inserted.filter(e => e.payload?.sid_channel === "sid_twitter")).toHaveLength(1);
    expect(logLines(log)).toContain(
      "[cfb-sid] SID X batch reads: 4 requests, 5 posts read · 1 matched · 1 created · 4 dropped (too_old 1, no_pattern 2, ticket 1) · accounts 4/4",
    );
  });

  it("formatXReadTally lists only non-zero reasons, in a fixed order", () => {
    const t = newXReadTally();
    t.requests = 2; t.reads = 3;
    addXDrop(t, "store_failed"); addXDrop(t, "duplicate", 2); addXDrop(t, "seen", 0);
    expect(formatXReadTally("[p]", "L", t)).toBe(
      "[p] L reads: 2 requests, 3 posts read · 0 matched · 0 created · 3 dropped (duplicate 2, store_failed 1)",
    );
  });
});

// ─── 2. First-read age gate ──────────────────────────────────────────────────

describe("first-read age gate", () => {
  it("a first read sends start_time = now − 48h and drops older posts by their published time", async () => {
    const oldest = post(T0 - 49 * HOUR, "old", 1);
    const fresh = post(T0 - 47 * HOUR, "fresh", 2);
    const newest = post(T0 - 1 * HOUR, "newest", 3);
    installX(() => [newest, fresh, oldest]);

    const r = await fetchRecentTweetsDetailed("AdamSchefter", { pool: "tier1" });
    expect(fetchCalls[0].searchParams.get("start_time")).toBe("2026-12-05T15:00:00Z");
    expect(fetchCalls[0].searchParams.get("since_id")).toBeNull();
    expect(r).toMatchObject({ firstRead: true, read: 3, tooOld: 1 });
    expect(r.tweets.map(t => t.text)).toEqual(["newest", "fresh"]);
    // since_id advances past everything returned, the dropped post included.
    expect(store.sinceIds.get("adamschefter")).toBe(newest.id);
  });

  it("with a since_id there is no start_time and no age gate", async () => {
    store.sinceIds.set("adamschefter", idAt(T0 - 100 * HOUR));
    installX(() => [post(T0 - 60 * HOUR, "older than 48h but newer than since_id", 1)]);
    const r = await fetchRecentTweetsDetailed("AdamSchefter", { pool: "tier1" });
    expect(fetchCalls[0].searchParams.get("start_time")).toBeNull();
    expect(r).toMatchObject({ firstRead: false, read: 1, tooOld: 0 });
    expect(r.tweets).toHaveLength(1);
  });

  it("X_MAX_POST_AGE_HOURS sets the window", async () => {
    process.env.X_MAX_POST_AGE_HOURS = "6";
    installX(() => [post(T0 - 5 * HOUR, "in", 1), post(T0 - 7 * HOUR, "out", 2)]);
    const r = await fetchRecentTweetsDetailed("RapSheet", { pool: "tier1" });
    expect(fetchCalls[0].searchParams.get("start_time")).toBe("2026-12-07T09:00:00Z");
    expect(r.tweets.map(t => t.text)).toEqual(["in"]);
  });

  it("without created_at the post's age comes from its snowflake id", async () => {
    installX(() => [
      { ...post(T0 - 1 * HOUR, "recent", 1), created_at: "" },
      { ...post(T0 - 72 * HOUR, "stale", 2), created_at: "" },
    ]);
    const r = await fetchRecentTweetsDetailed("RapSheet", { pool: "tier1" });
    expect(r.tweets.map(t => t.text)).toEqual(["recent"]);
    expect(r.tooOld).toBe(1);
  });
});

// ─── 3. Tier2 first-read cap ─────────────────────────────────────────────────

describe("tier2 first-read cap", () => {
  const t2 = tierHandles("tier2");

  it("does at most 8 first-read accounts a run; accounts with a since_id are polled as before", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // The first 10 accounts already have a since_id.
    for (const h of t2.slice(0, 10)) store.sinceIds.set(h.toLowerCase(), idAt(T0 - HOUR));
    installX(() => []);

    const r = await run(ingestXTier2());
    expect(r.first_reads).toBe(8);
    expect(r.first_reads_deferred).toBe(t2.length - 18);
    expect(fetchCalls.map(handleOf)).toEqual(t2.slice(0, 18));
    expect(fetchCalls.filter(u => u.searchParams.has("start_time"))).toHaveLength(8);
    expect(logLines(log).some(l => l.includes(`· first reads 8 of cap 8, ${t2.length - 18} deferred`))).toBe(true);
  });

  it("the next run starts at the first deferred account and reads the next 8", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    installX(() => []);
    await run(ingestXTier2());
    expect(fetchCalls.map(handleOf)).toEqual(t2.slice(0, 8));

    fetchCalls = [];
    vi.setSystemTime(T0 + 15 * 60_000);
    const r2 = await run(ingestXTier2());
    // The 8 read last run had no posts in the window, so still no since_id, but
    // they no longer count as first reads; they are polled again after the new 8.
    expect(fetchCalls.map(handleOf).slice(0, 8)).toEqual(t2.slice(8, 16));
    expect(r2.first_reads).toBe(8);
    expect(fetchCalls.map(handleOf)).toEqual([...t2.slice(8, 16), ...t2.slice(0, 8)]);
  });

  it("worst case one run's first reads are 8 × 10 posts", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    installX((_h) => Array.from({ length: 10 }, (_, i) => post(T0 - (i + 1) * HOUR, `post ${i}`, i)));
    const r = await run(ingestXTier2());
    expect(r.tally.reads).toBe(80);
  });

  it("X_TIER2_FIRST_READS_PER_RUN overrides the cap", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.env.X_TIER2_FIRST_READS_PER_RUN = "3";
    installX(() => []);
    const r = await run(ingestXTier2());
    expect(r.first_reads).toBe(3);
    expect(fetchCalls).toHaveLength(3);
  });

  it("tier1 is not capped", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    installX(() => []);
    const r = await run(ingestXTier1());
    expect(r.first_reads).toBe(18);
    expect(r.first_reads_deferred).toBe(0);
  });
});

// ─── 4. Handles ──────────────────────────────────────────────────────────────

describe("X handles", () => {
  it("Chris_Lowenstein is out of the manifest", () => {
    expect(ALL_SOURCES.some(s => s.handle.toLowerCase() === "chris_lowenstein")).toBe(false);
    expect(tierHandles("tier1")).toHaveLength(18);
  });

  // Every handle that is polled or startup-checked: the manifest and each
  // school's SID account. No allow-list: any handle over 15 characters or with
  // characters X does not allow fails here.
  // Not included: cfb-school-sources' beatWriters lists. No code reads them
  // (nothing polls or checks them), and 33 of them are over 15 characters,
  // waiting on correct handles from the owner.
  const polledHandles = () => [
    ...ALL_SOURCES.map(s => s.handle),
    ...POWER4_SOURCES.map(s => s.sidTwitter),
  ];

  it("no manifest or SID handle is invalid", () => {
    expect(invalidXHandles(polledHandles())).toEqual([]);
  });

  it("the four 16-character handles are gone from the manifest and cfb-school-sources (beatWriters included)", () => {
    const removed = ["wilsonalexander_", "tommcculloughkfj", "ryanmcfadden_psu", "jimkreager_dhill"];
    const present = [...polledHandles(), ...POWER4_SOURCES.flatMap(s => s.beatWriters)].map(h => h.replace(/^@/, "").toLowerCase());
    expect(present.filter(h => removed.includes(h))).toEqual([]);
  });

  it("invalidXHandles flags more than 15 characters and bad characters; 15 is fine", () => {
    expect(invalidXHandles(["Chris_Lowenstein", "@Fifteen_Chars_X", "bad-handle", "ok_handle"])).toEqual([
      { handle: "Chris_Lowenstein", reason: "16 characters (X allows at most 15)" },
      { handle: "bad-handle", reason: "characters outside A–Z, a–z, 0–9 and _ (or empty)" },
    ]);
  });

  it("the startup check logs each invalid handle at error level", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const lines = () => err.mock.calls.map(c => String(c[0]));
    ALL_SOURCES.push({ ...ALL_SOURCES[0], handle: "Chris_Lowenstein" });
    ALL_SOURCES.push({ ...ALL_SOURCES[0], handle: "bad-handle" });
    try {
      expect(checkXHandlesAtStartup()).toBe(2);
    } finally {
      ALL_SOURCES.splice(ALL_SOURCES.length - 2, 2);
    }
    expect(lines()).toContain(
      `[x-twitter] ERROR invalid X handle "Chris_Lowenstein": 16 characters (X allows at most 15) — X answers HTTP 400 for it; fix x-source-manifest.ts / cfb-school-sources.ts`,
    );
    expect(lines().some(l => l.startsWith('[x-twitter] ERROR invalid X handle "bad-handle": characters outside'))).toBe(true);
  });

  it("with the shipped manifest the startup check logs one OK line and no error", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(checkXHandlesAtStartup()).toBe(0);
    expect(err).not.toHaveBeenCalled();
    expect(logLines(log).filter(l => /^\[x-twitter\] handle check: \d+ handles OK$/.test(l))).toHaveLength(1);
  });
});

// ─── 5. USAGE_CAP at error level ─────────────────────────────────────────────

describe("USAGE_CAP alert", () => {
  it("goes to console.error with an ERROR token Render can see", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ title: "Payment Required", detail: "credits depleted" }),
      { status: 402, headers: headers(450, 449, nowSec() + 900) },
    )));
    await run(ingestXTier1());
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0][0])).toMatch(/^\[x-twitter\] ERROR USAGE_CAP \(402\): X API credits depleted/);
  });
});
