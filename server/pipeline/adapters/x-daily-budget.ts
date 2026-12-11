/**
 * X daily post budget: a hard cap on posts read (what X bills) per UTC day.
 *
 * X is pay-per-use at about $0.005 a post read. Before this cap the only limit
 * was X's per-15-minute request window, which allows far more than we want to
 * spend: $20 went in about 5 days (~800 posts/day) and credits ran out on
 * 2026-12-10 (HTTP 402).
 *
 * The count is the persisted x_usage_daily row for the UTC day (x-twitter.ts
 * recordUsage), shared by all three pools, so a restart or deploy does not reset
 * it and it rolls over at 00:00 UTC.
 *
 *   - Tier 1 may read up to the full budget.
 *   - Tier 2 and the CFB school SID batch stop once the day's total reaches
 *     X_NON_TIER1_BUDGET_PCT of it, so they can never starve tier 1.
 *   - A request goes out only if a full page (its max_results) still fits under
 *     the pool's limit, so a response can never carry the day past it.
 *
 * Env:
 *   X_DAILY_POST_BUDGET     posts per UTC day, default 500; "off" disables the cap
 *   X_NON_TIER1_BUDGET_PCT  share tier 2 + SID may use, 0–100, default 70
 *
 * Pure: no fetch, no DB, no clock. Tested directly.
 */

export type XBudgetPool = "tier1" | "tier2" | "sid";

export const X_DAILY_POST_BUDGET_DEFAULT = 500;
export const X_NON_TIER1_BUDGET_PCT_DEFAULT = 70;

export interface XDailyBudgetConfig {
  /** Posts per UTC day, or null when X_DAILY_POST_BUDGET=off. */
  budget: number | null;
  /** Percent of the budget tier 2 + SID may use (0–100). */
  nonTier1Pct: number;
}

type Env = Record<string, string | undefined>;

export function xDailyBudgetConfig(env: Env = process.env): XDailyBudgetConfig {
  const raw = (env.X_DAILY_POST_BUDGET ?? "").trim();
  let budget: number | null = X_DAILY_POST_BUDGET_DEFAULT;
  if (/^off$/i.test(raw)) budget = null;
  else if (raw !== "") {
    const n = Number(raw);
    // Anything that isn't a positive number keeps the default rather than
    // silently disabling the cap: only "off" turns it off.
    if (Number.isFinite(n) && n > 0) budget = Math.floor(n);
  }

  const pctRaw = (env.X_NON_TIER1_BUDGET_PCT ?? "").trim();
  const pct = Number(pctRaw);
  const nonTier1Pct = pctRaw !== "" && Number.isFinite(pct) && pct >= 0 && pct <= 100
    ? pct
    : X_NON_TIER1_BUDGET_PCT_DEFAULT;

  return { budget, nonTier1Pct };
}

/** Posts the day's total may reach while this pool still polls; null = no cap. */
export function xPoolPostLimit(cfg: XDailyBudgetConfig, pool: XBudgetPool): number | null {
  if (cfg.budget === null) return null;
  if (pool === "tier1") return cfg.budget;
  return Math.floor((cfg.budget * cfg.nonTier1Pct) / 100);
}

/** True when a request for up to `pageSize` posts may go out for this pool. */
export function xBudgetAllows(
  cfg: XDailyBudgetConfig,
  pool: XBudgetPool,
  postsReadToday: number,
  pageSize: number,
): boolean {
  const limit = xPoolPostLimit(cfg, pool);
  if (limit === null) return true;
  return postsReadToday + pageSize <= limit;
}

/** "X posts read today: N / budget" — the Daily Ops line. */
export function formatXPostsReadLine(postsReadToday: number, cfg: XDailyBudgetConfig): string {
  if (cfg.budget === null) return `X posts read today: ${postsReadToday} / no budget (X_DAILY_POST_BUDGET=off)`;
  return `X posts read today: ${postsReadToday} / ${cfg.budget}`;
}
