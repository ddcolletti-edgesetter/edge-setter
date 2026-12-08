#!/usr/bin/env node
/**
 * READ-ONLY census for the "first reported" clock (P0-1, step 1).
 *
 *   node script/first-reported-census.cjs <pipeline.db> [--days=30] [--league=NFL]
 *        [--as-of=ISO] [--examples=15] [--window-days=6]
 *
 * Prints one JSON document to stdout (progress lines go to stderr). Opens the
 * database with { readonly: true, fileMustExist: true } and PRAGMA query_only,
 * and imports no app module (importing store.ts opens the DB read-write).
 *
 * WHAT EACH TIMESTAMP IS
 *
 *   received_at   ours: when the adapter inserted the row. Exception: callers of
 *                 insertRawEvent({ eventTime }) (ESPN NFL/CFB transactions, the
 *                 *-historical backfills) write the SOURCE's date there. A row
 *                 whose processed_at is > 2h after received_at is counted as
 *                 backdated and left out of every lag number.
 *   published_at  the source's: payload.published_at, written by x-twitter.ts
 *                 (tweet.created_at), sports-rss.ts (item.pubDate), on3.ts,
 *                 247sports.ts, cfb-school-sid.ts. ONLY this key is used, the
 *                 same rule as public-confirmation.ts confirmationTimestamp.
 *                 ESPN's occurred_at/event_time are counted under
 *                 other_time_keys_only but never used as a publish time.
 *   valid         published_at parses, carries a clock time (not date-only),
 *                 and is not more than FUTURE_TOLERANCE after received_at.
 *
 * SOURCE BUCKETS (by raw_events.source_id, payload.source_tier, event_type)
 *
 *   x_tier1 / x_tier2 / x_tier_unknown   source_id x_*, split on payload.source_tier
 *   x_sid                                 source_id sid_* (CFB school SIDs)
 *   rss                                   source_id rss_*
 *   espn_injuries                         source_id espn, event_type injury_update
 *   espn_other                            source_id espn, any other event_type
 *   odds                                  source_id the_odds_api
 *   other:<source_id>                     anything else
 *
 * Nothing is estimated: a missing value is counted as missing.
 */
const Database = require("better-sqlite3");

const args = process.argv.slice(2);
const dbPath = args.find((a) => !a.startsWith("--"));
if (!dbPath) {
  console.error("usage: node script/first-reported-census.cjs <pipeline.db> [--days=30] [--league=NFL] [--as-of=ISO] [--examples=15] [--window-days=6]");
  process.exit(2);
}
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const DAYS = Number(flag("days") ?? 30);
const LEAGUE = flag("league") ?? "NFL";
const AS_OF_MS = flag("as-of") ? Date.parse(flag("as-of")) : Date.now();
const EXAMPLES = Number(flag("examples") ?? 15);
const WINDOW_DAYS = Number(flag("window-days") ?? 6);
if (!Number.isFinite(DAYS) || DAYS <= 0 || !Number.isFinite(AS_OF_MS) || !Number.isFinite(WINDOW_DAYS)) {
  console.error("bad --days, --as-of or --window-days");
  process.exit(2);
}

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const BACKDATE_MS = 2 * 60 * MIN;
const FUTURE_TOLERANCE_MS = 5 * MIN;
const STALE_FIRST_READ_MS = 7 * DAY; // published > 7 days before our ingest
const SINCE = new Date(AS_OF_MS - DAYS * DAY).toISOString();
const UNTIL = new Date(AS_OF_MS).toISOString();

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
db.pragma("query_only = ON");
const log = (msg) => console.error(`[first-reported] ${msg}`);

/* ── helpers ─────────────────────────────────────────────────────────────── */

const ms = (v) => {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const iso = (t) => (t == null ? null : new Date(t).toISOString());
const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const pct = (a, b) => (b ? round1((100 * a) / b) : null);
const hasClock = (s) => /\d{1,2}:\d{2}/.test(s);

function quantile(sorted, p) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
function dist(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  return {
    n: v.length,
    median: round1(quantile(v, 0.5)),
    p25: round1(quantile(v, 0.25)),
    p75: round1(quantile(v, 0.75)),
    p90: round1(quantile(v, 0.9)),
    min: round1(v[0] ?? null),
    max: round1(v[v.length - 1] ?? null),
    small_sample: v.length < 10,
  };
}

function bucketOf(sourceId, eventType, tier) {
  const id = String(sourceId ?? "");
  if (id === "the_odds_api") return "odds";
  if (id.startsWith("x_")) return tier === "tier1" ? "x_tier1" : tier === "tier2" ? "x_tier2" : "x_tier_unknown";
  if (id.startsWith("sid_")) return "x_sid";
  if (id.startsWith("rss_")) return "rss";
  if (id === "espn") return eventType === "injury_update" ? "espn_injuries" : "espn_other";
  return `other:${id || "(none)"}`;
}
const isOdds = (bucket) => bucket === "odds";
const isXOrRss = (bucket) => bucket.startsWith("x_") || bucket === "rss";

/**
 * Classify one row's publish time against our ingest time.
 * status: missing | unparseable | date_only | future | valid
 */
function classify(pubRaw, receivedAt, processedAt) {
  const rec = ms(receivedAt);
  const proc = ms(processedAt);
  const backdated = rec != null && proc != null && proc - rec > BACKDATE_MS;
  const out = { rec, backdated, pub: null, lagMin: null, status: "missing" };
  if (pubRaw == null || (typeof pubRaw === "string" && !pubRaw.trim())) return out;
  if (typeof pubRaw !== "string") return { ...out, status: "unparseable" };
  const pub = ms(pubRaw);
  if (pub == null) return { ...out, status: "unparseable" };
  out.pub = pub;
  if (!hasClock(pubRaw)) return { ...out, status: "date_only" };
  if (rec != null) out.lagMin = (rec - pub) / MIN;
  if (rec != null && pub - rec > FUTURE_TOLERANCE_MS) return { ...out, status: "future" };
  return { ...out, status: "valid" };
}

/* ── schema check ────────────────────────────────────────────────────────── */

const hasTable = (name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
for (const t of ["raw_events", "situations", "situation_events", "games"]) {
  if (!hasTable(t)) {
    console.error(`missing table ${t}: is this pipeline.db?`);
    process.exit(2);
  }
}

const J = (path) => `CASE WHEN json_valid(payload) THEN json_extract(payload, '${path}') END`;

/* ── (a) + (c): every raw row in the window ──────────────────────────────── */

log(`scanning raw_events league=${LEAGUE} received_at in [${SINCE}, ${UNTIL})`);
const buckets = new Map();
const cells = new Map(); // `${bucket}|${event_type}` -> lag minutes
const nonOddsByTeam = new Map(); // team -> [{ ingestMs, pub, bucket, game_id, event_type, player }]
const lineMoves = []; // { id, game_id, market, createdMs }
let rawScanned = 0;
const rawStmt = db.prepare(`
  SELECT id, source_id, source_type, event_type, game_id, team, player, received_at, processed_at, created_at,
         ${J("$.published_at")} AS pub, ${J("$.source_tier")} AS tier, ${J("$.market")} AS market,
         ${J("$.occurred_at")} AS occurred_at, ${J("$.event_time")} AS event_time,
         json_valid(payload) AS payload_ok
  FROM raw_events
  WHERE league = ? AND received_at >= ? AND received_at < ?
`);
for (const r of rawStmt.iterate(LEAGUE, SINCE, UNTIL)) {
  if (++rawScanned % 100_000 === 0) log(`  ${rawScanned} raw rows`);
  const bucket = bucketOf(r.source_id, r.event_type, r.tier);
  let b = buckets.get(bucket);
  if (!b) {
    b = { rows: 0, payload_not_json: 0, backdated: 0, status: { missing: 0, unparseable: 0, date_only: 0, future: 0, valid: 0 },
      future_any_amount: 0, negative_lag_within_tolerance: 0, stale_first_read_over_7d: 0, other_time_keys_only: 0,
      lags: [], event_types: {}, source_ids: new Set() };
    buckets.set(bucket, b);
  }
  b.rows++;
  b.source_ids.add(r.source_id);
  b.event_types[r.event_type] = (b.event_types[r.event_type] ?? 0) + 1;
  if (!r.payload_ok) b.payload_not_json++;
  const c = classify(r.pub, r.received_at, r.processed_at);
  b.status[c.status]++;
  if (c.backdated) b.backdated++;
  if (c.status === "missing" && (r.occurred_at != null || r.event_time != null)) b.other_time_keys_only++;
  if (c.pub != null && c.rec != null && c.pub > c.rec) b.future_any_amount++;
  if (c.status === "valid" && c.lagMin < 0) b.negative_lag_within_tolerance++;
  const cellKey = `${bucket}|${r.event_type}`;
  if (!cells.has(cellKey)) cells.set(cellKey, { rows: 0, lags: [] });
  const cell = cells.get(cellKey);
  cell.rows++;
  if (c.status === "valid" && !c.backdated) {
    b.lags.push(c.lagMin);
    cell.lags.push(c.lagMin);
    if (c.lagMin * MIN > STALE_FIRST_READ_MS) b.stale_first_read_over_7d++;
  }

  if (r.event_type === "line_move" && isOdds(bucket)) {
    lineMoves.push({ id: r.id, game_id: r.game_id, market: r.market ?? "(none)", createdMs: ms(r.created_at) });
  } else if (!isOdds(bucket)) {
    const team = r.team ?? "(none)";
    if (!nonOddsByTeam.has(team)) nonOddsByTeam.set(team, []);
    nonOddsByTeam.get(team).push({
      ingestMs: c.backdated ? ms(r.processed_at) : c.rec,
      pub: c.status === "valid" ? c.pub : null,
      bucket,
      game_id: r.game_id,
      event_type: r.event_type,
    });
  }
}
log(`${rawScanned} raw rows scanned`);

const perSourceType = {};
for (const [bucket, b] of [...buckets.entries()].sort((x, y) => y[1].rows - x[1].rows)) {
  const parseable = b.status.date_only + b.status.future + b.status.valid;
  perSourceType[bucket] = {
    rows: b.rows,
    source_ids: b.source_ids.size,
    event_types: b.event_types,
    published_at: {
      parseable: parseable,
      parseable_pct: pct(parseable, b.rows),
      missing: b.status.missing,
      unparseable: b.status.unparseable,
      date_only_no_clock: b.status.date_only,
      future_dated_over_5min: b.status.future,
      future_dated_over_5min_pct: pct(b.status.future, b.rows),
      future_dated_any_amount: b.future_any_amount,
      valid: b.status.valid,
      valid_pct: pct(b.status.valid, b.rows),
    },
    lag_received_minus_published_min: dist(b.lags),
    lag_notes: {
      excluded_backdated_rows: b.backdated,
      valid_rows_with_negative_lag_within_5min: b.negative_lag_within_tolerance,
      valid_rows_published_over_7d_before_ingest: b.stale_first_read_over_7d,
    },
    missing_published_at_but_has_occurred_at_or_event_time: b.other_time_keys_only,
    payload_not_json: b.payload_not_json,
  };
}

const sourceByEventType = {};
for (const [key, cell] of [...cells.entries()].sort((x, y) => y[1].rows - x[1].rows)) {
  const [bucket, eventType] = key.split("|");
  const v = [...cell.lags].sort((a, b) => a - b);
  (sourceByEventType[bucket] ??= {})[eventType] = {
    rows: cell.rows,
    with_valid_published_at: v.length,
    median_lag_min: round1(quantile(v, 0.5)),
    p90_lag_min: round1(quantile(v, 0.9)),
    small_sample: v.length < 10,
  };
}

/* ── (b): per situation ──────────────────────────────────────────────────── */

log(`scanning ${LEAGUE} situations created in window`);
const sits = new Map();
const evidenceStmt = db.prepare(`
  SELECT s.situation_id, s.situation_type, s.created_at, s.game_id AS sit_game_id,
         se.raw_event_id, r.id AS rid, r.source_id, r.event_type, r.received_at, r.processed_at, r.created_at AS raw_created_at,
         CASE WHEN json_valid(r.payload) THEN json_extract(r.payload, '$.published_at') END AS pub,
         CASE WHEN json_valid(r.payload) THEN json_extract(r.payload, '$.source_tier') END AS tier
  FROM situations s
  LEFT JOIN situation_events se ON se.situation_id = s.situation_id AND se.raw_event_id IS NOT NULL
  LEFT JOIN raw_events r ON r.id = se.raw_event_id
  WHERE s.league = ? AND s.created_at >= ? AND s.created_at < ?
`);
for (const row of evidenceStmt.iterate(LEAGUE, SINCE, UNTIL)) {
  let s = sits.get(row.situation_id);
  if (!s) {
    s = { id: row.situation_id, type: row.situation_type, created_at: row.created_at, game_id: row.sit_game_id,
      seen: new Set(), linked: 0, rawMissing: 0, nonOdds: 0, xRss: 0, buckets: new Set(),
      nonOddsStatus: { missing: 0, unparseable: 0, date_only: 0, future: 0, valid: 0 },
      xRssStatus: { missing: 0, unparseable: 0, date_only: 0, future: 0, valid: 0 },
      firstValidPub: null, firstValidPubBucket: null, firstNonOddsIngest: null, firstLineMove: null, anyParseable: false };
    sits.set(row.situation_id, s);
  }
  if (!row.raw_event_id || s.seen.has(row.raw_event_id)) continue;
  s.seen.add(row.raw_event_id);
  if (!row.rid) {
    s.rawMissing++;
    continue;
  }
  s.linked++;
  const bucket = bucketOf(row.source_id, row.event_type, row.tier);
  s.buckets.add(bucket);
  if (isOdds(bucket)) {
    if (row.event_type === "line_move") {
      const t = ms(row.raw_created_at);
      if (t != null && (s.firstLineMove == null || t < s.firstLineMove)) s.firstLineMove = t;
    }
    continue;
  }
  s.nonOdds++;
  const c = classify(row.pub, row.received_at, row.processed_at);
  s.nonOddsStatus[c.status]++;
  if (c.pub != null) s.anyParseable = true;
  const ingest = c.backdated ? ms(row.processed_at) : c.rec;
  if (ingest != null && (s.firstNonOddsIngest == null || ingest < s.firstNonOddsIngest)) s.firstNonOddsIngest = ingest;
  if (c.status === "valid" && (s.firstValidPub == null || c.pub < s.firstValidPub)) {
    s.firstValidPub = c.pub;
    s.firstValidPubBucket = bucket;
  }
  if (isXOrRss(bucket)) {
    s.xRss++;
    s.xRssStatus[c.status]++;
  }
}
log(`${sits.size} situations`);

const sitList = [...sits.values()];
const countBy = (list, keyOf) => list.reduce((acc, x) => ((acc[keyOf(x)] = (acc[keyOf(x)] ?? 0) + 1), acc), {});
const withNonOdds = sitList.filter((s) => s.nonOdds > 0);
const withValid = sitList.filter((s) => s.firstValidPub != null);
const xRssSits = sitList.filter((s) => s.xRss > 0);
const xRssNoValid = xRssSits.filter((s) => s.firstValidPub == null);
const reasonFor = (s) => {
  const st = s.xRssStatus;
  if (st.future) return "x_rss_published_at_future_dated";
  if (st.date_only) return "x_rss_published_at_date_only";
  if (st.unparseable) return "x_rss_published_at_unparseable";
  return "x_rss_published_at_missing";
};
const byType = {};
for (const s of sitList) {
  const t = (byType[s.type] ??= { situations: 0, with_non_odds_evidence: 0, with_valid_published_at: 0, x_or_rss_sourced: 0, x_or_rss_sourced_without_valid_published_at: 0 });
  t.situations++;
  if (s.nonOdds) t.with_non_odds_evidence++;
  if (s.firstValidPub != null) t.with_valid_published_at++;
  if (s.xRss) t.x_or_rss_sourced++;
  if (s.xRss && s.firstValidPub == null) t.x_or_rss_sourced_without_valid_published_at++;
}

const perSituation = {
  situations_created_in_window: sitList.length,
  with_any_linked_raw_evidence: sitList.filter((s) => s.linked > 0).length,
  evidence_links_whose_raw_row_is_gone: sitList.reduce((a, s) => a + s.rawMissing, 0),
  with_only_odds_evidence: sitList.filter((s) => s.linked > 0 && s.nonOdds === 0).length,
  with_non_odds_evidence: withNonOdds.length,
  with_non_odds_evidence_and_parseable_published_at: sitList.filter((s) => s.anyParseable).length,
  with_non_odds_evidence_and_valid_published_at: withValid.length,
  valid_pct_of_non_odds_situations: pct(withValid.length, withNonOdds.length),
  earliest_valid_published_at_source: countBy(withValid, (s) => s.firstValidPubBucket),
  non_odds_situations_without_valid_published_at_by_evidence_mix: countBy(
    withNonOdds.filter((s) => s.firstValidPub == null),
    (s) => [...s.buckets].filter((b) => !isOdds(b)).sort().join("+"),
  ),
  step2_pass_test_preview: {
    note: "step 2's post-deploy test: every X- or RSS-sourced situation should have a non-null first_reported_at",
    x_or_rss_sourced_situations: xRssSits.length,
    without_valid_published_at: xRssNoValid.length,
    reasons: countBy(xRssNoValid, reasonFor),
    examples: xRssNoValid.slice(0, EXAMPLES).map((s) => ({ situation_id: s.id, situation_type: s.type, created_at: s.created_at,
      reason: reasonFor(s), x_rss_evidence_status: s.xRssStatus })),
  },
  by_situation_type: byType,
};

/* ── (d): line_move earlier than the first non-odds report ───────────────── */

// d1. Situation-linked: the engine put a line_move and a non-odds report in the
// same situation. Strongest match available, but it only covers situations
// that took both kinds of evidence.
const linked = sitList.filter((s) => s.firstLineMove != null && s.nonOdds > 0);
const d1 = {
  method: "situations created in the window whose evidence holds both a the_odds_api line_move raw row and a non-odds raw row; line_move time = raw_events.created_at",
  situations_with_line_move_evidence: sitList.filter((s) => s.firstLineMove != null).length,
  situations_with_both: linked.length,
  line_move_before_first_non_odds_ingest: linked.filter((s) => s.firstNonOddsIngest != null && s.firstLineMove < s.firstNonOddsIngest).length,
  with_valid_published_at: linked.filter((s) => s.firstValidPub != null).length,
  line_move_before_first_valid_published_at: linked.filter((s) => s.firstValidPub != null && s.firstLineMove < s.firstValidPub).length,
  examples: linked
    .filter((s) => s.firstNonOddsIngest != null && s.firstLineMove < s.firstNonOddsIngest)
    .slice(0, EXAMPLES)
    .map((s) => ({ situation_id: s.id, situation_type: s.type, first_line_move_at: iso(s.firstLineMove),
      first_non_odds_ingest_at: iso(s.firstNonOddsIngest), first_valid_published_at: iso(s.firstValidPub) })),
};

// d2. Game + team: for each game with a line_move in the window, the first
// non-odds report whose team is that game's home or away code, ingested no
// earlier than kickoff - WINDOW_DAYS, compared against the game's first
// line_move. Reports with a
// game_id must carry this game's id. line_move rows carry no player, so this
// is a team-level match only.
const movesByGame = new Map();
for (const m of lineMoves) {
  if (!m.game_id || m.createdMs == null) continue;
  const g = movesByGame.get(m.game_id);
  if (!g) movesByGame.set(m.game_id, { first: m.createdMs, markets: new Set([m.market]), n: 1 });
  else {
    g.first = Math.min(g.first, m.createdMs);
    g.markets.add(m.market);
    g.n++;
  }
}
const gameStmt = db.prepare("SELECT id, home_team, away_team, game_time FROM games WHERE id = ?");
const gameTeams = new Set();
const d2Games = [];
let gamesMissing = 0;
for (const [gameId, mv] of movesByGame) {
  const g = gameStmt.get(gameId);
  if (!g) {
    gamesMissing++;
    continue;
  }
  gameTeams.add(g.home_team);
  gameTeams.add(g.away_team);
  const kickoff = ms(g.game_time);
  const lo = kickoff != null ? kickoff - WINDOW_DAYS * DAY : mv.first - WINDOW_DAYS * DAY;
  const candidates = [...(nonOddsByTeam.get(g.home_team) ?? []), ...(nonOddsByTeam.get(g.away_team) ?? [])].filter(
    (x) => x.ingestMs != null && x.ingestMs >= lo && (x.game_id == null || x.game_id === gameId),
  );
  const firstOf = (list, timeOf) => list.reduce((best, x) => (timeOf(x) != null && (best == null || timeOf(x) < best) ? timeOf(x) : best), null);
  const all = firstOf(candidates, (x) => x.ingestMs);
  const xr = firstOf(candidates.filter((x) => isXOrRss(x.bucket)), (x) => x.ingestMs);
  const pubAll = firstOf(candidates, (x) => x.pub);
  d2Games.push({ game_id: gameId, matchup: `${g.away_team} @ ${g.home_team}`, kickoff: g.game_time, first_line_move_at: iso(mv.first),
    line_move_rows: mv.n, markets: [...mv.markets], first_non_odds_ingest_at: iso(all), first_x_or_rss_ingest_at: iso(xr),
    first_valid_published_at: iso(pubAll), _mv: mv.first, _all: all, _xr: xr, _pub: pubAll });
}
const teamCoverage = (() => {
  let rows = 0, nullTeam = 0, inGames = 0;
  for (const [team, list] of nonOddsByTeam) {
    rows += list.length;
    if (team === "(none)") nullTeam += list.length;
    else if (gameTeams.has(team)) inGames += list.length;
  }
  return { non_odds_rows: rows, team_null: nullTeam, team_matches_a_line_move_game_code: inGames,
    team_set_but_no_match: rows - nullTeam - inGames, match_pct: pct(inGames, rows) };
})();
const before = (a, b) => a != null && (b == null || a < b);
const d2 = {
  method: `games with >=1 line_move raw row created in the window; first non-odds ${LEAGUE} report whose raw_events.team equals the game's home_team or away_team code, ingested no earlier than kickoff - ${WINDOW_DAYS}d (and, if it has a game_id, the same game); line_move time = raw_events.created_at (first move per game)`,
  reliability: "LOW. Team-level only (line_move has no player; its team column is always the home code, not the side that moved; totals moves are not about one team). Reports with a null or unrecognised team are invisible. A report about the same team that predates the window is ignored, and one in the window may be about an unrelated story, so the 'before' counts can be wrong in both directions. A game with no matching report is counted under games_with_no_non_odds_report_in_window, never as 'before'.",
  line_move_rows_in_window: lineMoves.length,
  games_with_line_move: movesByGame.size,
  games_not_found_in_games_table: gamesMissing,
  games_matched: d2Games.length,
  team_code_coverage_of_non_odds_rows: teamCoverage,
  games_with_no_non_odds_report_in_window: d2Games.filter((g) => g._all == null).length,
  line_move_before_first_non_odds_ingest: d2Games.filter((g) => g._all != null && g._mv < g._all).length,
  line_move_before_first_x_or_rss_ingest: d2Games.filter((g) => g._xr != null && g._mv < g._xr).length,
  games_with_x_or_rss_report: d2Games.filter((g) => g._xr != null).length,
  line_move_before_first_valid_published_at: d2Games.filter((g) => g._pub != null && g._mv < g._pub).length,
  games_with_valid_published_at: d2Games.filter((g) => g._pub != null).length,
  examples_line_move_first: d2Games
    .filter((g) => g._all != null && before(g._mv, g._all))
    .slice(0, EXAMPLES)
    .map(({ _mv, _all, _xr, _pub, ...rest }) => rest),
};

/* ── output ─────────────────────────────────────────────────────────────── */

const output = {
  generated_at: new Date().toISOString(),
  db: dbPath,
  read_only: true,
  league: LEAGUE,
  window: { since: SINCE, until: UNTIL, days: DAYS },
  definitions: {
    lag: "received_at minus payload.published_at, minutes, rows with a valid published_at and not backdated",
    valid_published_at: "parses, has a clock time, and is not more than 5 min after received_at",
    future_dated: "published_at more than 5 min after received_at (future_dated_any_amount: any amount)",
    backdated: "processed_at more than 2h after received_at (eventTime adapters); excluded from lag",
  },
  a_per_source_type: perSourceType,
  b_per_situation: perSituation,
  c_source_by_event_type_median_lag: sourceByEventType,
  d_line_move_before_first_report: { situation_linked: d1, game_team_match: d2 },
  caveats: [
    "Only payload.published_at is read. ESPN injury/transaction rows carry occurred_at/event_time (ESPN's own date for the status, not a publish time) and are counted under missing_published_at_but_has_occurred_at_or_event_time, never used.",
    "X tier comes from payload.source_tier on the row. Rows written before that field existed land in x_tier_unknown.",
    "The window is by received_at. ESPN transaction rows have received_at set to the transaction date (eventTime), so ones dated before the window are not counted even if ingested inside it.",
    "Situations are those created in the window; their evidence may have been ingested earlier.",
    "A raw event that should have joined a situation but did not match is invisible to part b and to d1.",
    "Lag includes our own polling delay (X tier1 5 min, X tier2/RSS 15 min, nothing polls 07:00-11:59 UTC) plus any first-read of an old post (see valid_rows_published_over_7d_before_ingest).",
    "line_move rows are emitted only once a line is >= 0.5 from the open and before kickoff, so 'first line_move' is the first time the move crossed that threshold, not when the market started moving.",
  ],
};
process.stdout.write(JSON.stringify(output, null, 2) + "\n");
db.close();
log(`done in ${Math.round(process.uptime())}s, peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);
