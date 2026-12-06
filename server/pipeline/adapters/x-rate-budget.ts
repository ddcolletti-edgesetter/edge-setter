/**
 * Edge Setter — X API request budget, split into pools.
 *
 * Every X caller (tier1 nationals, tier2 beats, CFB school SID accounts) hits the
 * same endpoint, GET /2/tweets/search/recent, and X rate-limits that endpoint per
 * app per 15-minute window. Before this module the adapter kept one hard-coded
 * 15-request counter for all three callers. Tier1 and the SID batch ran in
 * parallel and drained it, tier1 accounts 12–19 were never polled, and tier2
 * logged "Rate limit hit after 0" on every run.
 *
 * Now:
 *   - The window size comes from the x-rate-limit-limit / -remaining / -reset
 *     headers on each response. `fallbackLimit` is used only until the first
 *     response arrives.
 *   - Each pool gets a fixed share of that limit. One pool running out does not
 *     touch another pool's share. Tier1 keeps its share even when tier2 and the
 *     SID batch would happily use it.
 *   - The endpoint's real `remaining` is a hard stop for all pools. A 429 sets it
 *     to zero until the reset time X gave.
 *   - runCap() paces a pool across the window. Tier1 runs every 5 minutes, three
 *     times per 15-minute window, so one run must not spend the whole window's
 *     share.
 *
 * Pure bookkeeping: no fetch, no DB, injectable clock. Tested directly.
 */

export type XPool = "tier1" | "tier2" | "sid";

export const X_POOLS: readonly XPool[] = ["tier1", "tier2", "sid"];

export interface XRateBudgetOptions {
  shares: Record<XPool, number>;
  /** Window limit assumed before any response has carried x-rate-limit-limit. */
  fallbackLimit: number;
  /** Window length assumed when X has not told us the reset time. */
  windowMs: number;
  now?: () => number;
}

export interface XRateHeaders {
  limit?: string | null;
  remaining?: string | null;
  reset?: string | null; // epoch seconds
}

export interface XRateBudgetSnapshot {
  limit: number;
  limit_source: "header" | "fallback";
  endpoint_remaining: number | null;
  reset_at: string;
  pools: Record<XPool, { allowance: number; used: number; remaining: number }>;
}

function parseIntHeader(v: string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export class XRateBudget {
  private readonly shares: Record<XPool, number>;
  private readonly fallbackLimit: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  private headerLimit: number | null = null;
  private endpointRemaining: number | null = null;
  private resetAt = 0;
  /** Whether resetAt came from X (a header) or is our own guess. */
  private resetFromHeader = false;
  private used: Record<XPool, number> = { tier1: 0, tier2: 0, sid: 0 };

  constructor(opts: XRateBudgetOptions) {
    this.shares = opts.shares;
    this.fallbackLimit = opts.fallbackLimit;
    this.windowMs = opts.windowMs;
    this.now = opts.now ?? (() => Date.now());
  }

  get limit(): number {
    return this.headerLimit ?? this.fallbackLimit;
  }

  /** Start a fresh window if the current one has run out. */
  private roll(): void {
    const now = this.now();
    if (now >= this.resetAt) {
      this.used = { tier1: 0, tier2: 0, sid: 0 };
      // X resets `remaining` to the full limit at the reset time. Until a header
      // says otherwise, assume it did.
      this.endpointRemaining = null;
      this.resetAt = now + this.windowMs;
      this.resetFromHeader = false;
    }
  }

  allowance(pool: XPool): number {
    // At least one request per pool per window, so a small limit never starves
    // a pool completely.
    return Math.max(1, Math.floor(this.limit * this.shares[pool]));
  }

  poolRemaining(pool: XPool): number {
    this.roll();
    const own = Math.max(0, this.allowance(pool) - this.used[pool]);
    return this.endpointRemaining === null ? own : Math.min(own, this.endpointRemaining);
  }

  canSpend(pool: XPool): boolean {
    return this.poolRemaining(pool) > 0;
  }

  /** Count one request against `pool`. Call it for every request sent, whatever
   *  the answer was: X counts failed requests too. */
  record(pool: XPool): void {
    this.roll();
    this.used[pool]++;
    if (this.endpointRemaining !== null) {
      this.endpointRemaining = Math.max(0, this.endpointRemaining - 1);
    }
  }

  /** Take the window state from a response's x-rate-limit-* headers. */
  observeHeaders(h: XRateHeaders): void {
    const limit = parseIntHeader(h.limit);
    const remaining = parseIntHeader(h.remaining);
    const reset = parseIntHeader(h.reset);
    if (limit !== null && limit > 0) this.headerLimit = limit;
    if (reset !== null) {
      const resetMs = reset * 1000;
      if (this.resetFromHeader && resetMs > this.resetAt + 1000) {
        // X moved its reset time forward: it has started a new window, and our
        // per-pool counts belong to the old one. (When our resetAt was only a
        // guess, a different value from X is a correction, not a new window.)
        this.used = { tier1: 0, tier2: 0, sid: 0 };
      }
      this.resetAt = resetMs;
      this.resetFromHeader = true;
    }
    if (remaining !== null) this.endpointRemaining = remaining;
  }

  /** A 429: nothing more goes out until X's reset time. */
  observe429(h: XRateHeaders): void {
    this.observeHeaders(h);
    this.endpointRemaining = 0;
    if (parseIntHeader(h.reset) === null) {
      this.resetAt = Math.max(this.resetAt, this.now() + this.windowMs);
    }
  }

  /**
   * How many requests one run of `pool` may make, given that the pool runs every
   * `cadenceMs`. Spreads the pool's remaining share across the runs still left in
   * this window, so the first run of a window cannot take it all.
   *
   * `spentThisRun` is for recomputing mid-run (after the first response told us
   * the real limit): the result is still the cap for the whole run.
   */
  runCap(pool: XPool, cadenceMs: number, spentThisRun = 0): number {
    const left = this.poolRemaining(pool);
    if (left === 0) return spentThisRun;
    const runsLeft = Math.max(1, Math.ceil((this.resetAt - this.now()) / cadenceMs));
    return Math.max(spentThisRun + 1, Math.ceil((left + spentThisRun) / runsLeft));
  }

  snapshot(): XRateBudgetSnapshot {
    this.roll();
    const pools = {} as XRateBudgetSnapshot["pools"];
    for (const p of X_POOLS) {
      pools[p] = { allowance: this.allowance(p), used: this.used[p], remaining: this.poolRemaining(p) };
    }
    return {
      limit: this.limit,
      limit_source: this.headerLimit === null ? "fallback" : "header",
      endpoint_remaining: this.endpointRemaining,
      reset_at: new Date(this.resetAt).toISOString(),
      pools,
    };
  }
}

/** Pick `cap` items starting at `cursor`, wrapping. Returns the picked items and
 *  the cursor for the next run, which starts right after the last one polled. */
export function rotate<T>(items: readonly T[], cursor: number, cap: number): { picked: T[]; next: number } {
  const n = items.length;
  if (n === 0 || cap <= 0) return { picked: [], next: n === 0 ? 0 : cursor % n };
  const start = ((cursor % n) + n) % n;
  const k = Math.min(cap, n);
  const picked: T[] = [];
  for (let i = 0; i < k; i++) picked.push(items[(start + i) % n]);
  return { picked, next: (start + k) % n };
}
