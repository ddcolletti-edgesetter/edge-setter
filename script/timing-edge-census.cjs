#!/usr/bin/env node
/**
 * READ-ONLY census: how much earlier than the public do we actually have a story?
 *
 *   node script/timing-edge-census.cjs <pipeline.db> [--since=2026-09-01] [--top=10]
 *
 * Prints one JSON document to stdout (progress lines go to stderr). Opens the
 * database with { readonly: true, fileMustExist: true } and PRAGMA query_only,
 * and imports no app module (importing store.ts opens the DB read-write).
 *
 * TIMESTAMPS: WHAT IS REAL AND WHAT IS NOT
 *
 *   Our time. raw_events.received_at is when the adapter inserted the row (ours).
 *     The exceptions are adapters that call insertRawEvent with { eventTime },
 *     which sets received_at to the SOURCE's date: ESPN NFL/CFB transactions and
 *     the *-historical backfills. A row whose processed_at is more than
 *     BACKDATE_MS after its received_at is treated as backdated, and its
 *     processed_at (also ours, and never earlier than the real ingest) is used
 *     instead. That only ever makes our time LATER, so it can only shrink a lead.
 *
 *   The source's own time. Read from the payload: published_at, publishedAt,
 *     pubDate, occurred_at, event_time, or `date` when it has a clock time.
 *     Date-only values are not used.
 *
 *   The confirmation time. Only a timestamp the confirming source published
 *     counts. The stored table (situation_public_confirmations.confirmed_at)
 *     takes payload.published_at and FALLS BACK TO OUR received_at when there is
 *     none (public-confirmation.ts confirmationTimestamp). This script sorts every
 *     stored row into one of the two and leaves the fallback rows out of the
 *     headline numbers.
 *
 * TWO POPULATIONS
 *
 *   stored         the rows situation_public_confirmations holds (the source of
 *                  the "44 NFL injury confirmations"). By construction it only
 *                  holds positive leads: maybeRecordPublicConfirmation drops any
 *                  pickup timed at or before situations.created_at, and any
 *                  situation a wire/official source founded. So it can never
 *                  show us being late.
 *   reconstructed  every situation whose linked raw events include one from a
 *                  confirmation source (the same rule, mirrored below), with no
 *                  ordering guard. The earliest such event is the confirmation;
 *                  the earliest linked raw event of any kind is our first
 *                  evidence. This is the population that can go negative.
 *
 * matchConfirmationSource below mirrors server/pipeline/public-confirmation.ts
 * (as of e6a0720). Keep them in step. The polling table mirrors
 * server/pipeline/ingestion.ts (FAST 5 min, STANDARD 15 min, active hours
 * 12:00-06:59 UTC).
 */
const Database = require("better-sqlite3");

const args = process.argv.slice(2);
const dbPath = args.find((a) => !a.startsWith("--"));
if (!dbPath) {
  console.error("usage: node script/timing-edge-census.cjs <pipeline.db> [--since=YYYY-MM-DD] [--top=10]");
  process.exit(2);
}
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const SINCE = flag("since") ?? null;
if (SINCE && !Number.isFinite(Date.parse(SINCE))) {
  console.error(`--since is not a date: ${SINCE}`);
  process.exit(2);
}
const TOP = Number(flag("top") ?? 10);

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
db.pragma("query_only = ON");
const log = (msg) => console.error(`[timing-edge] ${msg}`);

const MIN = 60_000;
const BACKDATE_MS = 2 * 60 * MIN;
const QUIET_START_H = 7; // 07:00-11:59 UTC: ingestion.ts isActiveHours() is false
const QUIET_END_H = 12;

/* ── helpers ─────────────────────────────────────────────────────────────── */

const ms = (v) => {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const iso = (t) => (t == null ? null : new Date(t).toISOString());
const inQuiet = (t) => {
  if (t == null) return false;
  const h = new Date(t).getUTCHours();
  return h >= QUIET_START_H && h < QUIET_END_H;
};
const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

function quantile(sorted, p) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Distribution-free 95% interval for the median (binomial order statistics). */
function medianCi95(sorted) {
  const n = sorted.length;
  if (n < 6) return null;
  const half = 0.98 * Math.sqrt(n); // 1.96 * sqrt(n) / 2
  const lo = Math.max(1, Math.floor(n / 2 - half));
  const hi = Math.min(n, Math.ceil(n / 2 + half + 1));
  return [round1(sorted[lo - 1]), round1(sorted[hi - 1])];
}

function leadSummary(values) {
  const v = values.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  return {
    n: v.length,
    median: round1(quantile(v, 0.5)),
    p25: round1(quantile(v, 0.25)),
    p75: round1(quantile(v, 0.75)),
    min: round1(v[0] ?? null),
    max: round1(v[v.length - 1] ?? null),
    median_ci95: medianCi95(v),
    lead_ge_10min: v.filter((x) => x >= 10).length,
    negative_we_were_late: v.filter((x) => x < 0).length,
    zero: v.filter((x) => x === 0).length,
    small_sample: v.length < 10,
  };
}

function groupSummary(rows, keyOf, valueOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row) ?? "(none)";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(valueOf(row));
  }
  return Object.fromEntries(
    [...groups.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([key, values]) => [key, leadSummary(values)]),
  );
}

/** The source's own time from a payload, or null. */
function publishedTime(payload) {
  if (!payload || typeof payload !== "object") return null;
  for (const key of ["published_at", "publishedAt", "pubDate", "occurred_at", "event_time"]) {
    const t = ms(payload[key]);
    if (t != null) return { ms: t, key };
  }
  const date = payload.date;
  if (typeof date === "string" && /\d{1,2}:\d{2}/.test(date)) {
    const t = ms(date);
    if (t != null) return { ms: t, key: "date" };
  }
  return null;
}

/** Our ingest time for a raw_events row (see header). */
function ingestTime(receivedAt, processedAt) {
  const rec = ms(receivedAt);
  const proc = ms(processedAt);
  if (rec != null && proc != null && proc - rec > BACKDATE_MS) return { ms: proc, backdated: true };
  return { ms: rec ?? proc, backdated: false };
}

function sourceName(sourceId, payload) {
  const p = payload ?? {};
  const fromSources = Array.isArray(p.sources) ? p.sources.find((s) => typeof s?.name === "string")?.name : null;
  return p.author || fromSources || p.outlet || p.rss_feed || sourceId || "(unknown)";
}

function sourceFamily(sourceId) {
  const id = String(sourceId ?? "");
  for (const [prefix, family] of [["x_", "x"], ["sid_", "cfb_sid"], ["rss_", "rss"], ["on3_", "on3"], ["247sports_", "247sports"]]) {
    if (id.startsWith(prefix)) return family;
  }
  return id || "(unknown)";
}

/* ── mirror of public-confirmation.ts matchConfirmationSource ─────────────── */

const WIRE_CONFIRMATION_SOURCES = [
  "adam schefter", "ian rapoport", "shams charania", "adrian wojnarowski", "ken rosenthal",
  "jeff passan", "jon heyman", "tom pelissero", "jay glazer", "jeremy fowler",
  "espn nfl", "espn nba", "espn mlb", "ap sports", "nfl network",
];
const OWN_INGESTION_SOURCE_TYPES = new Set(["league_api", "sports_api"]);

function isOwnScheduledRssFeed(sourceId, p) {
  if (typeof sourceId === "string" && sourceId.startsWith("rss_")) return true;
  if (typeof p.rss_feed === "string" && p.rss_feed.trim().length > 0) return true;
  const entries = Array.isArray(p.sources) ? p.sources : [];
  return entries.some((s) => typeof s?.id === "string" && s.id.startsWith("rss_"));
}

function matchConfirmationSource(sourceId, payload) {
  const p = payload ?? {};
  const entries = Array.isArray(p.sources) ? p.sources : [];
  const names = [p.author, ...entries.map((s) => s?.name), ...(Array.isArray(p.source_labels) ? p.source_labels : [])]
    .filter((v) => typeof v === "string" && v.trim().length > 0);
  const types = [...(Array.isArray(p.source_types) ? p.source_types : []), ...entries.map((s) => s?.type)]
    .filter((v) => typeof v === "string");
  const officialName = names.find((n) => /\bofficial\b/i.test(n));
  if (types.some((t) => /^official$|^official_source$|^team_official$|^league_official$/i.test(t)) || officialName) {
    return { name: officialName ?? names[0] ?? sourceId ?? "official source", reason: "official" };
  }
  if (types.some((t) => OWN_INGESTION_SOURCE_TYPES.has(t.toLowerCase()))) return null;
  if (isOwnScheduledRssFeed(sourceId, p)) return null;
  const tier = String(p.source_tier ?? p.tier ?? p.trust_tier ?? "");
  if (tier && tier !== "tier1") return null;
  const wireName = names.find((n) => WIRE_CONFIRMATION_SOURCES.some((w) => n.toLowerCase().includes(w)));
  return wireName ? { name: wireName, reason: "tier1_wire" } : null;
}

/* ── schema check ────────────────────────────────────────────────────────── */

const hasTable = (name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
for (const t of ["situations", "situation_events", "raw_events"]) {
  if (!hasTable(t)) {
    console.error(`missing table ${t}: is this pipeline.db?`);
    process.exit(2);
  }
}
const hasStoredTable = hasTable("situation_public_confirmations");

/* ── 1. situations ───────────────────────────────────────────────────────── */

log("reading situations");
const situations = new Map();
for (const s of db.prepare(`
  SELECT situation_id, sport, league, situation_type, created_at
  FROM situations ${SINCE ? "WHERE created_at >= ?" : ""}
`).iterate(...(SINCE ? [SINCE] : []))) {
  situations.set(s.situation_id, {
    id: s.situation_id,
    sport: s.sport,
    league: s.league,
    type: s.situation_type,
    createdMs: ms(s.created_at),
    linkedRaw: 0,
    missingRaw: 0,
    first: null, // earliest-ingested linked raw event
    conf: null, // earliest confirmation-source event with a published time
    confIngestOnly: null, // earliest confirmation-source event without one
  });
}
log(`${situations.size} situations`);

/* ── 2. situation evidence (streamed in situation order, index-backed) ──── */

log("scanning situation_events -> raw_events");
const evidenceStmt = db.prepare(`
  SELECT se.situation_id, se.raw_event_id, se.recorded_at,
         r.id AS rid, r.source_id, r.source_type, r.received_at, r.processed_at, r.payload
  FROM situation_events se
  LEFT JOIN raw_events r ON r.id = se.raw_event_id
  WHERE se.raw_event_id IS NOT NULL
  ORDER BY se.situation_id
`);
let currentSit = null;
let seen = new Set();
let scanned = 0;
for (const row of evidenceStmt.iterate()) {
  if (++scanned % 100_000 === 0) log(`  ${scanned} evidence rows`);
  const sit = situations.get(row.situation_id);
  if (!sit) continue;
  if (row.situation_id !== currentSit) {
    currentSit = row.situation_id;
    seen = new Set();
  }
  if (seen.has(row.raw_event_id)) continue;
  seen.add(row.raw_event_id);

  if (!row.rid) {
    // raw row gone: situation_events.recorded_at is the raw's received_at.
    sit.missingRaw++;
    const t = ms(row.recorded_at);
    if (t != null && (!sit.first || t < sit.first.ingestMs)) {
      sit.first = { rawId: row.raw_event_id, sourceId: null, name: "(raw row missing)", family: "(raw row missing)",
        ingestMs: t, publishedMs: null, publishedKey: null, backdated: false, isConfirmationSource: false, rawMissing: true };
    }
    continue;
  }
  sit.linkedRaw++;
  const payload = parseJson(row.payload) ?? {};
  const ingest = ingestTime(row.received_at, row.processed_at);
  const pub = publishedTime(payload);
  const match = matchConfirmationSource(row.source_id, payload);

  if (ingest.ms != null && (!sit.first || ingest.ms < sit.first.ingestMs)) {
    sit.first = {
      rawId: row.rid,
      sourceId: row.source_id,
      name: sourceName(row.source_id, payload),
      family: sourceFamily(row.source_id),
      ingestMs: ingest.ms,
      publishedMs: pub?.ms ?? null,
      publishedKey: pub?.key ?? null,
      backdated: ingest.backdated,
      isConfirmationSource: !!match,
      rawMissing: false,
    };
  }
  if (match) {
    const candidate = { rawId: row.rid, name: match.name, reason: match.reason, sourceId: row.source_id,
      ms: pub?.ms ?? null, key: pub?.key ?? null, ingestMs: ingest.ms };
    if (pub) {
      if (!sit.conf || pub.ms < sit.conf.ms) sit.conf = candidate;
    } else if (!sit.confIngestOnly || (ingest.ms ?? Infinity) < (sit.confIngestOnly.ingestMs ?? Infinity)) {
      sit.confIngestOnly = candidate;
    }
  }
}
log(`${scanned} evidence rows scanned`);

/* ── 3. the stored confirmations table ───────────────────────────────────── */

let stored = null;
const storedIds = new Set();
if (hasStoredTable) {
  log("reading situation_public_confirmations");
  const rows = db.prepare(`
    SELECT c.situation_id, c.confirmed_at, c.detection_lead_minutes, c.source_name, c.confirmation_reason,
           c.raw_event_id, r.received_at AS raw_received_at, r.payload AS raw_payload
    FROM situation_public_confirmations c
    LEFT JOIN raw_events r ON r.id = c.raw_event_id
  `).all();
  const entries = [];
  for (const c of rows) {
    const sit = situations.get(c.situation_id);
    if (SINCE && !sit) continue;
    storedIds.add(c.situation_id);
    const confirmedMs = ms(c.confirmed_at);
    const payload = parseJson(c.raw_payload) ?? {};
    const publishedMs = ms(payload.published_at);
    const receivedMs = ms(c.raw_received_at);
    let timeKind = "unknown";
    if (publishedMs != null && publishedMs === confirmedMs) timeKind = "source_published";
    else if (receivedMs != null && receivedMs === confirmedMs) timeKind = "our_ingest_fallback";
    else if (!c.raw_event_id || c.raw_received_at == null) timeKind = "raw_row_missing";
    const first = sit?.first ?? null;
    entries.push({
      situation_id: c.situation_id,
      league: sit?.league ?? null,
      situation_type: sit?.type ?? null,
      source_name: c.source_name,
      reason: c.confirmation_reason,
      confirmed_at: c.confirmed_at,
      confirmation_time_kind: timeKind,
      confirmed_in_first_hour_after_quiet: timeKind === "our_ingest_fallback" && confirmedMs != null && new Date(confirmedMs).getUTCHours() === QUIET_END_H,
      stored_lead_min: c.detection_lead_minutes,
      lead_vs_our_ingest_min: first && confirmedMs != null ? round1((confirmedMs - first.ingestMs) / MIN) : null,
      lead_vs_source_published_min: first?.publishedMs != null && confirmedMs != null ? round1((confirmedMs - first.publishedMs) / MIN) : null,
    });
  }
  const external = entries.filter((e) => e.confirmation_time_kind === "source_published");
  const count = (list, key) => list.reduce((acc, e) => ((acc[e[key] ?? "(none)"] = (acc[e[key] ?? "(none)"] ?? 0) + 1), acc), {});
  stored = {
    rows: entries.length,
    by_confirmation_time_kind: count(entries, "confirmation_time_kind"),
    by_league: count(entries, "league"),
    by_league_and_type: count(entries.map((e) => ({ k: `${e.league}/${e.situation_type}` })), "k"),
    by_reason: count(entries, "reason"),
    by_source_name: count(entries, "source_name"),
    ingest_fallback_confirmed_12_00_to_12_59_utc: entries.filter((e) => e.confirmed_in_first_hour_after_quiet).length,
    stored_lead_min_all_rows: leadSummary(entries.map((e) => e.stored_lead_min)),
    external_only: {
      note: "rows whose confirmed_at is the source's own published_at; the headline-eligible subset of the stored table",
      lead_vs_our_ingest: leadSummary(external.map((e) => e.lead_vs_our_ingest_min)),
      lead_vs_source_published: leadSummary(external.map((e) => e.lead_vs_source_published_min)),
      by_league_and_type: groupSummary(external, (e) => `${e.league}/${e.situation_type}`, (e) => e.lead_vs_our_ingest_min),
    },
    nfl_injury_rows: (() => {
      const nfl = entries.filter((e) => e.league === "NFL" && /injur/i.test(String(e.situation_type)));
      return {
        rows: nfl.length,
        by_confirmation_time_kind: count(nfl, "confirmation_time_kind"),
        by_source_name: count(nfl, "source_name"),
        stored_lead_min: leadSummary(nfl.map((e) => e.stored_lead_min)),
        external_lead_vs_our_ingest: leadSummary(nfl.filter((e) => e.confirmation_time_kind === "source_published").map((e) => e.lead_vs_our_ingest_min)),
      };
    })(),
  };
}

/* ── 4. reconstructed population ─────────────────────────────────────────── */

const cases = [];
let withEvidence = 0;
let confIngestOnlyCount = 0;
for (const sit of situations.values()) {
  if (sit.first) withEvidence++;
  if (!sit.conf) {
    if (sit.confIngestOnly) confIngestOnlyCount++;
    continue;
  }
  const first = sit.first;
  if (!first) continue;
  cases.push({
    situation_id: sit.id,
    sport: sit.sport,
    league: sit.league,
    situation_type: sit.type,
    first_raw_event_id: first.rawId,
    first_source_id: first.sourceId,
    first_source_name: first.name,
    first_source_family: first.family,
    first_ingested_at: iso(first.ingestMs),
    first_source_published_at: iso(first.publishedMs),
    first_published_key: first.publishedKey,
    first_is_confirmation_source: first.isConfirmationSource,
    confirmation_raw_event_id: sit.conf.rawId,
    confirmation_source: sit.conf.name,
    confirmation_reason: sit.conf.reason,
    confirmation_published_at: iso(sit.conf.ms),
    confirmation_published_key: sit.conf.key,
    in_stored_table: storedIds.has(sit.id),
    lead_vs_our_ingest_min: round1((sit.conf.ms - first.ingestMs) / MIN),
    lead_vs_source_published_min: first.publishedMs != null ? round1((sit.conf.ms - first.publishedMs) / MIN) : null,
    flags: [
      first.backdated && "first_ingest_backdated_used_processed_at",
      first.rawMissing && "first_raw_row_missing",
      inQuiet(first.publishedMs) && "first_published_in_quiet_window",
      inQuiet(sit.conf.ms) && "confirmation_published_in_quiet_window",
    ].filter(Boolean),
  });
}
const byIngest = (c) => c.lead_vs_our_ingest_min;
const sortedCases = [...cases].sort((a, b) => b.lead_vs_our_ingest_min - a.lead_vs_our_ingest_min);
const ownFirst = cases.filter((c) => !c.first_is_confirmation_source);
const firstPubQuiet = cases.filter((c) => c.flags.includes("first_published_in_quiet_window"));
const firstPubActive = cases.filter((c) => c.first_source_published_at && !c.flags.includes("first_published_in_quiet_window"));

const reconstructed = {
  definition: "situations whose linked raw events include a confirmation source with a published time; confirmation = earliest such published time; our first evidence = earliest-ingested linked raw event",
  n: cases.length,
  lead_vs_our_ingest: leadSummary(cases.map(byIngest)),
  lead_vs_source_published: leadSummary(cases.map((c) => c.lead_vs_source_published_min)),
  confirmation_source_was_our_first_evidence: cases.length - ownFirst.length,
  excluding_wire_or_official_first: leadSummary(ownFirst.map(byIngest)),
  in_stored_table: cases.filter((c) => c.in_stored_table).length,
  by_sport: groupSummary(cases, (c) => c.sport, byIngest),
  by_league: groupSummary(cases, (c) => c.league, byIngest),
  by_situation_type: groupSummary(cases, (c) => c.situation_type, byIngest),
  by_league_and_type: groupSummary(cases, (c) => `${c.league}/${c.situation_type}`, byIngest),
  by_first_source_family: groupSummary(cases, (c) => c.first_source_family, byIngest),
  by_first_source_name: Object.fromEntries(
    Object.entries(groupSummary(cases, (c) => c.first_source_name, byIngest)).slice(0, 25),
  ),
  by_confirmation_source: groupSummary(cases, (c) => c.confirmation_source, byIngest),
  quiet_window: {
    first_evidence_published_07_12_utc: leadSummary(firstPubQuiet.map(byIngest)),
    first_evidence_published_other_hours: leadSummary(firstPubActive.map(byIngest)),
    confirmation_published_07_12_utc: cases.filter((c) => c.flags.includes("confirmation_published_in_quiet_window")).length,
  },
  largest_leads: sortedCases.slice(0, TOP),
  most_negative_leads: [...sortedCases].reverse().slice(0, TOP),
};

/* ── 5. ingestion latency per source feed ────────────────────────────────── */

log("scanning raw_events for ingestion latency");
const PUB_SQL = `CASE WHEN json_valid(payload) THEN COALESCE(
  json_extract(payload, '$.published_at'), json_extract(payload, '$.publishedAt'),
  json_extract(payload, '$.pubDate'), json_extract(payload, '$.occurred_at'),
  json_extract(payload, '$.event_time')) END`;
const DATE_SQL = `CASE WHEN json_valid(payload) THEN json_extract(payload, '$.date') END`;
const perSource = new Map();
let rawScanned = 0;
for (const r of db.prepare(`
  SELECT source_id, source_type, received_at, processed_at, ${PUB_SQL} AS pub, ${DATE_SQL} AS pdate
  FROM raw_events ${SINCE ? "WHERE received_at >= ?" : ""}
`).iterate(...(SINCE ? [SINCE] : []))) {
  if (++rawScanned % 200_000 === 0) log(`  ${rawScanned} raw rows`);
  const id = r.source_id ?? "(none)";
  let s = perSource.get(id);
  if (!s) {
    s = { types: new Set(), n: 0, backdated: 0, ingestMinutes: [], latQuiet: [], latActive: [], negative: 0, hourHist: new Array(24).fill(0) };
    perSource.set(id, s);
  }
  s.n++;
  s.types.add(r.source_type);
  const ingest = ingestTime(r.received_at, r.processed_at);
  if (ingest.backdated) s.backdated++;
  if (ingest.ms == null) continue;
  s.hourHist[new Date(ingest.ms).getUTCHours()]++;
  if (!ingest.backdated) s.ingestMinutes.push(Math.floor(ingest.ms / MIN));
  let pub = ms(typeof r.pub === "string" ? r.pub : null);
  if (pub == null && typeof r.pdate === "string" && /\d{1,2}:\d{2}/.test(r.pdate)) pub = ms(r.pdate);
  if (pub == null || ingest.backdated) continue;
  const lat = (ingest.ms - pub) / MIN;
  if (lat < 0) s.negative++;
  (inQuiet(pub) ? s.latQuiet : s.latActive).push(lat);
}
log(`${rawScanned} raw rows scanned`);

function configuredInterval(sourceId) {
  const id = String(sourceId);
  const active = "active hours only: 12:00-06:59 UTC (nothing polls 07:00-11:59 UTC)";
  if (id.startsWith("x_")) return { interval: "5 min (tier1, fast tier) or 15 min (tier2, standard tier, and only 13:00-04:59 UTC)", window: active, note: "tier is not stored on the row" };
  if (id.startsWith("sid_")) return { interval: "5 min (fast tier)", window: active };
  if (id === "the_odds_api") return { interval: "15 min (standard tier), subject to the adapter's own fetch-state throttle", window: active };
  return { interval: "15 min (standard tier)", window: active };
}
function latencyStats(values) {
  const v = [...values].sort((a, b) => a - b);
  return { n: v.length, median_min: round1(quantile(v, 0.5)), p25_min: round1(quantile(v, 0.25)), p75_min: round1(quantile(v, 0.75)), p90_min: round1(quantile(v, 0.9)) };
}
const latency = {};
for (const [id, s] of [...perSource.entries()].sort((a, b) => b[1].n - a[1].n)) {
  const minutes = [...new Set(s.ingestMinutes)].sort((a, b) => a - b);
  const gaps = [];
  let gapsSpanningQuiet = 0;
  for (let i = 1; i < minutes.length; i++) {
    const g = minutes[i] - minutes[i - 1];
    if (g >= 5 * 60) {
      if (inQuiet((minutes[i - 1] + 1) * MIN) || inQuiet((minutes[i] - 1) * MIN) || g >= 24 * 60) gapsSpanningQuiet++;
      continue;
    }
    gaps.push(g);
  }
  gaps.sort((a, b) => a - b);
  const all = [...s.latActive, ...s.latQuiet];
  latency[id] = {
    family: sourceFamily(id),
    source_types: [...s.types],
    rows: s.n,
    configured: configuredInterval(id),
    observed_median_gap_between_ingest_batches_min: round1(quantile(gaps, 0.5)),
    observed_gaps_over_5h: gapsSpanningQuiet,
    rows_with_source_published_time: all.length,
    publish_to_ingest: latencyStats(all),
    publish_to_ingest_published_07_12_utc: latencyStats(s.latQuiet),
    publish_to_ingest_published_other_hours: latencyStats(s.latActive),
    published_after_ingest_rows: s.negative,
    backdated_rows_excluded: s.backdated,
    ingested_07_12_utc_rows: s.hourHist.slice(QUIET_START_H, QUIET_END_H).reduce((a, b) => a + b, 0),
  };
}
const familyLatency = {};
{
  const fam = new Map();
  for (const [id, s] of perSource.entries()) {
    const f = sourceFamily(id);
    if (!fam.has(f)) fam.set(f, { rows: 0, quiet: [], active: [] });
    const g = fam.get(f);
    g.rows += s.n;
    g.quiet.push(...s.latQuiet);
    g.active.push(...s.latActive);
  }
  for (const [f, g] of [...fam.entries()].sort((a, b) => b[1].rows - a[1].rows)) {
    familyLatency[f] = {
      rows: g.rows,
      publish_to_ingest: latencyStats([...g.quiet, ...g.active]),
      published_07_12_utc: latencyStats(g.quiet),
      published_other_hours: latencyStats(g.active),
    };
  }
}

/* ── 6. what is missing, and is N enough ─────────────────────────────────── */

const n = reconstructed.lead_vs_our_ingest.n;
const verdict =
  n < 30 ? `N=${n}: too small to state a median Timing Edge; report individual cases only.`
  : n < 100 ? `N=${n}: indicative only. Quote the median with its 95% interval, not alone, and do not quote subgroups with n<10.`
  : `N=${n}: enough for an overall median (see median_ci95). Subgroups with n<10 are flagged small_sample.`;
const leaguesWithConfirmationSources = {};
for (const sit of situations.values()) {
  const k = sit.league;
  leaguesWithConfirmationSources[k] ??= { situations: 0, with_external_confirmation: 0, with_ingest_only_confirmation: 0 };
  leaguesWithConfirmationSources[k].situations++;
  if (sit.conf) leaguesWithConfirmationSources[k].with_external_confirmation++;
  else if (sit.confIngestOnly) leaguesWithConfirmationSources[k].with_ingest_only_confirmation++;
}
const missingRaw = [...situations.values()].reduce((a, s) => a + s.missingRaw, 0);

const output = {
  generated_at: new Date().toISOString(),
  db: dbPath,
  since: SINCE,
  read_only: true,
  coverage: {
    situations: situations.size,
    with_linked_raw_evidence: withEvidence,
    with_external_confirmation_time: cases.length,
    with_confirmation_source_but_no_published_time_excluded: confIngestOnlyCount,
    with_no_confirmation_source_at_all: situations.size - cases.length - confIngestOnlyCount,
    evidence_rows_whose_raw_event_is_gone: missingRaw,
    by_league: leaguesWithConfirmationSources,
  },
  verdict,
  caveats: [
    "The stored table can never show a negative lead: maybeRecordPublicConfirmation drops pickups timed at or before situations.created_at and situations a wire/official source founded. Use the reconstructed population for 'were we late'.",
    "Confirmation sources are only what public-confirmation.ts recognises: team/league 'official' types or names, and 15 named tier-1 wires. ESPN/MLB/balldontlie API feeds are our own ingestion and never count. A situation the public learned about from any other outlet has no confirmation time here.",
    "Our first evidence is the earliest raw event linked to the situation. A raw event that should have joined a situation but did not match is invisible, so leads can be understated or overstated.",
    "Leads vs our ingest include our own polling delay; leads vs the source's published time do not. The gap between the two is roughly our ingestion latency.",
    "Nothing polls 07:00-11:59 UTC. A story published in that window is ingested at ~12:00 at the earliest, which shrinks our lead; a confirmation stored with our-ingest fallback time in that window would inflate it (those rows are excluded from headline numbers and counted under stored.ingest_fallback_confirmed_12_00_to_12_59_utc).",
    "Rows whose processed_at is more than 2h after received_at are treated as backdated (eventTime adapters: ESPN transactions, *-historical), and processed_at is used as our time.",
  ],
  reconstructed,
  stored,
  ingestion_latency_by_family: familyLatency,
  ingestion_latency_by_source: latency,
};
process.stdout.write(JSON.stringify(output, null, 2) + "\n");
db.close();
log(`done in ${Math.round(process.uptime())}s, peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);
