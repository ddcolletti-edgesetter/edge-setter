#!/usr/bin/env node
/**
 * READ-ONLY census: a situation's report count over its whole span vs over its
 * current episode (server/pipeline/situation-episode.ts).
 *
 *   node script/situation-episode-census.cjs <pipeline.db> [--ids=sit_a,sit_b] [--gap-hours=72]
 *   node script/situation-episode-census.cjs <pipeline.db> --families
 *   node script/situation-episode-census.cjs <pipeline.db> --boundaries [--days=30] [--gap-hours=72]
 *        (Render: /var/data/pipeline.db)
 *
 * --families: identities (canonical_hash) held by more than one situation row,
 *   i.e. the episode rows the engine's miss-path resolver has minted. Count,
 *   then the top 10 by row count with each row's id, created_at and last
 *   evidence time.
 * --boundaries: inside EXISTING rows, evidence gaps over --gap-hours whose later
 *   event falls in the last --days days, per league and situation_type. Each is
 *   a place an old row absorbed a later story (via the match path or the
 *   time-free id). Also the largest evidence-row count of any one situation
 *   with evidence in the window (the resolver reads every evidence row of each
 *   family row, uncapped).
 *
 * Opens the database { readonly: true, fileMustExist: true } with PRAGMA
 * query_only and imports no app module (importing store.ts opens the DB
 * read-write). Rewrites nothing.
 *
 * Mirrors the server rules:
 *   - evidence = situation_events of kind situation_created / situation_matched;
 *     its time is observed_at, else recorded_at;
 *   - current episode = walk back from the newest evidence until a gap over
 *     --gap-hours; every other row with a raw_event_id goes with the evidence
 *     row of the same raw event;
 *   - report count = distinct sources over raw-backed rows that are not
 *     snapshot_created (deriveSourceTrail): raw_events.source_id, else the
 *     situation_events.source_id when the raw row is gone.
 *
 * Default ids: the six lead-lane / featured rows on the live boards at
 * 2026-12-09T17:41Z (DAL, PHI, NE, ALA, UGA, NO) and DEN operator_note.
 */
const Database = require("better-sqlite3");

const args = process.argv.slice(2);
const dbPath = args.find((a) => !a.startsWith("--"));
if (!dbPath) {
  console.error("usage: node script/situation-episode-census.cjs <pipeline.db> [--ids=a,b] [--gap-hours=72]");
  process.exit(2);
}
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const GAP_MS = Number(flag("gap-hours") ?? 72) * 3_600_000;
const IDS = (flag("ids") ?? [
  "sit_dedfdc55f888259779941742", // NFL DAL coaching change (lead lane)
  "sit_06fd9038f9965b0e48c30220", // NFL PHI eligibility ruling (lead lane)
  "sit_641e562f68fd48e66bc784c8", // NFL NE roster move (featured)
  "sit_22419fbf709e20796455f089", // CFB ALA coaching change (lead lane)
  "sit_7bb297b500391c0d602376a1", // CFB UGA coaching change (lead lane)
  "sit_7b98433496a328c89a64b619", // CFB NO roster move (featured)
  "sit_662a266ffd72d6e98f848393", // NFL DEN operator_note
].join(",")).split(",").map((s) => s.trim()).filter(Boolean);

const MODE_FAMILIES = args.includes("--families");
const MODE_BOUNDARIES = args.includes("--boundaries");
const DAYS = Number(flag("days") ?? 30);

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
db.pragma("query_only = ON");
for (const t of ["situations", "situation_events", "raw_events"]) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)) {
    console.error(`missing table ${t}: is this pipeline.db?`);
    process.exit(2);
  }
}

const EVIDENCE = new Set(["situation_created", "situation_matched"]);
const ms = (v) => (typeof v === "string" && v && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);
const timeOf = (e) => ms(e.observed_at) ?? ms(e.recorded_at);

// Evidence times only: scalar columns through idx_situation_events_situation,
// payload_json never read.
const evidenceTimesQ = db.prepare(`
  SELECT observed_at, recorded_at FROM situation_events
  WHERE situation_id = ? AND kind IN ('situation_created', 'situation_matched')`);
const evidenceTimes = (id) => evidenceTimesQ.all(id).map(timeOf).filter((t) => t != null).sort((a, b) => a - b);
const isoOrNull = (t) => (t == null ? null : new Date(t).toISOString());

if (MODE_FAMILIES) {
  const families = db.prepare(`
    SELECT canonical_hash, COUNT(*) AS n, MIN(league) AS league, MIN(situation_type) AS situation_type
    FROM situations GROUP BY canonical_hash HAVING COUNT(*) > 1 ORDER BY n DESC, canonical_hash`).all();
  const rowsQ = db.prepare("SELECT situation_id, created_at FROM situations WHERE canonical_hash = ? ORDER BY created_at, situation_id");
  const top = families.slice(0, 10).map((f) => ({
    family: f.canonical_hash.slice(0, 8),
    canonical_hash: f.canonical_hash,
    league: f.league,
    type: f.situation_type,
    rows: rowsQ.all(f.canonical_hash).map((r) => {
      const times = evidenceTimes(r.situation_id);
      return { situation_id: r.situation_id, created_at: r.created_at, last_evidence_at: isoOrNull(times[times.length - 1] ?? null) };
    }),
  }));
  console.log(JSON.stringify({
    db: dbPath, as_of: new Date().toISOString(), mode: "families",
    families_with_more_than_one_row: families.length,
    rows_in_those_families: families.reduce((n, f) => n + f.n, 0),
    top_10: top,
  }, null, 2));
  process.exit(0);
}

if (MODE_BOUNDARIES) {
  const cutoff = Date.now() - DAYS * 86_400_000;
  const situations = db.prepare("SELECT situation_id, league, situation_type FROM situations").all();
  const byKey = new Map();
  let rowsWithEvidenceInWindow = 0;
  let rowsWithBoundary = 0;
  let maxEvidence = { situation_id: null, evidence_rows: 0 };
  for (const s of situations) {
    const times = evidenceTimes(s.situation_id);
    if (times.length === 0 || times[times.length - 1] < cutoff) continue;
    rowsWithEvidenceInWindow += 1;
    if (times.length > maxEvidence.evidence_rows) maxEvidence = { situation_id: s.situation_id, league: s.league, type: s.situation_type, evidence_rows: times.length };
    let gaps = 0;
    for (let i = 1; i < times.length; i++) {
      if (times[i] >= cutoff && times[i] - times[i - 1] > GAP_MS) gaps += 1;
    }
    const key = `${s.league}\t${s.situation_type}`;
    const agg = byKey.get(key) ?? { league: s.league, type: s.situation_type, rows_in_window: 0, rows_with_gap: 0, gaps: 0 };
    agg.rows_in_window += 1;
    if (gaps > 0) { agg.rows_with_gap += 1; rowsWithBoundary += 1; }
    agg.gaps += gaps;
    byKey.set(key, agg);
  }
  const perLeagueType = [...byKey.values()].sort((a, b) => b.gaps - a.gaps || a.league.localeCompare(b.league) || a.type.localeCompare(b.type));
  console.log(JSON.stringify({
    db: dbPath, as_of: new Date().toISOString(), mode: "boundaries",
    days: DAYS, gap_hours: GAP_MS / 3_600_000,
    situations_scanned: situations.length,
    rows_with_evidence_in_window: rowsWithEvidenceInWindow,
    rows_with_gap_in_window: rowsWithBoundary,
    gaps_in_window: perLeagueType.reduce((n, r) => n + r.gaps, 0),
    max_evidence_rows_one_situation: maxEvidence,
    per_league_type: perLeagueType,
  }, null, 2));
  process.exit(0);
}

const situationQ = db.prepare("SELECT situation_id, league, situation_type, teams_json, created_at FROM situations WHERE situation_id = ?");
const eventsQ = db.prepare(`
  SELECT e.kind, e.raw_event_id, e.source_id AS event_source_id, e.observed_at, e.recorded_at, r.source_id AS raw_source_id
  FROM situation_events e LEFT JOIN raw_events r ON r.id = e.raw_event_id
  WHERE e.situation_id = ?
  ORDER BY e.recorded_at ASC, e.event_id ASC`);

function trailSources(events) {
  const out = new Set();
  for (const e of events) {
    if (!e.raw_event_id || e.kind === "snapshot_created") continue;
    const id = e.raw_source_id ?? e.event_source_id;
    if (id) out.add(id);
  }
  return [...out].sort();
}

const rows = [];
for (const id of IDS) {
  const s = situationQ.get(id);
  if (!s) { rows.push({ situation_id: id, missing: true }); continue; }
  const events = eventsQ.all(id);
  const evidence = events.filter((e) => EVIDENCE.has(e.kind));
  const times = evidence.map(timeOf).filter((t) => t != null).sort((a, b) => a - b);
  let start = times.length ? times[times.length - 1] : null;
  for (let i = times.length - 2; i >= 0 && start != null; i--) {
    if (start - times[i] > GAP_MS) break;
    start = times[i];
  }
  const currentRaw = new Set(evidence.filter((e) => start == null || (timeOf(e) ?? -Infinity) >= start).map((e) => e.raw_event_id).filter(Boolean));
  const current = start == null ? events : events.filter((e) => (EVIDENCE.has(e.kind) ? (timeOf(e) ?? -Infinity) >= start : !e.raw_event_id || currentRaw.has(e.raw_event_id)));
  const before = trailSources(events);
  const after = trailSources(current);
  // Largest gap that ended an earlier episode, for context.
  let lastGapHours = null;
  const idx = times.indexOf(start);
  if (idx > 0) lastGapHours = Math.round((times[idx] - times[idx - 1]) / 3_600_000);
  rows.push({
    situation_id: id,
    league: s.league,
    type: s.situation_type,
    teams: JSON.parse(s.teams_json || "[]"),
    evidence_rows: evidence.length,
    current_evidence_rows: evidence.filter((e) => (timeOf(e) ?? -Infinity) >= (start ?? -Infinity)).length,
    episode_started_at: start == null ? null : new Date(start).toISOString(),
    gap_before_episode_hours: lastGapHours,
    sources_before: before.length,
    sources_after: after.length,
    changed: before.length !== after.length,
    sources_after_list: after,
    earlier_only: before.filter((x) => !after.includes(x)),
  });
}
console.log(JSON.stringify({ db: dbPath, as_of: new Date().toISOString(), gap_hours: GAP_MS / 3_600_000, rows }, null, 2));
