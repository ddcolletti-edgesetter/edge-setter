#!/usr/bin/env node
/**
 * READ-ONLY pass test for P0-1 part B (source_published_at / spotted_at).
 *
 *   node script/source-timing-pass-test.cjs <pipeline.db> [--days=7] [--league=NFL]
 *        [--api=http://127.0.0.1:$PORT | --api=none] [--examples=10] [--as-of=ISO]
 *
 * One JSON document on stdout, progress on stderr. Opens the database with
 * { readonly: true, fileMustExist: true } and PRAGMA query_only, and imports no
 * app module (importing store.ts opens the DB read-write). The API is read with
 * plain GETs against the running service (localhost inside the Render Shell).
 *
 * For every <league> situation created in the last <days>, the DB gives the
 * expected values (rules re-implemented here, same as source-timing.ts):
 *   reporter row  source_id x_ / rss_ / sid_ / on3_ / 247sports_
 *   backdated     processed_at > 2h after received_at: published_at ignored
 *   valid pub     payload.published_at parses, has a clock time, and is not
 *                 > 5 min after received_at
 *   older post    received_at - published_at > 48h
 *   non-odds      any linked raw row whose source_id is not the_odds_api
 * and the API's answer for that situation is checked against them.
 *
 * A situation FAILS when:
 *   missing_source_published_at       it has a valid reporter publish time, API has none
 *   missing_spotted_at                it has non-odds evidence, API spotted_at is null
 *   posted_without_real_publish_time  API source_published_at does not match a real
 *                                     valid published_at on a linked reporter row
 *   source_published_at_not_earliest  API time is real but not the earliest valid one
 *   espn_only_has_posted              no reporter rows at all, API has a publish time
 *   older_post_mismatch               API older_post differs from the 48h rule
 *   lead_field_served                 API still serves detectionLeadMinutes
 *   banned_wording_in_api             a served string matches the wording ban
 * Situations the API does not serve (it builds at most the 500 most recently
 * updated) are counted as not_served and are neither passing nor failing.
 *
 * pass = api_checked && situations_failing == 0 && banned wording hits == 0.
 */
const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");

const args = process.argv.slice(2);
const dbPath = args.find((a) => !a.startsWith("--"));
if (!dbPath) {
  console.error("usage: node script/source-timing-pass-test.cjs <pipeline.db> [--days=7] [--league=NFL] [--api=URL|none] [--examples=10] [--as-of=ISO]");
  process.exit(2);
}
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const DAYS = Number(flag("days") ?? 7);
const LEAGUE = (flag("league") ?? "NFL").toUpperCase();
const EXAMPLES = Number(flag("examples") ?? 10);
const AS_OF_MS = flag("as-of") ? Date.parse(flag("as-of")) : Date.now();
const API = flag("api") ?? `http://127.0.0.1:${process.env.PORT || 10000}`;
for (const [k, v] of Object.entries({ DAYS, EXAMPLES, AS_OF_MS })) {
  if (!Number.isFinite(v)) {
    console.error(`bad option: ${k}`);
    process.exit(2);
  }
}

const MIN = 60_000;
const BACKDATE_MS = 120 * MIN;
const FUTURE_TOLERANCE_MS = 5 * MIN;
const OLDER_POST_MS = 48 * 60 * MIN;
const SINCE = new Date(AS_OF_MS - DAYS * 24 * 60 * MIN).toISOString();
const UNTIL = new Date(AS_OF_MS).toISOString();
const log = (msg) => console.error(`[source-timing-pass] ${msg}`);

const BANNED = [
  /first[ -]reported/i,
  /reported (it )?first/i,
  /before the (public )?wire/i,
  /\bscoops?\b/i,
  /\bbeat (the wire|everyone|other outlets|the competition)/i,
  /(detected|flagged)[^"'`\n]*\bbefore\b/i,
  /\b\d+\s*(m|min|mins|minutes?|h|hrs?|hours?)\s+(before|ahead)\b/i,
  /minutes?\s*\}?\s*(before|ahead of)\b/i,
  /\bhere first\b/i,
  /\bfirst (seen|detected|detection|to report|signal)\b/i,
  /ahead of (broad|public|national|all others|the wire)/i,
  /\bearly (signal|read|detection|development|timing|evidence|window|watch|market)/i,
];

/* ── DB: expected values ─────────────────────────────────────────────────── */

const ms = (v) => {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const iso = (t) => (t == null ? null : new Date(t).toISOString());
const isReporter = (id) => /^(x_|rss_|sid_|on3_|247sports_)/.test(String(id ?? ""));

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
db.pragma("query_only = ON");
for (const t of ["raw_events", "situations", "situation_events"]) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)) {
    console.error(`missing table ${t}: is this pipeline.db?`);
    process.exit(2);
  }
}

log(`DB: ${LEAGUE} situations created in [${SINCE}, ${UNTIL})`);
const sits = new Map();
for (const row of db.prepare(`
  SELECT s.situation_id, se.raw_event_id, r.id AS rid, r.source_id, r.received_at, r.processed_at,
         CASE WHEN json_valid(r.payload) THEN json_extract(r.payload, '$.published_at') END AS pub
  FROM situations s
  LEFT JOIN situation_events se ON se.situation_id = s.situation_id AND se.raw_event_id IS NOT NULL
  LEFT JOIN raw_events r ON r.id = se.raw_event_id
  WHERE s.league = ? AND s.created_at >= ? AND s.created_at < ?
`).iterate(LEAGUE, SINCE, UNTIL)) {
  let s = sits.get(row.situation_id);
  if (!s) {
    s = { id: row.situation_id, seen: new Set(), nonOdds: false, anyReporter: false, validPubs: [], earliest: null };
    sits.set(row.situation_id, s);
  }
  if (!row.raw_event_id || s.seen.has(row.raw_event_id)) continue;
  s.seen.add(row.raw_event_id);
  if (!row.rid) {
    s.nonOdds = true; // raw row pruned; the link still counts as evidence we saw
    continue;
  }
  if (row.source_id === "the_odds_api") continue;
  s.nonOdds = true;
  if (!isReporter(row.source_id)) continue;
  s.anyReporter = true;
  const rec = ms(row.received_at);
  const proc = ms(row.processed_at);
  if (rec != null && proc != null && proc - rec > BACKDATE_MS) continue;
  if (typeof row.pub !== "string" || !/\d{1,2}:\d{2}/.test(row.pub)) continue;
  const pub = ms(row.pub);
  if (pub == null || (rec != null && pub - rec > FUTURE_TOLERANCE_MS)) continue;
  const entry = { pub, rec, source_id: row.source_id };
  s.validPubs.push(entry);
  if (!s.earliest || pub < s.earliest.pub || (pub === s.earliest.pub && (rec ?? Infinity) < (s.earliest.rec ?? Infinity))) s.earliest = entry;
}
db.close();
const list = [...sits.values()];
log(`DB: ${list.length} situations`);

const expected = {
  situations: list.length,
  with_valid_reporter_published_at: list.filter((s) => s.earliest).length,
  with_reporter_rows_but_no_valid_published_at: list.filter((s) => s.anyReporter && !s.earliest).length,
  espn_or_other_only: list.filter((s) => s.nonOdds && !s.anyReporter).length,
  with_non_odds_evidence: list.filter((s) => s.nonOdds).length,
  with_no_non_odds_evidence: list.filter((s) => !s.nonOdds).length,
  older_post: list.filter((s) => s.earliest && s.earliest.rec != null && s.earliest.rec - s.earliest.pub > OLDER_POST_MS).length,
};

/* ── API ─────────────────────────────────────────────────────────────────── */

async function getJson(url) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const res = await fetch(url);
    if (res.status === 503) {
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    if (res.status === 404) return { status: 404 };
    if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
    return { status: 200, body: await res.json() };
  }
  throw new Error(`${url} -> still 503 after 60s`);
}

function check(s, api) {
  const reasons = [];
  if ("detectionLeadMinutes" in api) reasons.push("lead_field_served");
  const apiPub = ms(api.source_published_at);
  if (s.earliest && apiPub == null) reasons.push("missing_source_published_at");
  if (s.nonOdds && !api.spotted_at) reasons.push("missing_spotted_at");
  if (apiPub != null) {
    const real = s.validPubs.some((p) => p.pub === apiPub && p.source_id === api.source_published_by);
    if (!real) reasons.push("posted_without_real_publish_time");
    else if (s.earliest && apiPub !== s.earliest.pub) reasons.push("source_published_at_not_earliest");
    if (!s.anyReporter) reasons.push("espn_only_has_posted");
  }
  const olderExpected = !!(s.earliest && s.earliest.rec != null && s.earliest.rec - s.earliest.pub > OLDER_POST_MS);
  if (s.earliest && apiPub === s.earliest.pub && (api.older_post === true) !== olderExpected) reasons.push("older_post_mismatch");
  const text = JSON.stringify(api);
  if (BANNED.some((re) => re.test(text))) reasons.push("banned_wording_in_api");
  return reasons;
}

async function main() {
  const result = { checked: 0, passing: 0, failing: 0, not_served: 0, failure_reasons: {}, failing_examples: [], posted_lines_without_real_publish_time: 0 };
  let apiChecked = false;
  let apiError = null;
  if (API !== "none") {
    try {
      const served = new Map();
      const listRes = await getJson(`${API}/api/v2/situations?league=${encodeURIComponent(LEAGUE)}&limit=250`);
      for (const sit of listRes.body?.situations ?? []) served.set(sit.id, sit);
      log(`API: list served ${served.size}; fetching the rest by id`);
      const rest = list.filter((s) => !served.has(s.id));
      for (let i = 0; i < rest.length; i += 4) {
        await Promise.all(rest.slice(i, i + 4).map(async (s) => {
          const r = await getJson(`${API}/api/v2/situations/${encodeURIComponent(s.id)}`);
          if (r.status === 200) served.set(s.id, r.body);
        }));
      }
      for (const s of list) {
        const api = served.get(s.id);
        if (!api) {
          result.not_served++;
          continue;
        }
        result.checked++;
        const reasons = check(s, api);
        if (reasons.includes("posted_without_real_publish_time") || reasons.includes("espn_only_has_posted")) result.posted_lines_without_real_publish_time++;
        if (!reasons.length) {
          result.passing++;
          continue;
        }
        result.failing++;
        for (const r of reasons) result.failure_reasons[r] = (result.failure_reasons[r] ?? 0) + 1;
        if (result.failing_examples.length < EXAMPLES) {
          result.failing_examples.push({
            situation_id: s.id, reasons,
            api: { source_published_at: api.source_published_at ?? null, source_published_by: api.source_published_by ?? null, spotted_at: api.spotted_at ?? null, older_post: api.older_post ?? null },
            db_expected_source_published_at: iso(s.earliest?.pub ?? null), db_expected_source_published_by: s.earliest?.source_id ?? null,
          });
        }
      }
      apiChecked = true;
    } catch (err) {
      apiError = String(err?.message ?? err);
    }
  }

  // Wording ban over the deployed source tree (client/src and server, tests excluded).
  const wording = { files_scanned: 0, hits: [] };
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!/^(__tests__|node_modules|fixtures)$/.test(e.name)) walk(p);
      } else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && e.name !== "x-source-manifest.ts") {
        wording.files_scanned++;
        const code = fs.readFileSync(p, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, " ")
          .replace(/^[^\n"'`]*\/\/.*$/gm, " ")
          .replace(/^\s*--.*$/gm, " ")
          .replace(/^\s*\/[^\n]*\/[gimsuy]*,?\s*$/gm, " ");
        code.split("\n").forEach((line, i) => {
          if (BANNED.some((re) => re.test(line)) && wording.hits.length < 50) wording.hits.push(`${path.relative(process.cwd(), p)}:${i + 1}: ${line.trim().slice(0, 140)}`);
        });
      }
    }
  };
  walk(path.join(process.cwd(), "client", "src"));
  walk(path.join(process.cwd(), "server"));

  const pass = apiChecked && result.checked > 0 && result.failing === 0 && wording.hits.length === 0 && wording.files_scanned > 0;
  process.stdout.write(JSON.stringify({
    generated_at: new Date().toISOString(),
    db: dbPath,
    read_only: true,
    league: LEAGUE,
    window: { since: SINCE, until: UNTIL, days: DAYS },
    api: API,
    api_checked: apiChecked,
    api_error: apiError,
    pass,
    situations_checked: result.checked,
    situations_passing: result.passing,
    situations_failing: result.failing,
    situations_not_served_by_api: result.not_served,
    posted_lines_without_real_publish_time: result.posted_lines_without_real_publish_time,
    failure_reasons: result.failure_reasons,
    failing_examples: result.failing_examples,
    db_expected: expected,
    wording_ban: { files_scanned: wording.files_scanned, hits: wording.hits.length, examples: wording.hits },
  }, null, 2) + "\n");
  log(`done in ${Math.round(process.uptime())}s`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
