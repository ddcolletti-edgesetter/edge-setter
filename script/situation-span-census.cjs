#!/usr/bin/env node
/**
 * READ-ONLY census: how wide do situations get, and which ones can the story
 * page not load?
 *
 *   node script/situation-span-census.cjs <pipeline.db> [--days=14] [--league=NFL]
 *        [--as-of=ISO] [--top=15] [--detail-days=7] [--detail-window=250]
 *        [--board-hours=72] [--ids=sit_a,sit_b] [--teams=DAL,PHI]
 *
 * One JSON document on stdout, progress on stderr. Opens the database with
 * { readonly: true, fileMustExist: true } and PRAGMA query_only, and imports no
 * app module (importing store.ts opens the DB read-write).
 *
 * Part 1, detail_endpoint: GET /api/v2/situations/:id builds
 *   getSituationsPayload({ limit: 500 }) → listCanonicalSituations(limit 500,
 *   order updated_at) → sanitizeLimit slices to 250, then finds the id in that.
 * So a situation is served only if (a) its game has not started
 * (COALESCE(game_id, resolved_game_id) IS NULL OR game_time > datetime('now'),
 * the same SQL text as the store) and (b) it ranks in the first 250 of ALL
 * leagues by COALESCE(latest snapshot created_at, situations.created_at) DESC,
 * situation_id ASC. This script replays that rule for --league situations
 * created in the last --detail-days. "on_nfl_board_feed" = in the board's
 * /api/v2/situations?league=X&limit=100&orderBy=operational_visibility_score
 * answer, which is exactly the top 100 by escalation_score (candidate pool
 * 100 = limit 100), re-ordered. "board_age_ok" = lastUpdatedAt within
 * --board-hours (the client's BOARD_MAX_AGE_DAYS = 3 cut). The board's other
 * client-side hygiene passes are not replayed, so board counts are an upper
 * bound.
 *
 * Part 2, spans, two cuts: (a) spans_created_in_window = --league situations
 * created in the last --days; (b) spans_evidence_in_window = --league
 * situations of ANY creation date that took evidence in the last --days (the
 * long-lived ones that cut (a) cannot see). In both, every
 * linked evidence row (situation_events with a raw_event_id) gets one time:
 *   payload.published_at when valid (parses, has a clock time, not > 5 min
 *   after received_at: the census 1/2 rule), else raw_events.received_at, else
 *   (raw row pruned) situation_events.recorded_at, counted as such.
 * span = latest − earliest. For the widest --top and for --ids, each row also
 * shows how it joined: "created", "matched" (scored ≥ 0.62 against the
 * candidate pool), or "id_collision" (scored below 0.62, so the engine built a
 * new situation whose time-free id hash equalled an existing one and INSERT OR
 * IGNORE folded the event into it).
 */
const Database = require("better-sqlite3");

const args = process.argv.slice(2);
const dbPath = args.find((a) => !a.startsWith("--"));
if (!dbPath) {
  console.error("usage: node script/situation-span-census.cjs <pipeline.db> [--days=14] [--league=NFL] [--as-of=ISO] [--top=15] [--detail-days=7] [--detail-window=250] [--board-hours=72] [--ids=a,b] [--teams=DAL,PHI]");
  process.exit(2);
}
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const DAYS = Number(flag("days") ?? 14);
const LEAGUE = flag("league") ?? "NFL";
const AS_OF_MS = flag("as-of") ? Date.parse(flag("as-of")) : Date.now();
const TOP = Number(flag("top") ?? 15);
const DETAIL_DAYS = Number(flag("detail-days") ?? 7);
const DETAIL_WINDOW = Number(flag("detail-window") ?? 250);
const BOARD_HOURS = Number(flag("board-hours") ?? 72);
const IDS = (flag("ids") ?? "sit_dedfdc55f888259779941742,sit_06fd9038f9965b0e48c30220,sit_acae22718d0aca921cc05726")
  .split(",").map((s) => s.trim()).filter(Boolean);
const TEAMS = (flag("teams") ?? "DAL,PHI").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
for (const [k, v] of Object.entries({ DAYS, AS_OF_MS, TOP, DETAIL_DAYS, DETAIL_WINDOW, BOARD_HOURS })) {
  if (!Number.isFinite(v)) {
    console.error(`bad option: ${k}`);
    process.exit(2);
  }
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const FUTURE_TOLERANCE_MS = 5 * MIN;
const MATCH_THRESHOLD = 0.62;
const SINCE = new Date(AS_OF_MS - DAYS * DAY).toISOString();
const DETAIL_SINCE = new Date(AS_OF_MS - DETAIL_DAYS * DAY).toISOString();

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
db.pragma("query_only = ON");
const log = (msg) => console.error(`[situation-span] ${msg}`);

const ms = (v) => {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const iso = (t) => (t == null ? null : new Date(t).toISOString());
const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const parseJson = (s, fallback) => {
  try { return JSON.parse(s); } catch { return fallback; }
};
const J = (col, path) => `CASE WHEN json_valid(${col}) THEN json_extract(${col}, '${path}') END`;

const hasTable = (name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
for (const t of ["raw_events", "situations", "situation_events", "situation_snapshots", "games"]) {
  if (!hasTable(t)) {
    console.error(`missing table ${t}: is this pipeline.db?`);
    process.exit(2);
  }
}
const hasResolution = hasTable("situation_game_resolution");
const RES_JOIN = hasResolution
  ? "LEFT JOIN situation_game_resolution r ON r.situation_id = s.situation_id"
  : "LEFT JOIN (SELECT NULL AS situation_id, NULL AS resolved_game_id) r ON 0";

/** Valid publish time per the census 1/2 rule, else null. */
function validPublished(pubRaw, receivedMs) {
  if (typeof pubRaw !== "string" || !pubRaw.trim()) return null;
  const pub = ms(pubRaw);
  if (pub == null || !/\d{1,2}:\d{2}/.test(pubRaw)) return null;
  if (receivedMs != null && pub - receivedMs > FUTURE_TOLERANCE_MS) return null;
  return pub;
}

/* ── part 1: which situations can the story page load? ───────────────────── */

log("part 1: replaying the detail endpoint's 250-row window over all leagues");
// Same SELECT shape, WHERE and ORDER as listCanonicalSituations(order_by
// updated_at); the route re-sorts by lastUpdatedAt (= the same key) and keeps 250.
const allEligible = db.prepare(`
  SELECT s.situation_id, s.league, s.situation_type, s.created_at, s.teams_json,
         COALESCE(s.game_id, r.resolved_game_id) AS gid,
         g.game_time,
         CASE WHEN COALESCE(s.game_id, r.resolved_game_id) IS NULL OR g.game_time > datetime('now') THEN 1 ELSE 0 END AS game_ok,
         latest.created_at AS last_snapshot_at,
         latest.escalation_score,
         COALESCE(latest.created_at, s.created_at) AS updated_key
  FROM situations s
  LEFT JOIN situation_snapshots latest
    ON latest.snapshot_id = (
      SELECT ss.snapshot_id FROM situation_snapshots ss
      WHERE ss.situation_id = s.situation_id
      ORDER BY ss.created_at DESC, ss.snapshot_id ASC
      LIMIT 1
    )
  ${RES_JOIN}
  LEFT JOIN games g ON g.id = COALESCE(s.game_id, r.resolved_game_id)
`).all();
log(`part 1: ${allEligible.length} situations in the table`);

const served = allEligible
  .filter((s) => s.game_ok === 1)
  .sort((a, b) => (a.updated_key < b.updated_key ? 1 : a.updated_key > b.updated_key ? -1 : a.situation_id < b.situation_id ? -1 : 1));
const rankById = new Map(served.map((s, i) => [s.situation_id, i + 1]));
const windowIds = new Set(served.slice(0, DETAIL_WINDOW).map((s) => s.situation_id));
const windowOldest = served[Math.min(DETAIL_WINDOW, served.length) - 1]?.updated_key ?? null;
const windowLeagues = {};
for (const s of served.slice(0, DETAIL_WINDOW)) windowLeagues[s.league] = (windowLeagues[s.league] ?? 0) + 1;

// The board's NFL feed: top 100 by escalation_score within the league, same
// game filter (listCanonicalSituations order_by escalation_score).
const leagueFeed = served
  .filter((s) => s.league === LEAGUE)
  .sort((a, b) =>
    (b.escalation_score ?? 0) - (a.escalation_score ?? 0) ||
    (a.updated_key < b.updated_key ? 1 : a.updated_key > b.updated_key ? -1 : 0) ||
    (a.situation_id < b.situation_id ? -1 : 1))
  .slice(0, 100);
const feedIds = new Set(leagueFeed.map((s) => s.situation_id));

function detailFate(s) {
  if (s.game_ok !== 1) return "404_game_started";
  if (!windowIds.has(s.situation_id)) return "404_outside_window";
  return "served";
}
const boardAgeOk = (s) => {
  const t = ms(s.updated_key);
  return t != null && AS_OF_MS - t <= BOARD_HOURS * HOUR;
};

const recentLeague = allEligible.filter((s) => s.league === LEAGUE && s.created_at >= DETAIL_SINCE);
const fates = {};
const fateByType = {};
let feedAnd404 = 0;
let feedAgeOkAnd404 = 0;
const boardVisible404 = [];
for (const s of recentLeague) {
  const fate = detailFate(s);
  fates[fate] = (fates[fate] ?? 0) + 1;
  fateByType[s.situation_type] ??= {};
  fateByType[s.situation_type][fate] = (fateByType[s.situation_type][fate] ?? 0) + 1;
}
// Board exposure is about every feed row, not only recent ones.
for (const s of leagueFeed) {
  const fate = detailFate(s);
  if (fate === "served") continue;
  feedAnd404++;
  if (boardAgeOk(s)) {
    feedAgeOkAnd404++;
    boardVisible404.push({
      situation_id: s.situation_id,
      type: s.situation_type,
      teams: parseJson(s.teams_json, []),
      last_updated_at: s.updated_key,
      rank_in_all_leagues: rankById.get(s.situation_id) ?? null,
    });
  }
}

const detailEndpoint = {
  rule: `served only if game not started AND in first ${DETAIL_WINDOW} of all leagues by last update`,
  window: { size: DETAIL_WINDOW, eligible_total: served.length, oldest_last_update_in_window: windowOldest, leagues_in_window: windowLeagues },
  [`${LEAGUE}_situations_created_last_${DETAIL_DAYS}d`]: { total: recentLeague.length, by_fate: fates, by_type: fateByType },
  board_feed: {
    rows: leagueFeed.length,
    rows_that_404: feedAnd404,
    rows_that_404_and_pass_board_age_cut: feedAgeOkAnd404,
    note: "upper bound: client hygiene passes (game-final, coaching-label notes, lane toggles) not replayed",
    examples: boardVisible404.slice(0, 20),
  },
};

/* ── part 2: evidence span per situation ─────────────────────────────────── */

log(`part 2: ${LEAGUE} situations created since ${SINCE}`);
const sits = new Map();
const evidenceSql = `
  SELECT se.situation_id, se.event_id, se.kind, se.recorded_at, se.source_id AS se_source,
         r.id AS rid, r.source_id, r.received_at,
         ${J("r.payload", "$.published_at")} AS pub
  FROM situation_events se
  LEFT JOIN raw_events r ON r.id = se.raw_event_id
  WHERE se.situation_id = ? AND se.raw_event_id IS NOT NULL`;
const evidenceStmt = db.prepare(evidenceSql);
const situationRows = db.prepare(`
  SELECT s.situation_id, s.situation_type, s.created_at, s.teams_json, s.players_json
  FROM situations s
  WHERE s.league = ? AND s.created_at >= ?
`).all(LEAGUE, SINCE);
log(`part 2: ${situationRows.length} situations`);

function buildSpan(s) {
  const rows = evidenceStmt.all(s.situation_id);
  const ev = [];
  for (const r of rows) {
    const rec = ms(r.received_at);
    const pub = r.rid ? validPublished(r.pub, rec) : null;
    let t;
    let basis;
    if (pub != null) { t = pub; basis = "published_at"; }
    else if (rec != null) { t = rec; basis = "received_at"; }
    else { t = ms(r.recorded_at); basis = "recorded_at_raw_pruned"; }
    if (t == null) continue;
    ev.push({ t, basis, source_id: r.source_id ?? r.se_source ?? null, event_id: r.event_id, kind: r.kind });
  }
  ev.sort((a, b) => a.t - b.t);
  return ev;
}

function spansFor(rows) {
  const timeBasis = { published_at: 0, received_at: 0, recorded_at_raw_pruned: 0 };
  const spans = [];
  for (const s of rows) {
    const ev = buildSpan(s);
    for (const e of ev) timeBasis[e.basis]++;
    spans.push({ s, ev, spanH: ev.length ? (ev[ev.length - 1].t - ev[0].t) / HOUR : null });
  }
  const withEvidence = spans.filter((x) => x.spanH != null);
  const sorted = withEvidence.map((x) => x.spanH).sort((a, b) => a - b);
  const q = (p) => (sorted.length ? round1(sorted[Math.floor((sorted.length - 1) * p)]) : null);
  return { spans, withEvidence, timeBasis, q };
}
const created = spansFor(situationRows);
const withEvidence = created.withEvidence;

// Second cut: situations of any age that took evidence in the window. A
// situation created months ago that is still collecting is exactly the wide
// one, and "created in the last N days" cannot see it.
log(`part 2b: ${LEAGUE} situations with evidence recorded since ${SINCE}`);
const activeRows = db.prepare(`
  SELECT s.situation_id, s.situation_type, s.created_at, s.teams_json, s.players_json
  FROM situations s
  WHERE s.league = ? AND s.situation_id IN (
    SELECT DISTINCT situation_id FROM situation_events WHERE recorded_at >= ? AND raw_event_id IS NOT NULL
  )
`).all(LEAGUE, SINCE);
log(`part 2b: ${activeRows.length} situations`);
const active = spansFor(activeRows);

const attachStmt = db.prepare(`
  SELECT event_id, ${J("payload_json", "$.match_confidence")} AS mc
  FROM situation_events WHERE situation_id = ? AND raw_event_id IS NOT NULL`);
function attachPaths(situationId) {
  const out = new Map();
  for (const r of attachStmt.all(situationId)) out.set(r.event_id, r.mc);
  return out;
}

function describe(x) {
  const { s, ev, spanH } = x;
  const mc = attachPaths(s.situation_id);
  const pathOf = (e) => {
    if (e.kind === "situation_created") return "created";
    const c = mc.get(e.event_id);
    if (typeof c !== "number") return "matched_unknown_score";
    return c >= MATCH_THRESHOLD ? "matched" : "id_collision";
  };
  const joinCounts = {};
  for (const e of ev) joinCounts[pathOf(e)] = (joinCounts[pathOf(e)] ?? 0) + 1;
  const sources = {};
  for (const e of ev) sources[e.source_id ?? "(none)"] = (sources[e.source_id ?? "(none)"] ?? 0) + 1;
  const first = ev[0];
  const last = ev[ev.length - 1];
  return {
    situation_id: s.situation_id,
    teams: parseJson(s.teams_json, []),
    players: parseJson(s.players_json, []),
    type: s.situation_type,
    created_at: s.created_at,
    evidence_rows: ev.length,
    span_hours: round1(spanH),
    span_days: spanH == null ? null : round1(spanH / 24),
    earliest: first ? { at: iso(first.t), basis: first.basis, source_id: first.source_id } : null,
    latest: last ? { at: iso(last.t), basis: last.basis, source_id: last.source_id, joined_by: pathOf(last), match_confidence: mc.get(last.event_id) ?? null } : null,
    source_ids: sources,
    joined_by: joinCounts,
    detail_endpoint: (() => {
      const row = allEligible.find((r) => r.situation_id === s.situation_id);
      return row ? detailFate(row) : "unknown";
    })(),
  };
}

function summarize(set, window) {
  const w = set.withEvidence;
  const createdBefore = w.filter((x) => x.s.created_at < SINCE).length;
  return {
    window,
    situations: set.spans.length,
    with_evidence: w.length,
    without_evidence_rows: set.spans.length - w.length,
    created_before_window: createdBefore,
    time_basis_rows: set.timeBasis,
    span_hours: { p50: set.q(0.5), p75: set.q(0.75), p90: set.q(0.9), p99: set.q(0.99), max: set.q(1) },
    over_72h: w.filter((x) => x.spanH > 72).length,
    over_7d: w.filter((x) => x.spanH > 7 * 24).length,
    widest: [...w].sort((a, b) => b.spanH - a.spanH).slice(0, TOP).map(describe),
  };
}

// Named ids: look them up anywhere (not only the window); if one does not
// exist, list the widest situations for --teams instead.
const named = {};
for (const id of IDS) {
  const s = db.prepare("SELECT situation_id, situation_type, created_at, teams_json, players_json, league FROM situations WHERE situation_id = ?").get(id);
  if (!s) { named[id] = { found: false }; continue; }
  const ev = buildSpan(s);
  const spanH = ev.length ? (ev[ev.length - 1].t - ev[0].t) / HOUR : null;
  named[id] = { found: true, league: s.league, ...describe({ s, ev, spanH }) };
}
const byTeam = {};
for (const team of TEAMS) {
  byTeam[team] = active.withEvidence
    .filter((x) => parseJson(x.s.teams_json, []).map((t) => String(t).toUpperCase()).includes(team))
    .sort((a, b) => b.spanH - a.spanH)
    .slice(0, 5)
    .map(describe);
}

const out = {
  generated_at: new Date().toISOString(),
  as_of: iso(AS_OF_MS),
  league: LEAGUE,
  detail_endpoint: detailEndpoint,
  spans_created_in_window: summarize(created, { created_since: SINCE, days: DAYS }),
  spans_evidence_in_window: summarize(active, { evidence_recorded_since: SINCE, days: DAYS, note: "any creation date; span still covers ALL of the situation's evidence" }),
  named_ids: named,
  widest_by_team: byTeam,
};
process.stdout.write(JSON.stringify(out, null, 2) + "\n");
log("done");
