#!/usr/bin/env node
/**
 * READ-ONLY census: a situation's report count over its whole span vs over its
 * current episode (server/pipeline/situation-episode.ts).
 *
 *   node script/situation-episode-census.cjs <pipeline.db> [--ids=sit_a,sit_b] [--gap-hours=72]
 *        (Render: /var/data/pipeline.db)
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
