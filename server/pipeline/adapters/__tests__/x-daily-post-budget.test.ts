/**
 * X daily post budget (X_DAILY_POST_BUDGET / X_NON_TIER1_BUDGET_PCT).
 *
 * Why: X bills ~$0.005 per post read. The only limit was X's per-15-minute
 * request window; $20 went in ~5 days (~800 posts/day) and credits ran out on
 * 2026-12-10 (402). The cap counts posts read per UTC day in the persisted
 * x_usage_daily row (mocked here as `store.usage`), so a restart does not reset it.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.hoisted(() => { process.env.TWITTER_BEARER_TOKEN = "test-token"; });

const store = vi.hoisted(() => ({
  sinceIds: new Map<string, string>(),
  usage: new Map<string, { posts_read: number; requests: number }>(),
}));

vi.mock("../../store", () => ({
  insertRawEvent: vi.fn((e: any) => e),
  getRawEvents: vi.fn(() => []),
  loadXSinceIds: vi.fn(() => new Map(store.sinceIds)),
  saveXSinceId: vi.fn((h: string, id: string) => { store.sinceIds.set(h, id); }),
  deleteXSinceId: vi.fn((h: string) => { store.sinceIds.delete(h); }),
  loadStoredXTweetIds: vi.fn(() => new Set<string>()),
  addXUsage: vi.fn((day: string, posts: number, reqs: number) => {
    const cur = store.usage.get(day) ?? { posts_read: 0, requests: 0 };
    store.usage.set(day, { posts_read: cur.posts_read + posts, requests: cur.requests + reqs });
  }),
  getXUsage: vi.fn((day: string) => store.usage.get(day) ?? { posts_read: 0, requests: 0 }),
}));

import {
  ingestXTier1,
  ingestXTier2,
  fetchRecentTweets,
  xSearchRateLimited,
  getXApiStatus,
  getXUsageToday,
  __resetXStateForTests,
} from "../x-twitter";
import {
  xDailyBudgetConfig,
  xPoolPostLimit,
  xBudgetAllows,
  formatXPostsReadLine,
} from "../x-daily-budget";

const T0 = new Date("2026-12-06T15:00:00Z").getTime();
const DAY = "2026-12-06";

function idAt(ms: number, seq = 0): string {
  return ((BigInt(ms - 1288834974657) << BigInt(22)) + BigInt(seq)).toString();
}

let fetchCalls: URL[] = [];
let seq = 0;

/** Every request returns `postsPerPage` fresh posts (billed reads). */
function installFetch(postsPerPage = 0) {
  fetchCalls = [];
  const reset = Math.floor(Date.now() / 1000) + 900;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    fetchCalls.push(url);
    const data = Array.from({ length: postsPerPage }, () => {
      const id = idAt(Date.now() - 60_000, ++seq);
      return { id, text: "nothing to see here", created_at: new Date(Date.now() - 60_000).toISOString(), author_id: "1" };
    });
    return new Response(JSON.stringify({ data, meta: { result_count: data.length } }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-rate-limit-limit": "900",
        "x-rate-limit-remaining": String(900 - fetchCalls.length),
        "x-rate-limit-reset": String(reset),
      },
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

const budgetWarns = (spy: ReturnType<typeof vi.spyOn>) =>
  spy.mock.calls.map(c => String(c[0])).filter(m => m.includes("daily post budget"));

let warnSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  store.sinceIds.clear();
  store.usage.clear();
  delete process.env.X_DAILY_POST_BUDGET;
  delete process.env.X_NON_TIER1_BUDGET_PCT;
  __resetXStateForTests();
  vi.spyOn(console, "log").mockImplementation(() => {});
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.X_DAILY_POST_BUDGET;
  delete process.env.X_NON_TIER1_BUDGET_PCT;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ─── Config (pure) ───────────────────────────────────────────────────────────

describe("xDailyBudgetConfig", () => {
  it("defaults to 500 posts, 70% for tier 2 + SID", () => {
    const cfg = xDailyBudgetConfig({});
    expect(cfg).toEqual({ budget: 500, nonTier1Pct: 70 });
    expect(xPoolPostLimit(cfg, "tier1")).toBe(500);
    expect(xPoolPostLimit(cfg, "tier2")).toBe(350);
    expect(xPoolPostLimit(cfg, "sid")).toBe(350);
  });

  it("'off' (any case) disables the cap; junk keeps the default instead of disabling it", () => {
    expect(xDailyBudgetConfig({ X_DAILY_POST_BUDGET: "off" }).budget).toBeNull();
    expect(xDailyBudgetConfig({ X_DAILY_POST_BUDGET: "OFF" }).budget).toBeNull();
    expect(xDailyBudgetConfig({ X_DAILY_POST_BUDGET: "0" }).budget).toBe(500);
    expect(xDailyBudgetConfig({ X_DAILY_POST_BUDGET: "lots" }).budget).toBe(500);
    expect(xDailyBudgetConfig({ X_DAILY_POST_BUDGET: "1200" }).budget).toBe(1200);
    expect(xDailyBudgetConfig({ X_NON_TIER1_BUDGET_PCT: "50" }).nonTier1Pct).toBe(50);
    expect(xDailyBudgetConfig({ X_NON_TIER1_BUDGET_PCT: "150" }).nonTier1Pct).toBe(70);
  });

  it("a request goes out only if a full page still fits under the pool's limit", () => {
    const cfg = xDailyBudgetConfig({});
    expect(xBudgetAllows(cfg, "tier1", 490, 10)).toBe(true);
    expect(xBudgetAllows(cfg, "tier1", 491, 10)).toBe(false);
    expect(xBudgetAllows(cfg, "tier2", 340, 10)).toBe(true);
    expect(xBudgetAllows(cfg, "tier2", 341, 10)).toBe(false);
    expect(xBudgetAllows({ budget: null, nonTier1Pct: 70 }, "tier2", 1e9, 100)).toBe(true);
  });

  it("formats the Daily Ops line", () => {
    expect(formatXPostsReadLine(123, xDailyBudgetConfig({}))).toBe("X posts read today: 123 / 500");
    expect(formatXPostsReadLine(9, xDailyBudgetConfig({ X_DAILY_POST_BUDGET: "off" })))
      .toBe("X posts read today: 9 / no budget (X_DAILY_POST_BUDGET=off)");
  });
});

// ─── Polling ─────────────────────────────────────────────────────────────────

describe("daily post budget in the poller", () => {
  it("exhausted budget stops all polling, warns once, and never touches the 402 path", async () => {
    store.usage.set(DAY, { posts_read: 495, requests: 100 });
    installFetch();

    const t1 = await run(ingestXTier1());
    const t2 = await run(ingestXTier2());
    const again = await run(ingestXTier1());

    expect(fetchCalls).toHaveLength(0);
    expect(t1.daily_budget_spent).toBe(true);
    expect(t2.daily_budget_spent).toBe(true);
    expect(again.daily_budget_spent).toBe(true);
    expect(t1.usage_capped).toBe(false);
    expect(xSearchRateLimited("sid")).toBe(true);
    expect(await fetchRecentTweets("SomeSID", { pool: "sid" })).toEqual([]);
    expect(fetchCalls).toHaveLength(0);

    const status = getXApiStatus();
    expect(status.usage_cap.active).toBe(false);
    expect(status.fetch_stats.usage_cap).toBe(0);
    expect(status.fetch_stats.daily_budget_skipped).toBeGreaterThan(0);
    // One warning per stage per UTC day, at warn level; nothing at error level.
    expect(budgetWarns(warnSpy)).toHaveLength(2);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("tier 2 and SID stop at 70% while tier 1 keeps polling to 100%", async () => {
    store.usage.set(DAY, { posts_read: 300, requests: 30 });
    installFetch(10);

    // Tier 2 reads 10 posts a request: 300 → 350, then the next page won't fit.
    const t2 = await run(ingestXTier2());
    expect(t2.polled).toBe(5);
    expect(t2.daily_budget_spent).toBe(true);
    expect(getXUsageToday().posts_read).toBe(350);
    expect(xSearchRateLimited("sid")).toBe(true);
    expect(xSearchRateLimited("tier1")).toBe(false);

    // Tier 1 goes on from 350 up to the full 500.
    fetchCalls.length = 0;
    const t1 = await run(ingestXTier1());
    expect(t1.polled).toBe(15);
    expect(t1.daily_budget_spent).toBe(true);
    expect(getXUsageToday().posts_read).toBe(500);
    expect(t1.usage_capped).toBe(false);
  });

  it("tier 1 goes first: between 70% and 100% only tier 1 polls", async () => {
    store.usage.set(DAY, { posts_read: 400, requests: 40 });
    installFetch(0);

    const t2 = await run(ingestXTier2());
    expect(t2.polled).toBe(0);
    expect(fetchCalls).toHaveLength(0);

    const t1 = await run(ingestXTier1());
    expect(t1.polled).toBeGreaterThan(0);
    expect(t1.daily_budget_spent).toBe(false);
    expect(fetchCalls.length).toBe(t1.polled);
  });

  it("the counter and the 70% reserve survive a simulated restart", async () => {
    store.usage.set(DAY, { posts_read: 330, requests: 33 });
    installFetch(10);
    await run(ingestXTier2()); // 330 → 340 → 350, then stops
    expect(store.usage.get(DAY)!.posts_read).toBe(350);

    // Restart: all in-memory state gone; only the persisted row remains.
    __resetXStateForTests();
    expect(getXUsageToday().posts_read).toBe(350);

    fetchCalls.length = 0;
    const t2 = await run(ingestXTier2());
    expect(t2.polled).toBe(0);
    expect(t2.daily_budget_spent).toBe(true);
    expect(fetchCalls).toHaveLength(0);

    const t1 = await run(ingestXTier1());
    expect(t1.polled).toBeGreaterThan(0);
  });

  it("X_DAILY_POST_BUDGET=off disables the cap", async () => {
    process.env.X_DAILY_POST_BUDGET = "off";
    store.usage.set(DAY, { posts_read: 10_000, requests: 1000 });
    installFetch(0);

    const t2 = await run(ingestXTier2());
    const t1 = await run(ingestXTier1());
    expect(t2.polled).toBeGreaterThan(0);
    expect(t1.polled).toBeGreaterThan(0);
    expect(t1.daily_budget_spent || t2.daily_budget_spent).toBe(false);
    expect(xSearchRateLimited("sid")).toBe(false);
    expect(budgetWarns(warnSpy)).toHaveLength(0);
  });

  it("resets at 00:00 UTC", async () => {
    vi.setSystemTime(new Date("2026-12-06T23:59:00Z"));
    store.usage.set(DAY, { posts_read: 500, requests: 100 });
    installFetch(0);

    expect((await run(ingestXTier1())).polled).toBe(0);
    expect(budgetWarns(warnSpy)).toHaveLength(1);

    vi.setSystemTime(new Date("2026-12-07T00:00:30Z"));
    const t1 = await run(ingestXTier1());
    const t2 = await run(ingestXTier2());
    expect(t1.polled).toBeGreaterThan(0);
    expect(t2.polled).toBeGreaterThan(0);
    expect(getXUsageToday().day).toBe("2026-12-07");

    // A new day gets its own warning when it runs out again.
    store.usage.set("2026-12-07", { posts_read: 500, requests: 1 });
    __resetXStateForTests();
    await run(ingestXTier1());
    expect(budgetWarns(warnSpy)).toHaveLength(2);
  });
});
