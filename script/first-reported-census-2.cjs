#!/usr/bin/env node
/**
 * READ-ONLY census 2 for the "first reported" clock (P0-1 follow-up, part A).
 *
 *   node script/first-reported-census-2.cjs <pipeline.db> [--days=7] [--league=NFL]
 *        [--as-of=ISO] [--exclude-from=2026-12-07T18:00Z] [--exclude-to=2026-12-08T06:00Z]
 *        [--stale-hours=48] [--examples=10]
 *
 * One JSON document on stdout, progress on stderr. Opens the database with
 * { readonly: true, fileMustExist: true } and PRAGMA query_only, and imports no
 * app module (importing store.ts opens the DB read-write).
 *
 * Census 1 (script/first-reported-census.cjs) showed the lag medians were
 * polluted by RSS backfill and the Dec 7-8 X outage catch-up. This one removes:
 *   - stale reads: rows whose payload.published_at is more than --stale-hours
 *     (48) before received_at (first reads of old posts, feed backfill);
 *   - outage rows: any row received in [--exclude-from, --exclude-to).
 * Both exclusions apply to parts a and b, to every source including ESPN.
 * Part c is evidence composition, so it uses every linked row.
 *
 * Timestamps, as in census 1:
 *   received_at   ours (insert time). ESPN NFL transactions write the source's
 *                 date there (eventTime); a row with processed_at > 2h after
 *                 received_at is treated as backdated and dropped from a and b.
 *   published_at  payload.published_at only (the confirmationTimestamp rule).
 *                 Valid = parses, has a clock time, not > 5 min after received_at.
 *   ESPN          espn_injuries rows have NO publish time. Their received_at is
 *                 when our poll saw the status, so it is an UPPER BOUND on when
 *                 ESPN's status appeared, never the time it appeared.
 */
const Database = require("better-sqlite3");

const args = process.argv.slice(2);
const dbPath = args.find((a) => !a.startsWith("--"));
if (!dbPath) {
  console.error("usage: node script/first-reported-census-2.cjs <pipeline.db> [--days=7] [--league=NFL] [--as-of=ISO] [--exclude-from=ISO] [--exclude-to=ISO] [--stale-hours=48] [--examples=10]");
  process.exit(2);
}
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const DAYS = Number(flag("days") ?? 7);
const LEAGUE = flag("league") ?? "NFL";
const AS_OF_MS = flag("as-of") ? Date.parse(flag("as-of")) : Date.now();
const EXCL_FROM_MS = Date.parse(flag("exclude-from") ?? "2026-12-07T18:00:00Z");
const EXCL_TO_MS = Date.parse(flag("exclude-to") ?? "2026-12-08T06:00:00Z");
const STALE_HOURS = Number(flag("stale-hours") ?? 48);
const EXAMPLES = Number(flag("examples") ?? 10);
for (const [k, v] of Object.entries({ DAYS, AS_OF_MS, EXCL_FROM_MS, EXCL_TO_MS, STALE_HOURS, EXAMPLES })) {
  if (!Number.isFinite(v)) {
    console.error(`bad option: ${k}`);
    process.exit(2);
  }
}

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const BACKDATE_MS = 2 * 60 * MIN;
const FUTURE_TOLERANCE_MS = 5 * MIN;
const STALE_MS = STALE_HOURS * 60 * MIN;
const SINCE = new Date(AS_OF_MS - DAYS * DAY).toISOString();
const UNTIL = new Date(AS_OF_MS).toISOString();

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
db.pragma("query_only = ON");
const log = (msg) => console.error(`[first-reported-2] ${msg}`);

/* ── helpers ─────────────────────────────────────────────────────────────── */

const ms = (v) => {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const iso = (t) => (t == null ? null : new Date(t).toISOString());
const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const pct = (a, b) => (b ? round1((100 * a) / b) : null);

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
const isReporter = (b) => b.startsWith("x_") || b === "rss";
const isEspn = (b) => b === "espn_injuries" || b === "espn_other";

/**
 * One raw row against the exclusions.
 * returns { rec, pub (valid only), status, excluded: null | "outage" | "stale_read" | "backdated" }
 */
function assess(pubRaw, receivedAt, processedAt) {
  const rec = ms(receivedAt);
  const proc = ms(processedAt);
  const out = { rec, pub: null, status: "missing", excluded: null };
  if (rec != null && proc != null && proc - rec > BACKDATE_MS) out.excluded = "backdated";
  else if (rec != null && rec >= EXCL_FROM_MS && rec < EXCL_TO_MS) out.excluded = "outage";
  if (typeof pubRaw === "string" && pubRaw.trim()) {
    const pub = ms(pubRaw);
    if (pub == null) out.status = "unparseable";
    else if (!/\d{1,2}:\d{2}/.test(pubRaw)) out.status = "date_only";
    else if (rec != null && pub - rec > FUTURE_TOLERANCE_MS) out.status = "future";
    else {
      out.status = "valid";
      out.pub = pub;
      if (!out.excluded && rec != null && rec - pub > STALE_MS) out.excluded = "stale_read";
    }
  } else if (pubRaw != null && typeof pubRaw !== "string") out.status = "unparseable";
  return out;
}

/* ── schema check ────────────────────────────────────────────────────────── */

const hasTable = (name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
for (const t of ["raw_events", "situations", "situation_events"]) {
  if (!hasTable(t)) {
    console.error(`missing table ${t}: is this pipeline.db?`);
    process.exit(2);
  }
}
const J = (col, path) => `CASE WHEN json_valid(${col}) THEN json_extract(${col}, '${path}') END`;

/* ── a. steady-state lag per reporter source type ────────────────────────── */

log(`a: raw_events league=${LEAGUE} received_at in [${SINCE}, ${UNTIL}), excluding [${iso(EXCL_FROM_MS)}, ${iso(EXCL_TO_MS)}) and reads > ${STALE_HOURS}h stale`);
const lagBuckets = new Map();
let rawScanned = 0;
for (const r of db.prepare(`
  SELECT source_id, event_type, received_at, processed_at,
         ${J("payload", "$.published_at")} AS pub, ${J("payload", "$.source_tier")} AS tier
  FROM raw_events
  WHERE league = ? AND received_at >= ? AND received_at < ?
`).iterate(LEAGUE, SINCE, UNTIL)) {
  rawScanned++;
  const bucket = bucketOf(r.source_id, r.event_type, r.tier);
  if (!isReporter(bucket)) continue;
  let b = lagBuckets.get(bucket);
  if (!b) {
    b = { rows: 0, no_valid_published_at: 0, excluded: { outage: 0, stale_read: 0, backdated: 0 }, lags: [] };
    lagBuckets.set(bucket, b);
  }
  b.rows++;
  const a = assess(r.pub, r.received_at, r.processed_at);
  if (a.excluded) b.excluded[a.excluded]++;
  if (a.status !== "valid") {
    b.no_valid_published_at++;
    continue;
  }
  if (a.excluded) continue;
  b.lags.push((a.rec - a.pub) / MIN);
}
log(`a: ${rawScanned} raw rows scanned`);
const steadyStateLag = {};
for (const bucket of ["x_tier1", "x_tier2", "rss", ...[...lagBuckets.keys()].filter((k) => !["x_tier1", "x_tier2", "rss"].includes(k))]) {
  const b = lagBuckets.get(bucket);
  if (!b) {
    steadyStateLag[bucket] = { rows: 0, note: "no rows in window" };
    continue;
  }
  steadyStateLag[bucket] = {
    rows_in_window: b.rows,
    rows_without_valid_published_at: b.no_valid_published_at,
    excluded: b.excluded,
    lag_received_minus_published_min: dist(b.lags),
  };
}

/* ── b + c. situations ───────────────────────────────────────────────────── */

log(`b/c: ${LEAGUE} situations created in window`);
const sits = new Map();
for (const row of db.prepare(`
  SELECT s.situation_id, s.situation_type, s.created_at,
         se.raw_event_id, r.id AS rid, r.source_id, r.event_type, r.received_at, r.processed_at,
         ${J("r.payload", "$.published_at")} AS pub, ${J("r.payload", "$.source_tier")} AS tier,
         ${J("r.payload", "$.designation")} AS designation
  FROM situations s
  LEFT JOIN situation_events se ON se.situation_id = s.situation_id AND se.raw_event_id IS NOT NULL
  LEFT JOIN raw_events r ON r.id = se.raw_event_id
  WHERE s.league = ? AND s.created_at >= ? AND s.created_at < ?
`).iterate(LEAGUE, SINCE, UNTIL)) {
  let s = sits.get(row.situation_id);
  if (!s) {
    s = { id: row.situation_id, type: row.situation_type, created_at: row.created_at, seen: new Set(), rawMissing: 0,
      anyEspn: false, anyEspnInjury: false, anyReporter: false, anyOther: false, anyReporterValid: false,
      espnRows: 0, espnFirst: null, espnFirstDesignation: null, espnExcluded: { outage: 0, backdated: 0 },
      reporter: null, reporterExcluded: { outage: 0, stale_read: 0, backdated: 0, no_valid_published_at: 0 } };
    sits.set(row.situation_id, s);
  }
  if (!row.raw_event_id || s.seen.has(row.raw_event_id)) continue;
  s.seen.add(row.raw_event_id);
  if (!row.rid) {
    s.rawMissing++;
    continue;
  }
  const bucket = bucketOf(row.source_id, row.event_type, row.tier);
  if (bucket === "odds") continue;
  const a = assess(row.pub, row.received_at, row.processed_at);

  // c: composition, every linked row
  if (isEspn(bucket)) s.anyEspn = true;
  else if (isReporter(bucket)) {
    s.anyReporter = true;
    if (a.status === "valid") s.anyReporterValid = true;
  } else s.anyOther = true;

  // b: exclusions apply
  if (bucket === "espn_injuries") {
    s.anyEspnInjury = true;
    if (a.excluded === "outage" || a.excluded === "backdated") {
      s.espnExcluded[a.excluded]++;
      continue;
    }
    s.espnRows++;
    if (a.rec != null && (s.espnFirst == null || a.rec < s.espnFirst)) {
      s.espnFirst = a.rec;
      s.espnFirstDesignation = row.designation ?? null;
    }
  } else if (isReporter(bucket)) {
    if (a.status !== "valid") {
      s.reporterExcluded.no_valid_published_at++;
      continue;
    }
    if (a.excluded) {
      s.reporterExcluded[a.excluded]++;
      continue;
    }
    if (!s.reporter || a.pub < s.reporter.pub) s.reporter = { pub: a.pub, rec: a.rec, bucket, source_id: row.source_id, event_type: row.event_type };
  }
}
log(`b/c: ${sits.size} situations`);
const sitList = [...sits.values()];

// b
const bothRaw = sitList.filter((s) => s.anyEspnInjury && s.anyReporterValid);
const both = sitList.filter((s) => s.espnFirst != null && s.reporter);
const cmp = (a, b) => (a < b ? "before" : a > b ? "after" : "tie");
const tally = (list, f) => list.reduce((acc, s) => ((acc[f(s)] = (acc[f(s)] ?? 0) + 1), acc), { before: 0, tie: 0, after: 0 });
const gapPub = both.map((s) => (s.espnFirst - s.reporter.pub) / MIN);
const gapIngest = both.map((s) => (s.espnFirst - s.reporter.rec) / MIN);
const espnVsReporters = {
  definition: "situations created in the window holding an espn_injuries row and an X/RSS row with a valid published_at, after exclusions. ESPN time = earliest espn_injuries received_at in the situation. Reporter = the X/RSS row with the earliest valid published_at; 'our ingest' = that same row's received_at.",
  espn_time_is_an_upper_bound: "ESPN's own publish time is unknown (the feed carries none). ESPN received_at is when our poll saw the status, so it is an UPPER BOUND on when ESPN's status appeared. 'Reporter before ESPN' therefore means before we saw ESPN, not before ESPN published.",
  situations_with_both_before_exclusions: bothRaw.length,
  situations_with_both_after_exclusions: both.length,
  dropped_by_exclusions: bothRaw.length - both.length,
  reporter_published_vs_espn_received: tally(both, (s) => cmp(s.reporter.pub, s.espnFirst)),
  reporter_our_ingest_vs_espn_received: tally(both, (s) => cmp(s.reporter.rec, s.espnFirst)),
  espn_received_minus_reporter_published_min: dist(gapPub),
  espn_received_minus_reporter_our_ingest_min: dist(gapIngest),
  gaps_over_48h_either_way: gapPub.filter((g) => Math.abs(g) > 48 * 60).length,
  reporter_source_type: both.reduce((acc, s) => ((acc[s.reporter.bucket] = (acc[s.reporter.bucket] ?? 0) + 1), acc), {}),
  espn_rows_per_situation: dist(both.map((s) => s.espnRows)),
  by_situation_type: Object.fromEntries(
    [...new Set(both.map((s) => s.type))].map((t) => {
      const list = both.filter((s) => s.type === t);
      return [t, { n: list.length, reporter_published_before_espn_received: list.filter((s) => s.reporter.pub < s.espnFirst).length,
        reporter_ingest_before_espn_received: list.filter((s) => s.reporter.rec < s.espnFirst).length,
        median_espn_minus_reporter_published_min: dist(list.map((s) => (s.espnFirst - s.reporter.pub) / MIN)).median }];
    }),
  ),
  examples: both.slice(0, EXAMPLES).map((s) => ({
    situation_id: s.id, situation_type: s.type,
    espn_first_received_at: iso(s.espnFirst), espn_first_designation: s.espnFirstDesignation, espn_rows: s.espnRows,
    reporter_source_id: s.reporter.source_id, reporter_event_type: s.reporter.event_type,
    reporter_published_at: iso(s.reporter.pub), reporter_received_at: iso(s.reporter.rec),
  })),
};

// c
const composition = {};
for (const s of sitList) {
  const t = (composition[s.type] ??= { situations: 0, espn_only: 0, x_rss_only: 0, both: 0, other_sources_only: 0, no_non_odds_evidence: 0, x_rss_with_valid_published_at: 0 });
  t.situations++;
  if (s.anyEspn && s.anyReporter) t.both++;
  else if (s.anyEspn) t.espn_only++;
  else if (s.anyReporter) t.x_rss_only++;
  else if (s.anyOther) t.other_sources_only++;
  else t.no_non_odds_evidence++;
  if (s.anyReporterValid) t.x_rss_with_valid_published_at++;
}
for (const t of Object.values(composition)) {
  const base = t.situations - t.no_non_odds_evidence;
  t.shares_of_situations_with_non_odds_evidence_pct = {
    espn_only: pct(t.espn_only, base), x_rss_only: pct(t.x_rss_only, base), both: pct(t.both, base), other_sources_only: pct(t.other_sources_only, base),
  };
}
const orderedComposition = Object.fromEntries(
  Object.entries(composition).sort(([a], [b]) => {
    const rank = (k) => (["injury", "lineup", "roster"].indexOf(k) + 1 || 99);
    return rank(a) - rank(b) || a.localeCompare(b);
  }),
);

/* ── output ─────────────────────────────────────────────────────────────── */

process.stdout.write(JSON.stringify({
  generated_at: new Date().toISOString(),
  db: dbPath,
  read_only: true,
  league: LEAGUE,
  window: { since: SINCE, until: UNTIL, days: DAYS },
  exclusions: {
    outage_received_from: iso(EXCL_FROM_MS),
    outage_received_to: iso(EXCL_TO_MS),
    stale_read_published_more_than_hours_before_received: STALE_HOURS,
    backdated: "processed_at more than 2h after received_at (eventTime adapters)",
    applies_to: "parts a and b, every source including ESPN; part c uses every linked row",
  },
  a_steady_state_lag: steadyStateLag,
  b_espn_vs_reporters: espnVsReporters,
  c_evidence_mix_by_situation_type: {
    definition: "ESPN = any source_id 'espn' row (injuries or transactions); X/RSS = any x_*, sid_* or rss_* row; other = any other non-odds source. Odds rows ignored. Every linked row counts (no exclusions).",
    by_type: orderedComposition,
    evidence_links_whose_raw_row_is_gone: sitList.reduce((a, s) => a + s.rawMissing, 0),
  },
  caveats: [
    "ESPN's own publish time is unknown. ESPN received_at is an upper bound on when ESPN's status appeared; it includes our polling delay (15 min standard tier, nothing polls 07:00-11:59 UTC).",
    "Part b uses the earliest ESPN row in the situation. A situation can hold several ESPN rows (one per designation change), and the earliest may describe an earlier status than the reporter's post. gaps_over_48h_either_way counts the cases most likely to be that.",
    "The reporter's lag (published -> our ingest) also includes our polling delay, so 'reporter ingest before ESPN received' compares two polled times.",
    "Rows in the outage window and stale reads are dropped from a and b, which removes real rows; the counts dropped are reported.",
    "Situations are those created in the window; their evidence may have been received earlier. A raw event that should have joined a situation but did not is invisible.",
  ],
}, null, 2) + "\n");
db.close();
log(`done in ${Math.round(process.uptime())}s, peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);
