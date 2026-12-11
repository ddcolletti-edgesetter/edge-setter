/**
 * Edge Setter — X/Twitter Adapter
 *
 * Source: X API v2 (Basic tier)
 * Auth: Bearer Token (app-only, read-only)
 *
 * Polls curated high-signal accounts for CFB and NFL breaking news.
 * Basic tier constraints:
 *   - 500k tweet reads/month (~16k/day)
 *   - 15-minute rate limit windows
 *   - Recent search: last 7 days only
 *   - No real-time filtered stream (Pro only)
 *
 * Strategy:
 *   - Tier 1 nationals: fast cycle, every 5 min in active hours (ingestion.ts)
 *   - Tier 2 beats: standard cycle, every 15 min inside the tier2 window
 *   - CFB school SID accounts (cfb-school-sid.ts) fetch through fetchRecentTweets
 *   - search/recent with since_id per handle (persisted in x_since_ids), so each
 *     call returns only posts newer than the last one seen — usually none
 *   - Request budget comes from the x-rate-limit-* headers and is split into
 *     tier1 / tier2 / sid pools (x-rate-budget.ts); each tier rotates its
 *     starting account so a short budget still reaches every account
 *   - HTTP 402 (credits depleted) stops the cycle and pauses all X polling
 *   - Dedupe by tweet id, seeded at boot from stored x_* raw_events
 *   - Cross-references: if same player/event seen from 2+ sources → confidence bump
 *   - Cost: posts read per UTC day × X_POST_READ_UNIT_USD, logged after each run
 *   - First read of a handle (no since_id): start_time = now − X_MAX_POST_AGE_HOURS
 *     (default 48), and older posts are dropped by their own published time
 *   - Tier2 does at most X_TIER2_FIRST_READS_PER_RUN (default 8) first reads a run
 *   - Every run logs reads / matched / created / dropped by reason (also the SID batch)
 *   - Daily post budget (x-daily-budget.ts): X_DAILY_POST_BUDGET posts read per UTC
 *     day (default 500, "off" disables), counted in the persisted x_usage_daily row.
 *     Tier2 + SID stop at X_NON_TIER1_BUDGET_PCT (default 70) of it; tier1 polls to
 *     100%. Spent budget logs one warning per UTC day and never touches the 402 path.
 */

import {
  insertRawEvent,
  getRawEvents,
  loadXSinceIds,
  saveXSinceId,
  deleteXSinceId,
  loadStoredXTweetIds,
  addXUsage,
  getXUsage,
} from "../store";
import { createHash } from "crypto";
import {
  ALL_NFL_SOURCES,
  ALL_CFB_SOURCES,
  getSourceByHandle,
  ALL_SOURCES,
  invalidXHandles,
  type XSourceAccount,
} from "./x-source-manifest";
import { XRateBudget, type XPool, type XRateBudgetSnapshot } from "./x-rate-budget";
import { POWER4_SOURCES } from "./cfb-school-sources";
import { xDailyBudgetConfig, xBudgetAllows, xPoolPostLimit, type XDailyBudgetConfig } from "./x-daily-budget";

const BEARER_TOKEN = process.env.TWITTER_BEARER_TOKEN;
const X_API_BASE   = "https://api.twitter.com/2";

function envNumber(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// ─── Request budget ───────────────────────────────────────────────────────────
// One X endpoint (search/recent), one per-app window, three pools. See
// x-rate-budget.ts for why. Tier1 has the largest share and never loses it to
// tier2 or the SID batch.

const WINDOW_MS = 15 * 60 * 1000;
export const X_POOL_CADENCE_MS: Record<XPool, number> = {
  tier1: 5 * 60 * 1000,   // fast cycle
  sid:   5 * 60 * 1000,   // fast cycle
  tier2: 15 * 60 * 1000,  // standard cycle
};

const _budget = new XRateBudget({
  shares: { tier1: 0.6, tier2: 0.25, sid: 0.15 },
  // Used only until the first response carries x-rate-limit-limit.
  fallbackLimit: envNumber("X_RATE_LIMIT_FALLBACK", 15),
  windowMs: WINDOW_MS,
});

/** Budget check for the CFB school SID X polling, which fetches through this
 *  module but has its own pool. */
export function xSearchRateLimited(pool: XPool = "sid"): boolean {
  return !BEARER_TOKEN || isXUsageCapped() || !_budget.canSpend(pool) || xDailyBudgetBlocks(pool);
}

function rateHeaders(res: Response) {
  return {
    limit:     res.headers.get("x-rate-limit-limit"),
    remaining: res.headers.get("x-rate-limit-remaining"),
    reset:     res.headers.get("x-rate-limit-reset"),
  };
}

// ─── Usage cap (HTTP 402) ─────────────────────────────────────────────────────
// A 402 means the account is out of credits. Every request after it fails the
// same way, so the cycle stops at the first one and nothing else goes out until
// the retry time. Then one request probes; if it succeeds the cap clears.
// Logged at error level at most once an hour, and visible on
// GET /api/admin/ops-dashboard as x_api.usage_cap.

const USAGE_CAP_RETRY_MS = envNumber("X_USAGE_CAP_RETRY_MIN", 15) * 60 * 1000;
const USAGE_CAP_LOG_EVERY_MS = 60 * 60 * 1000;

export interface XUsageCapState {
  active: boolean;
  first_seen_at: string | null;  // start of the current outage
  last_seen_at: string | null;   // most recent 402
  retry_at: string | null;       // next probe allowed at
  hits: number;                  // 402s in the current outage
  detail: string | null;         // body snippet from the last 402
}

const _usageCap = {
  active: false,
  firstSeenAt: 0,
  lastSeenAt: 0,
  retryAt: 0,
  hits: 0,
  lastLoggedAt: 0,
  detail: null as string | null,
};

function isXUsageCapped(now = Date.now()): boolean {
  return _usageCap.active && now < _usageCap.retryAt;
}

function noteUsageCap(username: string, body: string): void {
  const now = Date.now();
  if (!_usageCap.active) { _usageCap.firstSeenAt = now; _usageCap.hits = 0; }
  _usageCap.active = true;
  _usageCap.lastSeenAt = now;
  _usageCap.retryAt = now + USAGE_CAP_RETRY_MS;
  _usageCap.hits++;
  _usageCap.detail = body.slice(0, 200);
  if (now - _usageCap.lastLoggedAt >= USAGE_CAP_LOG_EVERY_MS) {
    _usageCap.lastLoggedAt = now;
    // Render sets a line's level from an ERROR token in the text, not from the
    // stream: without it this console.error showed as level=info (2026-12-07).
    console.error(
      `[x-twitter] ERROR USAGE_CAP (402): X API credits depleted — all X polling paused, next probe ${new Date(_usageCap.retryAt).toISOString()}. ` +
      `Outage since ${new Date(_usageCap.firstSeenAt).toISOString()}, ${_usageCap.hits} hit(s). ` +
      `Last account: ${username}. Body: ${_usageCap.detail}`,
    );
  }
}

function clearUsageCap(): void {
  if (!_usageCap.active) return;
  console.log(`[x-twitter] USAGE_CAP cleared — X API answered 200 after an outage since ${new Date(_usageCap.firstSeenAt).toISOString()}`);
  _usageCap.active = false;
  _usageCap.hits = 0;
  _usageCap.detail = null;
  _usageCap.lastLoggedAt = 0;
}

export function getXUsageCapState(): XUsageCapState {
  const iso = (t: number) => (t ? new Date(t).toISOString() : null);
  return {
    active: _usageCap.active,
    first_seen_at: _usageCap.active ? iso(_usageCap.firstSeenAt) : null,
    last_seen_at: iso(_usageCap.lastSeenAt),
    retry_at: _usageCap.active ? iso(_usageCap.retryAt) : null,
    hits: _usageCap.hits,
    detail: _usageCap.detail,
  };
}

// ─── Fetch-outcome metrics ──────────────────────────────────────────────────────
// Tally WHY fetches fail so a broken token / depleted credits / rate cap is
// legible in logs and health checks instead of vanishing into empty arrays.
export interface XFetchStats {
  ok: number;             // 200 with >=1 tweet
  empty: number;          // 200 with zero tweets
  no_token: number;       // TWITTER_BEARER_TOKEN unset
  rate_limited: number;   // 429, or skipped because the pool/endpoint budget is spent
  auth_error: number;     // 401 / 403 — token rejected / forbidden
  usage_cap: number;      // 402 — credits depleted / billing
  usage_cap_skipped: number; // not sent because a 402 is still in effect
  daily_budget_skipped: number; // not sent because the day's post budget is spent (not a 402)
  http_error: number;     // other non-2xx
  network_error: number;  // fetch threw
  last_error?: string;    // most recent classified failure + body snippet
}

const _fetchStats: XFetchStats = {
  ok: 0, empty: 0, no_token: 0, rate_limited: 0,
  auth_error: 0, usage_cap: 0, usage_cap_skipped: 0, daily_budget_skipped: 0, http_error: 0, network_error: 0,
};

export function getXFetchStats(): XFetchStats { return { ..._fetchStats }; }

/** Human-readable failure class for a non-2xx X API response. */
function classifyXStatus(status: number, body: string): string {
  if (status === 401) return "AUTH_INVALID (401) — bearer token rejected; regenerate it";
  if (status === 403) return "FORBIDDEN (403) — app suspended or wrong access tier";
  if (status === 402 || /credits.?depleted|usage.?cap/i.test(body))
    return "USAGE_CAP (402) — X API credits depleted / billing; NOT a token issue";
  if (status === 429) return "RATE_LIMITED (429)";
  return `HTTP_${status}`;
}

// ─── Persistent state: since_id per handle + stored tweet ids ─────────────────
// Loaded from pipeline.db on the first fetch of the process.

const _seenTweetIds = new Set<string>();
let _sinceIds = new Map<string, string>();
let _stateLoaded = false;
/** Handles this process has already read once without a since_id. An account
 *  with no post inside the first-read window never gets a since_id; without
 *  this it would count as a first read on every run and hold a slot of the
 *  first-read cap forever. */
const _firstReadDone = new Set<string>();

/** How far back stored tweet_ids are loaded for restart dedupe. search/recent
 *  only reaches back 7 days, so older tweets cannot come back anyway. */
const SEEN_LOOKBACK_MS = 8 * 24 * 60 * 60 * 1000;
/** search/recent rejects a since_id outside its 7-day window. Drop ours a bit
 *  before that. */
const SINCE_ID_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000 - 4 * 60 * 60 * 1000;
const TWITTER_EPOCH_MS = 1288834974657;

/** Creation time encoded in a tweet id (snowflake), or null if it isn't one. */
export function tweetIdTimeMs(id: string): number | null {
  if (!/^\d{1,20}$/.test(id)) return null;
  try {
    return Number(BigInt(id) >> BigInt(22)) + TWITTER_EPOCH_MS;
  } catch { return null; }
}

function idGreater(a: string, b: string): boolean {
  try { return BigInt(a) > BigInt(b); } catch { return a > b; }
}

function ensureXStateLoaded(): void {
  if (_stateLoaded) return;
  _stateLoaded = true;
  try {
    _sinceIds = loadXSinceIds();
    const ids = loadStoredXTweetIds(new Date(Date.now() - SEEN_LOOKBACK_MS).toISOString());
    for (const id of ids) _seenTweetIds.add(id);
    console.log(`[x-twitter] state loaded: ${_sinceIds.size} since_id(s), ${ids.size} stored tweet id(s) for dedupe`);
  } catch (err: any) {
    console.warn(`[x-twitter] could not load since_id / tweet-id state: ${err.message}`);
  }
}

function sinceIdFor(handleKey: string): string | null {
  const id = _sinceIds.get(handleKey);
  if (!id) return null;
  const t = tweetIdTimeMs(id);
  if (t !== null && Date.now() - t > SINCE_ID_MAX_AGE_MS) {
    _sinceIds.delete(handleKey);
    try { deleteXSinceId(handleKey); } catch { /* best effort */ }
    return null;
  }
  return id;
}

function handleKeyOf(username: string): string {
  return username.replace(/^@/, "").toLowerCase();
}

/** True when the next fetch for this handle would be its first read: no
 *  since_id, and not already read once by this process. */
export function isFirstReadHandle(username: string): boolean {
  ensureXStateLoaded();
  const key = handleKeyOf(username);
  return !sinceIdFor(key) && !_firstReadDone.has(key);
}

// ─── First-read age gate ──────────────────────────────────────────────────────
// A fetch without a since_id returns the account's latest page however old it
// is. On 2026-12-07 tier2's first run stored posts from Dec 1–2 as new
// raw_events, and their signals and situations took the ingest time (signal_time
// = received_at, situation occurred_at = raw.created_at). So a first read asks X
// only for posts inside the window (start_time: older ones are neither returned
// nor billed) and drops anything older by the post's own published time.

/** search/recent's start_time must be inside its 7-day window. */
const FIRST_READ_MAX_WINDOW_HOURS = 7 * 24 - 1;

export function xMaxPostAgeHours(): number {
  return Math.min(envNumber("X_MAX_POST_AGE_HOURS", 48), FIRST_READ_MAX_WINDOW_HOURS);
}

/** A post's published time: created_at, else the time in its snowflake id. */
export function postTimeMs(t: Pick<XTweet, "id" | "created_at">): number | null {
  const parsed = t.created_at ? Date.parse(t.created_at) : NaN;
  if (Number.isFinite(parsed)) return parsed;
  return tweetIdTimeMs(t.id);
}

/** X wants YYYY-MM-DDTHH:mm:ssZ (no milliseconds). */
function xTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function advanceSinceId(handleKey: string, newestId: string): void {
  const cur = _sinceIds.get(handleKey);
  if (cur && !idGreater(newestId, cur)) return;
  _sinceIds.set(handleKey, newestId);
  try { saveXSinceId(handleKey, newestId); } catch (err: any) {
    console.warn(`[x-twitter] could not persist since_id for ${handleKey}: ${err.message}`);
  }
}

// ─── Usage + cost estimate ────────────────────────────────────────────────────
// X bills reads per post returned. With since_id, an empty response returns no
// posts. Unit price is configurable; check it against the X developer console.

export const X_POST_READ_UNIT_USD = envNumber("X_POST_READ_UNIT_USD", 0.005);

const _usage = { day: "", posts: 0, requests: 0 };

function utcDay(t = Date.now()): string {
  return new Date(t).toISOString().slice(0, 10);
}

function syncUsageDay(): void {
  const day = utcDay();
  if (_usage.day === day) return;
  if (_usage.day) logXCostEstimate("day closed");
  _usage.day = day;
  try {
    const row = getXUsage(day);
    _usage.posts = row.posts_read;
    _usage.requests = row.requests;
  } catch { _usage.posts = 0; _usage.requests = 0; }
}

function recordUsage(posts: number): void {
  syncUsageDay();
  _usage.posts += posts;
  _usage.requests += 1;
  try { addXUsage(_usage.day, posts, 1); } catch { /* the log line still has the in-memory count */ }
}

// ─── Daily post budget ────────────────────────────────────────────────────────
// A hard cap on posts read per UTC day (see x-daily-budget.ts). It reads the
// same persisted counter as the cost estimate, so a deploy does not reset it.
// Spent budget is not an outage: it never sets _usageCap, logs one warning per
// UTC day per stage, and polling resumes by itself when the day rolls over.

/** search/recent page size for a request, as sent (minimum 10, maximum 100). */
function pageSizeFor(maxResults?: number): number {
  return Math.max(10, Math.min(maxResults ?? 10, 100));
}

const _budgetWarned = { day: "", nonTier1: false, tier1: false };

function noteDailyBudgetSpent(cfg: XDailyBudgetConfig, pool: XPool): void {
  if (_budgetWarned.day !== _usage.day) {
    _budgetWarned.day = _usage.day;
    _budgetWarned.nonTier1 = false;
    _budgetWarned.tier1 = false;
  }
  const stage = pool === "tier1" ? "tier1" : "nonTier1";
  if (_budgetWarned[stage]) return;
  _budgetWarned[stage] = true;
  const limit = xPoolPostLimit(cfg, pool);
  if (stage === "tier1") {
    console.warn(
      `[x-twitter] WARN daily post budget spent: ${_usage.posts} of ${cfg.budget} posts read on ${_usage.day} UTC ` +
      `(X_DAILY_POST_BUDGET) — all X polling stopped until 00:00 UTC. Not a 402; no outage alert.`,
    );
  } else {
    console.warn(
      `[x-twitter] WARN daily post budget: tier-2 and SID stopped for the rest of ${_usage.day} UTC — ` +
      `${_usage.posts} posts read, their limit is ${limit} (${cfg.nonTier1Pct}% of ${cfg.budget}, X_NON_TIER1_BUDGET_PCT). ` +
      `Tier-1 keeps polling up to ${cfg.budget}.`,
    );
  }
}

/** True when the day's post budget leaves no room for a `pageSize` request from
 *  this pool. Logs the one warning for the day when it first says so. */
export function xDailyBudgetBlocks(pool: XPool, pageSize = 10): boolean {
  const cfg = xDailyBudgetConfig();
  if (cfg.budget === null) return false;
  syncUsageDay();
  if (xBudgetAllows(cfg, pool, _usage.posts, pageSize)) return false;
  noteDailyBudgetSpent(cfg, pool);
  return true;
}

export function getXUsageToday(): { day: string; posts_read: number; requests: number; unit_price_usd: number; est_cost_usd: number } {
  syncUsageDay();
  return {
    day: _usage.day,
    posts_read: _usage.posts,
    requests: _usage.requests,
    unit_price_usd: X_POST_READ_UNIT_USD,
    est_cost_usd: Math.round(_usage.posts * X_POST_READ_UNIT_USD * 100) / 100,
  };
}

export function logXCostEstimate(note = ""): void {
  const u = _usage.day ? { day: _usage.day, posts: _usage.posts, requests: _usage.requests } : null;
  if (!u) return;
  const cost = (u.posts * X_POST_READ_UNIT_USD).toFixed(3);
  console.log(
    `[x-twitter] cost estimate ${u.day} UTC${note ? ` (${note})` : ""}: ${u.posts} posts read × $${X_POST_READ_UNIT_USD} = $${cost} ` +
    `(${u.requests} requests)`,
  );
}

export interface XApiStatus {
  usage_cap: XUsageCapState;
  budget: XRateBudgetSnapshot;
  usage_today: ReturnType<typeof getXUsageToday>;
  fetch_stats: XFetchStats;
  token_present: boolean;
}

/** For GET /api/admin/ops-dashboard (field x_api). */
export function getXApiStatus(): XApiStatus {
  return {
    usage_cap: getXUsageCapState(),
    budget: _budget.snapshot(),
    usage_today: getXUsageToday(),
    fetch_stats: getXFetchStats(),
    token_present: !!BEARER_TOKEN,
  };
}

// ─── X API fetch ──────────────────────────────────────────────────────────────

export interface XTweet {
  id: string;
  text: string;
  created_at: string;
  author_id: string;
  author_username?: string;
}

interface XTimelineResponse {
  data?: XTweet[];
  meta?: { newest_id?: string; oldest_id?: string; result_count: number };
  errors?: Array<{ message: string }>;
}

/** One fetch, with what it cost and what the first-read age gate removed. */
export interface XFetchResult {
  /** Posts handed to the caller (after the first-read age gate). */
  tweets: XTweet[];
  /** Posts X returned, i.e. billed. */
  read: number;
  /** Posts dropped by the first-read age gate (counted in `read`). */
  tooOld: number;
  /** The request went out without a since_id. */
  firstRead: boolean;
  /** A request was actually sent (false when skipped for budget/cap/token). */
  requested: boolean;
}

const NOT_SENT = (): XFetchResult => ({ tweets: [], read: 0, tooOld: 0, firstRead: false, requested: false });

export async function fetchRecentTweets(
  username: string,
  opts: { pool?: XPool; maxResults?: number } = {},
): Promise<XTweet[]> {
  return (await fetchRecentTweetsDetailed(username, opts)).tweets;
}

export async function fetchRecentTweetsDetailed(
  username: string,
  opts: { pool?: XPool; maxResults?: number } = {},
): Promise<XFetchResult> {
  const pool = opts.pool ?? "sid";
  if (!BEARER_TOKEN) { _fetchStats.no_token++; return NOT_SENT(); }
  if (isXUsageCapped()) { _fetchStats.usage_cap_skipped++; return NOT_SENT(); }
  if (!_budget.canSpend(pool)) { _fetchStats.rate_limited++; return NOT_SENT(); }
  if (xDailyBudgetBlocks(pool, pageSizeFor(opts.maxResults))) { _fetchStats.daily_budget_skipped++; return NOT_SENT(); }

  ensureXStateLoaded();
  const handleKey = handleKeyOf(username);
  const sinceId = sinceIdFor(handleKey);
  const firstRead = !sinceId;
  const sent: XFetchResult = { tweets: [], read: 0, tooOld: 0, firstRead, requested: true };
  const ageCutoffMs = Date.now() - xMaxPostAgeHours() * 60 * 60 * 1000;

  try {
    const params = new URLSearchParams({
      query: `from:${username} -is:retweet -is:reply`,
      // search/recent's minimum is 10, so a first read cannot ask for a smaller
      // page; start_time below bounds it by age instead.
      max_results: String(pageSizeFor(opts.maxResults)),
      "tweet.fields": "created_at,author_id",
    });
    if (sinceId) params.set("since_id", sinceId);
    else params.set("start_time", xTimestamp(ageCutoffMs));

    const res = await fetch(
      `${X_API_BASE}/tweets/search/recent?${params}`,
      { headers: { Authorization: `Bearer ${BEARER_TOKEN}` } }
    );
    _budget.record(pool);

    if (res.status === 429) {
      _budget.observe429(rateHeaders(res));
      _fetchStats.rate_limited++;
      recordUsage(0);
      console.warn(`[x-twitter] Rate limited (429) fetching tweets for ${username} — endpoint paused until ${_budget.snapshot().reset_at}`);
      return sent;
    }
    _budget.observeHeaders(rateHeaders(res));

    if (!res.ok) {
      // Read the body: X returns a JSON problem doc whose title/detail explains
      // WHY (e.g. {"detail":"credits depleted"}).
      let body = "";
      try { body = await res.text(); } catch { /* ignore */ }
      recordUsage(0);
      const reason = classifyXStatus(res.status, body);
      _fetchStats.last_error = `${reason} :: ${body.slice(0, 200)}`;
      if (res.status === 402 || /credits.?depleted|usage.?cap/i.test(body)) {
        _fetchStats.usage_cap++;
        noteUsageCap(username, body);  // logs at error level, hourly
        return sent;
      }
      if (res.status === 401 || res.status === 403) _fetchStats.auth_error++;
      else _fetchStats.http_error++;
      if (res.status === 400 && sinceId && /since_id/i.test(body)) {
        // X refused our since_id (e.g. too old). Forget it; next poll starts fresh.
        _sinceIds.delete(handleKey);
        try { deleteXSinceId(handleKey); } catch { /* best effort */ }
      }
      console.warn(`[x-twitter] ${reason} for ${username} — ${body.slice(0, 200)}`);
      return sent;
    }

    clearUsageCap();
    const data = await res.json() as XTimelineResponse;
    const tweets = (data.data ?? []).map(t => ({ ...t, author_username: username }));
    recordUsage(tweets.length);
    if (tweets.length === 0) _fetchStats.empty++; else _fetchStats.ok++;

    // since_id advances past every post returned, including ones the age gate
    // drops below, so they are not read (and paid for) again.
    const newest = data.meta?.newest_id
      ?? tweets.reduce<string | null>((m, t) => (m === null || idGreater(t.id, m) ? t.id : m), null);
    if (newest) advanceSinceId(handleKey, newest);
    if (firstRead) _firstReadDone.add(handleKey);

    sent.read = tweets.length;
    sent.tweets = firstRead
      ? tweets.filter(t => {
          const at = postTimeMs(t);
          // Unknown age on a first read: cannot show it is recent, so drop it.
          return at !== null && at >= ageCutoffMs;
        })
      : tweets;
    sent.tooOld = tweets.length - sent.tweets.length;
    return sent;
  } catch (err: any) {
    _fetchStats.network_error++;
    _fetchStats.last_error = `NETWORK :: ${err.message}`;
    console.warn(`[x-twitter] Network error for ${username}: ${err.message}`);
    return sent;
  }
}

// ─── Signal classification ────────────────────────────────────────────────────

const ELIGIBILITY_PATTERNS = [
  /\beligib(?:le|ility)\b/i,
  /\bwaiver\b/i,
  /\breinstate(?:d|ment)?\b/i,
  /\bcleared\s+to\s+play\b/i,
  /\bgranted\s+eligibility\b/i,
  /\bncaa\s+approv(?:ed|al)\b/i,
  /\btransfer\s+waiver\b/i,
  /\bimmediate(?:ly)?\s+eligible\b/i,
];

const COACHING_PATTERNS = [
  /\b(?:named|hired)\s+(?:as\s+)?(?:head\s+)?coach\b/i,
  /\bcoaching\s+change\b/i,
  /\bfired\b/i,
  /\bparts\s+ways\b/i,
  /\bresign(?:s|ed|ing)?\b/i,
  /\bhead\s+coach(?:ing)?\b/i,
];

const TRANSFER_PATTERNS = [
  /\benter(?:s|ed|ing)?\s+(?:the\s+)?transfer\s+portal\b/i,
  /\bcommitt(?:s|ed)?\s+to\b/i,
  /\bdecommitt(?:s|ed)?\b/i,
  /\btransferr(?:ed|ing)?\b/i,
];

const INJURY_PATTERNS = [
  /\binjur(?:ed|y|ies)\b/i,
  /\btorn\s+(?:acl|mcl|achilles)\b/i,
  /\bout\s+(?:for\s+)?(?:season|year|game|sunday|monday|tonight)\b/i,
  /\bdoubtful\b/i,
  /\bquestionable\b/i,
  /\bsurger(?:y|ies)\b/i,
  /\bfractur(?:ed|e)\b/i,
  /\bplace(?:d)?\s+on\s+(?:the\s+)?(?:ir|il|injured\s+reserve)\b/i,
];

const TRANSACTION_PATTERNS = [
  /\btrad(?:ed|e)\b/i,
  /\bsign(?:ed|s|ing)\b/i,
  /\breleas(?:ed|e)\b/i,
  /\bcut\b/i,
  /\bwaiv(?:ed|er)\b/i,
  /\bfree\s+agent\b/i,
  /\bextension\b/i,
  /\bcontract\b/i,
  /\bdraft(?:ed)?\b/i,
];

const LINEUP_PATTERNS = [
  /\bstarting\b/i,
  /\bstarter\b/i,
  /\bdepth\s+chart\b/i,
  /\bscratched\b/i,
  /\bactive\b/i,
  /\binactive\b/i,
  /\bgame\s+time\s+decision\b/i,
  /\bgtd\b/i,
];

// High-impact position keywords — raise confidence floor
const HIGH_IMPACT_POSITIONS = [
  /\bQB\b/, /\bquarterback\b/i,
  /\bRB\b/, /\brunning\s+back\b/i,
  /\bWR1\b/, /\bstar\s+receiver\b/i,
  /\bcoach\b/i,
  /\bhead\s+coach\b/i,
];

type EventType = "eligibility_ruling" | "coaching_change" | "transaction" | "injury_update" | "lineup_change";

interface ClassifiedTweet {
  eventType: EventType;
  confidence: number;
  signalType: string;
  isHighImpact: boolean;
}

function classifyTweet(text: string, source: XSourceAccount): ClassifiedTweet {
  const isHighImpact = HIGH_IMPACT_POSITIONS.some(p => p.test(text));
  const tierBonus = source.tier === "tier1" ? 10 : source.tier === "tier2" ? 5 : 0;

  if (ELIGIBILITY_PATTERNS.some(p => p.test(text))) {
    return { eventType: "eligibility_ruling", confidence: Math.min(95, 90 + tierBonus), signalType: "eligibility_ruling", isHighImpact: true };
  }
  if (COACHING_PATTERNS.some(p => p.test(text))) {
    return { eventType: "coaching_change", confidence: Math.min(95, 82 + tierBonus), signalType: "coaching_change", isHighImpact: true };
  }
  if (INJURY_PATTERNS.some(p => p.test(text))) {
    const base = isHighImpact ? 80 : 72;
    return { eventType: "injury_update", confidence: Math.min(95, base + tierBonus), signalType: "injury_update", isHighImpact };
  }
  if (LINEUP_PATTERNS.some(p => p.test(text))) {
    return { eventType: "lineup_change", confidence: Math.min(90, 72 + tierBonus), signalType: "lineup_change", isHighImpact };
  }
  if (TRANSACTION_PATTERNS.some(p => p.test(text))) {
    return { eventType: "transaction", confidence: Math.min(92, 75 + tierBonus), signalType: "transaction", isHighImpact };
  }
  if (TRANSFER_PATTERNS.some(p => p.test(text))) {
    return { eventType: "transaction", confidence: Math.min(88, 78 + tierBonus), signalType: "transfer_portal", isHighImpact: false };
  }

  // Doesn't match any signal pattern — not worth storing
  return { eventType: "transaction", confidence: 0, signalType: "noise", isHighImpact: false };
}

function extractPlayerName(text: string): string | null {
  const patterns = [
    /([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\s+(?:is\s+)?(?:out|injured|traded|signs?|signed|committed?|enters?|granted|cleared|hired|fired)/,
    /(?:^|\n)([A-Z][a-z]+\s+[A-Z][a-z]+)\s+(?:has|is|will)/,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m) return m[1];
  }
  return null;
}

function extractTeam(text: string, source: XSourceAccount): string | null {
  // If source covers specific teams, check those first
  if (source.teams?.length === 1) return source.teams[0];

  // Common team abbreviations in tweet text
  const teamPatterns: [RegExp, string][] = [
    [/\b(Chiefs|KC)\b/i, "KC"], [/\b(Eagles|PHI)\b/i, "PHI"],
    [/\b(49ers|SF)\b/i, "SF"], [/\b(Bills|BUF)\b/i, "BUF"],
    [/\b(Cowboys|DAL)\b/i, "DAL"], [/\b(Ravens|BAL)\b/i, "BAL"],
    [/\b(Bengals|CIN)\b/i, "CIN"], [/\b(Rams|LAR)\b/i, "LAR"],
    [/\b(Dolphins|MIA)\b/i, "MIA"], [/\b(Packers|GB)\b/i, "GB"],
    [/\b(Lions|DET)\b/i, "DET"], [/\b(Bears|CHI)\b/i, "CHI"],
    [/\b(Vikings|MIN)\b/i, "MIN"], [/\b(Steelers|PIT)\b/i, "PIT"],
    [/\b(Browns|CLE)\b/i, "CLE"], [/\b(Texans|HOU)\b/i, "HOU"],
    [/\b(Colts|IND)\b/i, "IND"], [/\b(Jaguars|JAX)\b/i, "JAX"],
    [/\b(Titans|TEN)\b/i, "TEN"], [/\b(Broncos|DEN)\b/i, "DEN"],
    [/\b(Raiders|LV)\b/i, "LV"], [/\b(Chargers|LAC)\b/i, "LAC"],
    [/\b(Patriots|NE)\b/i, "NE"], [/\b(Jets|NYJ)\b/i, "NYJ"],
    [/\b(Giants|NYG)\b/i, "NYG"], [/\b(Commanders|WSH)\b/i, "WSH"],
    [/\b(Falcons|ATL)\b/i, "ATL"], [/\b(Panthers|CAR)\b/i, "CAR"],
    [/\b(Saints|NO)\b/i, "NO"], [/\b(Buccaneers|TB)\b/i, "TB"],
    [/\b(Seahawks|SEA)\b/i, "SEA"], [/\b(Cardinals|ARI)\b/i, "ARI"],
    // CFB
    [/\bAlabama\b/i, "ALA"], [/\bGeorgia\b/i, "UGA"],
    [/\bOhio\s+State\b/i, "OSU"], [/\bMichigan\b/i, "MICH"],
    [/\bTexas\s+A&M\b/i, "TAMU"], [/\bLSU\b/i, "LSU"],
    [/\bTennessee\b/i, "TENN"], [/\bOle\s+Miss\b/i, "MISS"],
    [/\bTexas\s+Tech\b/i, "TTU"], [/\bClemson\b/i, "CLEM"],
    [/\bFlorida\s+State\b/i, "FSU"], [/\bPenn\s+State\b/i, "PSU"],
  ];

  for (const [pattern, abbr] of teamPatterns) {
    if (pattern.test(text)) return abbr;
  }
  return null;
}

// ─── Dedup ────────────────────────────────────────────────────────────────────

// _seenTweetIds (above) holds every tweet id this process has handled, seeded at
// first fetch with the tweet_ids already stored for x_* sources.

function tweetHash(tweetId: string): string {
  return createHash("sha1").update(tweetId).digest("hex").substring(0, 16);
}

// ─── Cross-source corroboration ───────────────────────────────────────────────

function checkCorroboration(
  playerName: string | null,
  signalType: string,
  recentEvents: any[],
  excludeOutlet: string | null = null,
): boolean {
  if (!playerName) return false;
  return recentEvents.some(e => {
    const payload = e.payload as any;
    if (!(
      e.player === playerName &&
      payload?.signal_type === signalType &&
      (payload?.on3_feed !== undefined ||
       payload?.sports247_feed !== undefined ||
       payload?.source_type === "rss")
    )) {
      return false;
    }
    // Guard against false corroboration: an insider's outlet republishing
    // their own reporting on the wire (e.g. Schefter on X + ESPN NFL RSS)
    // is the same underlying source, not independent confirmation. Skip
    // any RSS item whose feed-level label matches the insider's outlet.
    if (excludeOutlet) {
      const labels: string[] = payload?.source_labels ?? [];
      const sameOutlet = labels.some((l: string) =>
        l.toLowerCase().includes(excludeOutlet.toLowerCase())
      );
      if (sameOutlet) return false;
    }
    return true;
  });
}

// ─── Per-cycle read accounting ────────────────────────────────────────────────
// Every post X returns is billed. Each one ends up created or dropped for one
// reason, and the totals are logged every cycle at info level, so posts read
// and paid for can't vanish without a trace (the 2026-12-07 SID batch read 40
// posts a cycle and logged nothing about them). reads = created + Σ dropped.

export type XDropReason =
  | "too_old"       // first read, published before X_MAX_POST_AGE_HOURS
  | "seen"          // tweet id already handled (this process or stored)
  | "duplicate"     // dedup hash already among unprocessed raw events
  | "no_pattern"    // no signal pattern matched
  | "ticket"        // SID: ticketing post
  | "store_failed"; // matched, but the insert failed

const DROP_ORDER: XDropReason[] = ["too_old", "seen", "duplicate", "no_pattern", "ticket", "store_failed"];

export interface XReadTally {
  requests: number;
  reads: number;
  matched: number;
  created: number;
  dropped: Partial<Record<XDropReason, number>>;
}

export function newXReadTally(): XReadTally {
  return { requests: 0, reads: 0, matched: 0, created: 0, dropped: {} };
}

export function addXDrop(t: XReadTally, reason: XDropReason, n = 1): void {
  if (n > 0) t.dropped[reason] = (t.dropped[reason] ?? 0) + n;
}

export function mergeXReadTally(into: XReadTally, from: XReadTally): void {
  into.requests += from.requests;
  into.reads += from.reads;
  into.matched += from.matched;
  into.created += from.created;
  for (const r of DROP_ORDER) addXDrop(into, r, from.dropped[r] ?? 0);
}

export function droppedTotal(t: XReadTally): number {
  return DROP_ORDER.reduce((n, r) => n + (t.dropped[r] ?? 0), 0);
}

/** One info line: requests, reads, matched, created, dropped by reason. */
export function formatXReadTally(prefix: string, label: string, t: XReadTally, extra = ""): string {
  const parts = DROP_ORDER.filter(r => (t.dropped[r] ?? 0) > 0).map(r => `${r} ${t.dropped[r]}`);
  return `${prefix} ${label} reads: ${t.requests} requests, ${t.reads} posts read · ${t.matched} matched · ` +
    `${t.created} created · ${droppedTotal(t)} dropped${parts.length ? ` (${parts.join(", ")})` : ""}${extra}`;
}

// ─── Poll one account ─────────────────────────────────────────────────────────

async function pollAccount(
  source: XSourceAccount,
  recentEvents: any[],
  seenHashes: Set<string>,
  pool: XPool,
): Promise<{ created: number; skipped: number; noise: number; tally: XReadTally }> {
  const fetched = await fetchRecentTweetsDetailed(source.handle, { pool });
  const tally = newXReadTally();
  tally.requests = fetched.requested ? 1 : 0;
  tally.reads = fetched.read;
  addXDrop(tally, "too_old", fetched.tooOld);
  const tweets = fetched.tweets;
  if (tweets.length === 0) return { created: 0, skipped: 0, noise: 0, tally };

  for (const tweet of tweets) {
    if (_seenTweetIds.has(tweet.id)) { addXDrop(tally, "seen"); continue; }

    const hash = tweetHash(tweet.id);
    if (seenHashes.has(hash)) { addXDrop(tally, "duplicate"); continue; }

    const classified = classifyTweet(tweet.text, source);

    // Skip noise — no matching signal pattern
    if (classified.signalType === "noise" || classified.confidence === 0) {
      addXDrop(tally, "no_pattern");
      _seenTweetIds.add(tweet.id);
      continue;
    }
    tally.matched++;

    const player = extractPlayerName(tweet.text);
    const team   = extractTeam(tweet.text, source);
    const league = source.league === "BOTH"
      ? (team && ["KC","PHI","SF","BUF","DAL"].includes(team) ? "NFL" : "CFB")
      : source.league;

    // Check corroboration from RSS sources
    const isCorroborated = checkCorroboration(player, classified.signalType, recentEvents, source.outlet);
    const finalConfidence = isCorroborated
      ? Math.min(98, classified.confidence + 5)
      : classified.confidence;

    const tweetUrl = `https://x.com/${source.handle}/status/${tweet.id}`;

    try {
      insertRawEvent({
        source_id:   `x_${source.handle.toLowerCase()}`,
        source_type: "scrape",
        league:      league as any,
        game_id:     null,
        team:        team ?? null,
        player:      player ?? null,
        event_type:  classified.eventType,
        payload: {
          headline:          tweet.text.substring(0, 200),
          notes:             tweet.text,
          source_url:        tweetUrl,
          published_at:      tweet.created_at,
          author:            source.name,
          author_handle:     source.handle,
          outlet:            source.outlet,
          confidence:        finalConfidence,
          confirmation:      isCorroborated ? "Corroborated"
            : source.tier === "tier1" ? "Corroborated"
            : "Developing",
          verdict:           finalConfidence >= 85 ? "confirmed" : "likely",
          signal_type:       classified.signalType,
          is_high_impact:    classified.isHighImpact,
          corroborated_by:   isCorroborated ? "rss_source" : null,
          source_tier:       source.tier,
          source_types:      ["x", "social"],
          source_labels:     [`${source.name} (@${source.handle})`],
          source_count:      isCorroborated ? 2 : 1,
          sources: [{
            id:   `x_${source.handle.toLowerCase()}`,
            // Canonical name — must match source_scores.source_name for
            // downstream joins (e.g. getVerifiedCountBySource). Display
            // formatting with the handle lives in source_labels, not here.
            name: source.name,
            type: "social",
          }],
          tweet_id:          tweet.id,
          dedup_hash:        hash,
        },
      });

      _seenTweetIds.add(tweet.id);
      tally.created++;
    } catch (err: any) {
      if (!err.message?.includes("UNIQUE")) {
        console.warn(`[x-twitter] Failed to store tweet ${tweet.id}: ${err.message}`);
      }
      addXDrop(tally, "store_failed");
    }
  }

  const d = tally.dropped;
  return {
    created: tally.created,
    skipped: (d.seen ?? 0) + (d.duplicate ?? 0) + (d.store_failed ?? 0),
    noise: d.no_pattern ?? 0,
    tally,
  };
}

// ─── Main exports ─────────────────────────────────────────────────────────────

export interface XIngestResult {
  created: number;
  skipped: number;
  noise: number;
  /** Stopped because the pool's share or the endpoint's window ran out. */
  rate_limited: boolean;
  /** Stopped because X answered 402 (credits depleted). */
  usage_capped: boolean;
  /** Stopped (or skipped) because the day's post budget is spent for this pool. Not a 402. */
  daily_budget_spent: boolean;
  polled: number;
  accounts: number;
  /** Posts X returned (billed), and how each one ended. */
  tally: XReadTally;
  /** Accounts read for the first time (no since_id) this run. */
  first_reads: number;
  /** First-read accounts left for a later run by the per-run cap. */
  first_reads_deferred: number;
}

// Where each pool's next run starts. Advances by the number of accounts actually
// polled, so a run cut short by the budget picks up where it stopped.
const _cursor: Record<"tier1" | "tier2", number> = { tier1: 0, tier2: 0 };

function sourcesFor(tier: "tier1" | "tier2", league?: "NFL" | "CFB"): XSourceAccount[] {
  const sources = [
    ...ALL_NFL_SOURCES.filter((s: XSourceAccount) => s.tier === tier),
    ...ALL_CFB_SOURCES.filter((s: XSourceAccount) => s.tier === tier),
  ].filter((s: XSourceAccount) => !league || s.league === league || s.league === "BOTH");
  // Dedupe — some sources appear in both lists
  return [...new Map(sources.map((s: XSourceAccount) => [s.handle, s])).values()];
}

const EMPTY_RESULT = (accounts: number): XIngestResult => ({
  created: 0, skipped: 0, noise: 0, rate_limited: false, usage_capped: false, daily_budget_spent: false, polled: 0, accounts,
  tally: newXReadTally(), first_reads: 0, first_reads_deferred: 0,
});

/**
 * First-read accounts (no since_id) per tier2 run. A first read returns up to a
 * full page of 10 billed posts; on 2026-12-07 tier2's first run made 39 of them
 * (~213 posts) before X answered 402, with 70 more queued. At 8 a run, first
 * reads cost at most 8 × 10 posts ($0.40 at $0.005), and 70 cold accounts are
 * through in ~9 runs (~2¼ h at the 15-min cadence). Accounts that already have
 * a since_id are not counted and are polled as before.
 */
export function xTier2FirstReadsPerRun(): number {
  return Math.floor(envNumber("X_TIER2_FIRST_READS_PER_RUN", 8));
}

async function runPool(
  pool: "tier1" | "tier2",
  label: string,
  league: "NFL" | "CFB" | undefined,
  delayMs: number,
  firstReadCap = Infinity,
): Promise<XIngestResult> {
  if (!BEARER_TOKEN) {
    console.warn("[x-twitter] TWITTER_BEARER_TOKEN not set — skipping");
    return EMPTY_RESULT(0);
  }
  const unique = sourcesFor(pool, league);
  const result = EMPTY_RESULT(unique.length);
  if (unique.length === 0) return result;

  if (isXUsageCapped()) {
    result.usage_capped = true;
    console.warn(`[x-twitter] ${label}: skipped — X usage cap (402) in effect until ${getXUsageCapState().retry_at}`);
    return result;
  }
  if (xDailyBudgetBlocks(pool)) {
    // The warning is logged once per UTC day by xDailyBudgetBlocks; this line is
    // the ordinary per-run status at info level.
    result.daily_budget_spent = true;
    console.log(`[x-twitter] ${label}: skipped — daily post budget spent for ${pool} (${getXUsageToday().posts_read} posts read today)`);
    return result;
  }
  ensureXStateLoaded();

  let cap = Math.min(unique.length, _budget.runCap(pool, X_POOL_CADENCE_MS[pool]));
  // Until a response has carried x-rate-limit-limit (first run after boot), the
  // cap above is based on the fallback limit. Recompute it after the first request.
  let capFromFallback = _budget.snapshot().limit_source === "fallback";
  const start = _cursor[pool] % unique.length;

  const recentEvents = getRawEvents({ processed: false, limit: 1000 });
  const seenHashes = new Set<string>(
    recentEvents
      .map(e => (e.payload as any)?.dedup_hash)
      .filter((h): h is string => !!h)
  );

  // Positions visited in rotation order (polled or deferred), and the first
  // deferred first-read account: the next run starts there so cold accounts
  // are worked through instead of being passed over until the list wraps.
  let visited = 0;
  let firstDeferredAt = -1;
  for (let j = 0; j < unique.length && result.polled < cap; j++) {
    if (isXUsageCapped()) { result.usage_capped = true; break; }
    if (!_budget.canSpend(pool)) { result.rate_limited = true; break; }
    if (xDailyBudgetBlocks(pool)) { result.daily_budget_spent = true; break; }
    visited = j + 1;
    const source = unique[(start + j) % unique.length];
    const firstRead = isFirstReadHandle(source.handle);
    if (firstRead && result.first_reads >= firstReadCap) {
      result.first_reads_deferred++;
      if (firstDeferredAt < 0) firstDeferredAt = j;
      continue;
    }
    if (firstRead) result.first_reads++;
    const r = await pollAccount(source, recentEvents, seenHashes, pool);
    result.polled++;
    result.created += r.created;
    result.skipped += r.skipped;
    result.noise   += r.noise;
    mergeXReadTally(result.tally, r.tally);
    if (capFromFallback && _budget.snapshot().limit_source === "header") {
      capFromFallback = false;
      cap = Math.min(unique.length, _budget.runCap(pool, X_POOL_CADENCE_MS[pool], result.polled));
    }
    // A 402 on this account: stop the cycle here.
    if (isXUsageCapped()) { result.usage_capped = true; break; }
    if (delayMs > 0) await new Promise(res => setTimeout(res, delayMs));
  }
  if (cap === 0) result.rate_limited = true;
  _cursor[pool] = (start + (firstDeferredAt >= 0 ? firstDeferredAt : visited)) % unique.length;

  const b = _budget.snapshot();
  console.log(
    `[x-twitter] ${label}: polled ${result.polled}/${unique.length} accounts from #${start + 1} (run cap ${cap}) — ` +
    `${result.created} created, ${result.skipped} skipped, ${result.noise} noise filtered` +
    `${result.usage_capped ? " [USAGE CAP 402 — cycle stopped]" : ""}${result.rate_limited ? " [BUDGET SPENT]" : ""}${result.daily_budget_spent ? " [DAILY POST BUDGET SPENT]" : ""} · ` +
    `pool ${b.pools[pool].used}/${b.pools[pool].allowance} of window limit ${b.limit} (${b.limit_source}), endpoint remaining ${b.endpoint_remaining ?? "?"}`,
  );
  const capNote = Number.isFinite(firstReadCap) ? ` of cap ${firstReadCap}, ${result.first_reads_deferred} deferred` : "";
  console.log(formatXReadTally("[x-twitter]", label, result.tally, ` · first reads ${result.first_reads}${capNote}`));
  console.log(`[x-twitter] ${label} fetch stats: ${JSON.stringify(getXFetchStats())}`);
  logXCostEstimate();
  return result;
}

/**
 * Poll tier 1 national insiders — fast cycle, every 5 min in active hours.
 * Own budget pool; rotates its starting account so every account gets polled.
 */
export async function ingestXTier1(league?: "NFL" | "CFB"): Promise<XIngestResult> {
  return runPool("tier1", "Tier1", league, 250);
}

/**
 * Poll tier 2 beat writers — standard cycle, every 15 min during the tier2 window.
 * Own budget pool; rotates its starting account.
 */
export async function ingestXTier2(league?: "NFL" | "CFB"): Promise<XIngestResult> {
  return runPool("tier2", "Tier2", league, 300, xTier2FirstReadsPerRun());
}

/**
 * Startup check: every handle this process will query (tier1/tier2 manifest and
 * the CFB school SID accounts) must be a valid X username. Each invalid one is
 * logged at error level (ERROR token, so Render shows it as error). Returns the
 * number found. Logging only: polling is unchanged.
 */
export function checkXHandlesAtStartup(): number {
  const handles = [...ALL_SOURCES.map(s => s.handle), ...POWER4_SOURCES.map(s => s.sidTwitter)];
  const bad = invalidXHandles(handles);
  for (const b of bad) {
    console.error(`[x-twitter] ERROR invalid X handle "${b.handle}": ${b.reason} — X answers HTTP 400 for it; fix x-source-manifest.ts / cfb-school-sources.ts`);
  }
  if (bad.length === 0) console.log(`[x-twitter] handle check: ${new Set(handles.map(h => h.replace(/^@/, "").toLowerCase())).size} handles OK`);
  return bad.length;
}

/** Test hook: reset module state between cases. */
export function __resetXStateForTests(): void {
  _seenTweetIds.clear();
  _firstReadDone.clear();
  _sinceIds = new Map();
  _stateLoaded = false;
  _cursor.tier1 = 0;
  _cursor.tier2 = 0;
  _usage.day = ""; _usage.posts = 0; _usage.requests = 0;
  _budgetWarned.day = ""; _budgetWarned.nonTier1 = false; _budgetWarned.tier1 = false;
  Object.assign(_usageCap, { active: false, firstSeenAt: 0, lastSeenAt: 0, retryAt: 0, hits: 0, lastLoggedAt: 0, detail: null });
  for (const k of Object.keys(_fetchStats) as (keyof XFetchStats)[]) {
    if (k === "last_error") delete _fetchStats.last_error; else (_fetchStats as any)[k] = 0;
  }
  (_budget as any).headerLimit = null;
  (_budget as any).endpointRemaining = null;
  (_budget as any).resetAt = 0;
  (_budget as any).resetFromHeader = false;
  (_budget as any).used = { tier1: 0, tier2: 0, sid: 0 };
}
