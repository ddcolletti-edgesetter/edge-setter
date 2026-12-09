#!/usr/bin/env node
/**
 * READ-ONLY census: how many existing situations carry official_confirmation
 * without any official source in their evidence?
 *
 *   node script/official-confirmation-census.cjs <pipeline.db> [--days=7] [--examples=15]
 *        (Render: /var/data/pipeline.db)
 *
 * Opens the database { readonly: true, fileMustExist: true } with PRAGMA
 * query_only and imports no app module (importing store.ts opens the DB
 * read-write). Rewrites nothing.
 *
 * For every situation: the latest snapshot (created_at DESC, snapshot_id ASC,
 * the store's order) → confidence_json.factors.official_confirmation. Its
 * evidence = situation_events rows with a raw_event_id. An evidence row is
 * official by the rule in situations-adapter.ts isOfficialSourceEntry: raw
 * source_id "mlb_statsapi"; or a source entry (payload.sources name/type,
 * source_labels[i]/source_types[i], author) whose type is
 * official|official_source|team_official|league_official or whose name has
 * the word "official" or "stats api"; ESPN by name never. When the raw row is
 * gone, situation_events.source_id alone is tested (mlb_statsapi, or "official"
 * as a token in the id, e.g. rss_chiefs_official, and no "espn").
 *
 * "affected" = factor > 0 and no official evidence row. These are the stories
 * whose API answer printed "Official confirmation is now part of the evidence
 * set" (the PR now drops it at read time) and whose stored confidence still
 * includes the factor (not rewritten). "would_drop" = the confidence with the
 * factor removed (raw score; the API may cap it further).
 */
const Database = require("better-sqlite3");

const args = process.argv.slice(2);
const dbPath = args.find((a) => !a.startsWith("--"));
if (!dbPath) {
  console.error("usage: node script/official-confirmation-census.cjs <pipeline.db> [--days=7] [--examples=15]");
  process.exit(2);
}
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const DAYS = Number(flag("days") ?? 7);
const EXAMPLES = Number(flag("examples") ?? 15);

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
db.pragma("query_only = ON");
for (const t of ["situations", "situation_snapshots", "situation_events", "raw_events"]) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)) {
    console.error(`missing table ${t}: is this pipeline.db?`);
    process.exit(2);
  }
}

const OFFICIAL_TYPES = /^(official|official_source|team_official|league_official)$/i;
const OFFICIAL_NAME = /\bofficial\b|\bstats ?api\b/i;
const NEVER = /\bespn\b/i;
const entryOfficial = (name, type) => {
  const n = typeof name === "string" ? name : "";
  const t = typeof type === "string" ? type : "";
  if (NEVER.test(n)) return false;
  return OFFICIAL_TYPES.test(t) || OFFICIAL_NAME.test(n);
};
function rawOfficial(row) {
  if (row.source_id === "mlb_statsapi") return true;
  let p = {};
  try { p = JSON.parse(row.payload || "{}") || {}; } catch { p = {}; }
  for (const s of Array.isArray(p.sources) ? p.sources : []) if (entryOfficial(s && s.name, s && s.type)) return true;
  const labels = Array.isArray(p.source_labels) ? p.source_labels : [];
  const types = Array.isArray(p.source_types) ? p.source_types : [];
  for (let i = 0; i < Math.max(labels.length, types.length); i++) if (entryOfficial(labels[i], types[i])) return true;
  return entryOfficial(p.author, "");
}
const sourceIdOfficial = (id) =>
  id === "mlb_statsapi" || (/(^|_)official(_|$)/i.test(id || "") && !/espn/i.test(id || ""));

const latestSnap = db.prepare(`
  SELECT s.situation_id, s.league, s.situation_type, s.created_at AS situation_created_at,
         (SELECT confidence_json FROM situation_snapshots ss WHERE ss.situation_id = s.situation_id
            ORDER BY ss.created_at DESC, ss.snapshot_id ASC LIMIT 1) AS confidence_json,
         (SELECT created_at FROM situation_snapshots ss WHERE ss.situation_id = s.situation_id
            ORDER BY ss.created_at DESC, ss.snapshot_id ASC LIMIT 1) AS updated_at
  FROM situations s`);
const evidence = db.prepare(`
  SELECT e.raw_event_id, e.source_id AS event_source_id, r.source_id, r.payload
  FROM situation_events e LEFT JOIN raw_events r ON r.id = e.raw_event_id
  WHERE e.situation_id = ? AND e.raw_event_id IS NOT NULL`);

const cutoff = Date.now() - DAYS * 86400000;
const out = {
  db: dbPath, as_of: new Date().toISOString(), recent_days: DAYS,
  situations: 0, with_snapshot: 0, factor_positive: 0,
  factor_positive_with_official_source: 0,
  affected: 0, affected_updated_recently: 0, affected_raw_rows_missing: 0,
  affected_by_league_type: {}, affected_factor_values: {},
  examples: [],
};
for (const row of latestSnap.iterate()) {
  out.situations++;
  if (!row.confidence_json) continue;
  out.with_snapshot++;
  let conf = {};
  try { conf = JSON.parse(row.confidence_json) || {}; } catch { conf = {}; }
  const factor = Number(conf.factors && conf.factors.official_confirmation) || 0;
  if (factor <= 0) continue;
  out.factor_positive++;
  const ev = evidence.all(row.situation_id);
  let official = false;
  let missing = 0;
  const sources = new Set();
  for (const e of ev) {
    sources.add(e.source_id || e.event_source_id);
    if (e.source_id == null) { missing++; if (sourceIdOfficial(e.event_source_id)) official = true; continue; }
    if (rawOfficial(e)) official = true;
  }
  if (official) { out.factor_positive_with_official_source++; continue; }
  out.affected++;
  if (missing > 0) out.affected_raw_rows_missing++;
  const recent = Date.parse(row.updated_at || row.situation_created_at) >= cutoff;
  if (recent) out.affected_updated_recently++;
  const key = `${row.league}/${row.situation_type}`;
  out.affected_by_league_type[key] = (out.affected_by_league_type[key] || 0) + 1;
  out.affected_factor_values[factor] = (out.affected_factor_values[factor] || 0) + 1;
  if (recent && out.examples.length < EXAMPLES) {
    const score = Number(conf.score) || 0;
    out.examples.push({
      situation_id: row.situation_id, league: row.league, type: row.situation_type, updated_at: row.updated_at,
      official_confirmation: factor, confidence: score, would_drop_to: Math.max(0, Math.round(score - factor)),
      sources: [...sources].filter(Boolean).slice(0, 6),
    });
  }
}
console.log(JSON.stringify(out, null, 2));
