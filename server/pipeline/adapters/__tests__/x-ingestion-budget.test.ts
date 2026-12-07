/**
 * X ingestion: since_id, per-pool request budget from headers, account rotation,
 * 402 stop + hourly error log + status, restart dedupe, cost-estimate log line.
 *
 * Diagnosis this covers (2026-12-06): one hard-coded 15-request window was shared
 * by tier1, tier2 and the SID batch; tier1 never reached accounts 12–19, tier2
 * never ran; every call re-read the last 10 posts; a 402 kept being retried on
 * every account; a restart re-inserted tweets already stored.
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

import { XRateBudget, rotate } from "../x-rate-budget";
import {
  fetchRecentTweets,
  ingestXTier1,
  ingestXTier2,
  xSearchRateLimited,
  getXApiStatus,
  tweetIdTimeMs,
  __resetXStateForTests,
} from "../x-twitter";
import { ALL_NFL_SOURCES, ALL_CFB_SOURCES } from "../x-source-manifest";

const T0 = new Date("2026-12-06T15:00:00Z").getTime();
const nowSec = () => Math.floor(Date.now() / 1000);

/** A snowflake id created at `ms`. */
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

type Handler = (url: URL, n: number) => Response;
let fetchCalls: URL[] = [];

function installFetch(handler: Handler) {
  fetchCalls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    fetchCalls.push(url);
    return handler(url, fetchCalls.length);
  }));
}

/** 200 with no posts; endpoint window: `limit`, counting down from it. */
function emptyOk(limit = 60): Handler {
  const reset = nowSec() + 900;
  return (_u, n) => new Response(JSON.stringify({ meta: { result_count: 0 } }), {
    status: 200, headers: headers(limit, Math.max(0, limit - n), reset),
  });
}

/** Run a tier poll to completion under fake timers (it sleeps between accounts). */
async function run<T>(p: Promise<T>): Promise<T> {
  let done = false;
  let out: T;
  p.then(v => { out = v; done = true; });
  while (!done) await vi.advanceTimersByTimeAsync(1000);
  return out!;
}

const handleOf = (u: URL) => /from:(\S+)/.exec(u.searchParams.get("query") ?? "")![1];
const tier1Handles = [...new Set([...ALL_NFL_SOURCES, ...ALL_CFB_SOURCES].filter(s => s.tier === "tier1").map(s => s.handle))];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  store.sinceIds.clear();
  store.storedTweetIds.clear();
  store.inserted.length = 0;
  store.usage.clear();
  __resetXStateForTests();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ─── Budget bookkeeping ──────────────────────────────────────────────────────

describe("XRateBudget", () => {
  const make = (now: () => number) => new XRateBudget({
    shares: { tier1: 0.6, tier2: 0.25, sid: 0.15 }, fallbackLimit: 15, windowMs: 900_000, now,
  });

  it("uses the header limit instead of the fallback once a response arrives", () => {
    let t = T0;
    const b = make(() => t);
    expect(b.allowance("tier1")).toBe(9); // 15 × 0.6 before any header
    b.observeHeaders({ limit: "300", remaining: "299", reset: String(T0 / 1000 + 900) });
    expect(b.snapshot().limit_source).toBe("header");
    expect(b.allowance("tier1")).toBe(180);
    expect(b.allowance("tier2")).toBe(75);
    expect(b.allowance("sid")).toBe(45);
  });

  it("tier2 and SID spending their shares leaves tier1's share untouched", () => {
    const b = make(() => T0);
    b.observeHeaders({ limit: "60", remaining: "60", reset: String(T0 / 1000 + 900) });
    while (b.canSpend("sid")) b.record("sid");
    while (b.canSpend("tier2")) b.record("tier2");
    expect(b.canSpend("sid")).toBe(false);
    expect(b.canSpend("tier2")).toBe(false);
    expect(b.poolRemaining("tier1")).toBe(36);
  });

  it("x-rate-limit-remaining is a hard stop for every pool", () => {
    const b = make(() => T0);
    b.observeHeaders({ limit: "60", remaining: "0", reset: String(T0 / 1000 + 900) });
    expect(b.canSpend("tier1")).toBe(false);
    expect(b.canSpend("sid")).toBe(false);
  });

  it("a 429 blocks until X's reset time, then a new window starts", () => {
    let t = T0;
    const b = make(() => t);
    b.observe429({ limit: "60", remaining: "0", reset: String(T0 / 1000 + 120) });
    expect(b.canSpend("tier1")).toBe(false);
    t = T0 + 121_000;
    expect(b.canSpend("tier1")).toBe(true);
    expect(b.poolRemaining("tier1")).toBe(36);
  });

  it("runCap spreads a pool's share over the runs left in the window", () => {
    let t = T0;
    const b = make(() => t);
    b.observeHeaders({ limit: "60", remaining: "60", reset: String(T0 / 1000 + 900) });
    expect(b.runCap("tier1", 300_000)).toBe(12); // 36 over 3 runs
    for (let i = 0; i < 12; i++) b.record("tier1");
    t = T0 + 300_000;
    expect(b.runCap("tier1", 300_000)).toBe(12); // 24 over 2 runs
    for (let i = 0; i < 12; i++) b.record("tier1");
    t = T0 + 600_000;
    expect(b.runCap("tier1", 300_000)).toBe(12); // last run gets the rest
  });

  it("rotate wraps around the list", () => {
    expect(rotate([1, 2, 3, 4, 5], 3, 4)).toEqual({ picked: [4, 5, 1, 2], next: 2 });
  });
});

// ─── since_id ────────────────────────────────────────────────────────────────

describe("since_id", () => {
  it("first call has no since_id; the newest id is persisted and sent on the next call", async () => {
    const newest = idAt(T0 - 60_000, 7);
    installFetch((_u, n) => new Response(JSON.stringify(
      n === 1
        ? { data: [{ id: newest, text: "x", created_at: "", author_id: "1" }], meta: { result_count: 1, newest_id: newest } }
        : { meta: { result_count: 0 } },
    ), { status: 200, headers: headers(60, 60 - n, nowSec() + 900) }));

    await fetchRecentTweets("AdamSchefter", { pool: "tier1" });
    expect(fetchCalls[0].searchParams.get("since_id")).toBeNull();
    expect(store.sinceIds.get("adamschefter")).toBe(newest);

    await fetchRecentTweets("AdamSchefter", { pool: "tier1" });
    expect(fetchCalls[1].searchParams.get("since_id")).toBe(newest);
  });

  it("loads stored since_ids on startup", async () => {
    const stored = idAt(T0 - 3_600_000);
    store.sinceIds.set("rapsheet", stored);
    installFetch(emptyOk());
    await fetchRecentTweets("RapSheet", { pool: "tier1" });
    expect(fetchCalls[0].searchParams.get("since_id")).toBe(stored);
  });

  it("drops a since_id older than search/recent's 7-day window", async () => {
    store.sinceIds.set("rapsheet", idAt(T0 - 8 * 86_400_000));
    installFetch(emptyOk());
    await fetchRecentTweets("RapSheet", { pool: "tier1" });
    expect(fetchCalls[0].searchParams.get("since_id")).toBeNull();
    expect(store.sinceIds.has("rapsheet")).toBe(false);
  });

  it("tweetIdTimeMs decodes a snowflake", () => {
    expect(tweetIdTimeMs(idAt(T0))).toBe(T0);
    expect(tweetIdTimeMs("not-an-id")).toBeNull();
  });
});

// ─── Tier1 budget + rotation ─────────────────────────────────────────────────

describe("tier1 budget and rotation", () => {
  it("rotates the starting account so every tier1 account is polled within a window", async () => {
    expect(tier1Handles.length).toBe(18); // Chris_Lowenstein removed 2026-12-07 (invalid handle)
    installFetch(emptyOk(60)); // tier1 share 36/window → 12 per 5-min run

    const first = await run(ingestXTier1());
    expect(first.polled).toBe(12);
    const run1 = fetchCalls.map(handleOf);
    expect(run1[0]).toBe(tier1Handles[0]);

    fetchCalls = [];
    vi.setSystemTime(Date.now() + 300_000);
    await run(ingestXTier1());
    const run2 = fetchCalls.map(handleOf);
    expect(run2[0]).toBe(tier1Handles[12]); // picks up where run 1 stopped

    expect(new Set([...run1, ...run2])).toEqual(new Set(tier1Handles));
  });

  it("SID exhausting its pool does not stop tier1", async () => {
    installFetch(emptyOk(60));
    // Spend the whole SID share (60 × 0.15 = 9).
    let sid = 0;
    while (!xSearchRateLimited("sid")) { await fetchRecentTweets(`school${sid++}`, { pool: "sid" });}
    expect(sid).toBe(9);

    const r = await run(ingestXTier1());
    expect(r.polled).toBe(12);
    expect(r.rate_limited).toBe(false);
  });

  it("tier2 runs on its own pool after tier1 has spent its share", async () => {
    installFetch(emptyOk(60));
    // Three fast cycles, 5 minutes apart, spend the window's tier1 share (36).
    for (let i = 0; i < 3; i++) {
      if (i > 0) vi.setSystemTime(Date.now() + 300_000);
      await run(ingestXTier1());
    }
    expect(getXApiStatus().budget.pools.tier1.remaining).toBe(0);
    fetchCalls = [];
    const t2 = await run(ingestXTier2());
    expect(t2.polled).toBeGreaterThan(0);
    expect(fetchCalls.length).toBe(t2.polled);
  });
});

// ─── 402 ─────────────────────────────────────────────────────────────────────

describe("HTTP 402 usage cap", () => {
  const cap402: Handler = () => new Response(JSON.stringify({ title: "CreditsDepleted", detail: "credits depleted" }), {
    status: 402, headers: headers(60, 59, nowSec() + 900),
  });

  it("stops the cycle at the first 402, logs one error, and shows on the status", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    installFetch(cap402);

    const r = await run(ingestXTier1());
    expect(fetchCalls.length).toBe(1);
    expect(r.usage_capped).toBe(true);
    expect(r.polled).toBe(1);
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0][0])).toMatch(/USAGE_CAP \(402\)/);

    const s = getXApiStatus().usage_cap;
    expect(s.active).toBe(true);
    expect(s.first_seen_at).toBe(new Date(T0).toISOString());

    // Next cycles inside the retry window send nothing — tier1, tier2 and SID.
    vi.setSystemTime(T0 + 5 * 60_000);
    const r2 = await run(ingestXTier1());
    const r3 = await run(ingestXTier2());
    expect(xSearchRateLimited("sid")).toBe(true);
    expect(r2.usage_capped && r3.usage_capped).toBe(true);
    expect(fetchCalls.length).toBe(1);
  });

  it("probes after the retry time and logs at error level at most once an hour", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    installFetch(cap402);

    await run(ingestXTier1());                 // 15:00 → logged
    vi.setSystemTime(T0 + 16 * 60_000);
    await run(ingestXTier1());                 // 15:16 probe, still 402 → not logged
    expect(fetchCalls.length).toBe(2);
    expect(err).toHaveBeenCalledTimes(1);

    vi.setSystemTime(T0 + 61 * 60_000);
    await run(ingestXTier1());                 // 16:01 probe → logged again
    expect(err).toHaveBeenCalledTimes(2);
    expect(getXApiStatus().usage_cap.hits).toBe(3);
  });

  it("clears once X answers 200 again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    installFetch(cap402);
    await run(ingestXTier1());
    installFetch(emptyOk());
    vi.setSystemTime(T0 + 16 * 60_000);
    const r = await run(ingestXTier1());
    expect(r.usage_capped).toBe(false);
    expect(getXApiStatus().usage_cap.active).toBe(false);
  });
});

// ─── Restart dedupe ──────────────────────────────────────────────────────────

describe("restart dedupe", () => {
  it("does not re-insert tweets whose tweet_id is already stored for an x_* source", async () => {
    const oldId = idAt(T0 - 600_000, 1);
    const newId = idAt(T0 - 300_000, 2);
    store.storedTweetIds.add(oldId);
    const text = "Chiefs QB Patrick Mahomes injured, questionable for Sunday";
    installFetch((u, n) => {
      const isFirst = handleOf(u) === tier1Handles[0];
      return new Response(JSON.stringify(isFirst
        ? { data: [
            { id: newId, text, created_at: new Date(T0).toISOString(), author_id: "1" },
            { id: oldId, text, created_at: new Date(T0).toISOString(), author_id: "1" },
          ], meta: { result_count: 2, newest_id: newId } }
        : { meta: { result_count: 0 } }),
      { status: 200, headers: headers(60, 60 - n, nowSec() + 900) });
    });

    const r = await run(ingestXTier1());
    expect(store.inserted.map(e => e.payload.tweet_id)).toEqual([newId]);
    expect(r.skipped).toBe(1);
  });
});

// ─── Cost estimate ───────────────────────────────────────────────────────────

describe("cost estimate", () => {
  it("logs posts read today × unit price, counting posts returned (not requests)", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    installFetch((u, n) => new Response(JSON.stringify(
      handleOf(u) === tier1Handles[0]
        ? { data: [1, 2, 3].map(i => ({ id: idAt(T0 - i * 1000, i), text: "hello", created_at: "", author_id: "1" })), meta: { result_count: 3 } }
        : { meta: { result_count: 0 } },
    ), { status: 200, headers: headers(60, 60 - n, nowSec() + 900) }));

    await run(ingestXTier1());
    const line = log.mock.calls.map(c => String(c[0])).find(l => l.includes("cost estimate"));
    expect(line).toBe("[x-twitter] cost estimate 2026-12-06 UTC: 3 posts read × $0.005 = $0.015 (12 requests)");
    expect(getXApiStatus().usage_today).toMatchObject({ posts_read: 3, requests: 12 });
    expect(store.usage.get("2026-12-06")).toEqual({ posts_read: 3, requests: 12 });
  });
});
