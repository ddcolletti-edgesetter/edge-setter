#!/usr/bin/env node
/**
 * READ-ONLY census: CFB situations still carrying a retired mascot-slice team code.
 *
 *   node script/cfb-retired-code-census.cjs <pipeline.db> [--now=ISO]
 *   node script/cfb-retired-code-census.cjs <pipeline.db> --upcoming-unreadable [--days=45] [--now=ISO]
 *
 * --upcoming-unreadable: CFB games kicking off in (now, now + --days] with a
 *   code a reader cannot read, the rule server/pipeline/cfb-unreadable-codes.ts
 *   withholds on (stopgap): a side's code must equal NAME_TO_CODE[name], else
 *   ESPN's abbreviation (letters and digits), computed from that side's stored
 *   NAME. No name, or only the mascot-slice fallback, is unreadable. A token is
 *   never mapped by itself. Lists each game with both sides.
 *
 * Run from anywhere; the code tables are read from this repo's source (see
 * below), so the script must sit in a checkout of the deployed commit (Render:
 * /opt/render/project/src). Prints one JSON document to stdout (progress lines
 * go to stderr). Opens the database with { readonly: true, fileMustExist: true }
 * and PRAGMA query_only, and imports no app module (importing store.ts opens
 * the DB read-write).
 *
 * THE RETIRED LIST (#152, server/pipeline/odds-team-codes.ts)
 *
 *   Before #152 the odds adapter stored NAME_TO_CODE[name], else the first three
 *   letters of the mascot word ("San Diego State Aztecs" -> AZT). That legacy
 *   token is the `stored` field of every team in
 *   server/pipeline/cfb-espn-teams.generated.ts, which
 *   scripts/generate-cfb-logo-map.mjs writes. Since #152 a CFB team's code is
 *   NAME_TO_CODE, else ESPN's abbreviation letters-and-digits only ("M-OH" ->
 *   MOH), else the legacy slice (teams outside ESPN's data, i.e. FCS).
 *
 *   A token is RETIRED when some team in the generated data used it as its
 *   legacy token and now gets a different code. The script derives the list
 *   by parsing, as text:
 *     - CFB_ESPN_TEAM_BY_ID and CFB_TEAM_KEY_TO_ESPN_ID (generated file)
 *     - the CFB block of NAME_TO_CODE (server/pipeline/adapters/the-odds-api.ts,
 *       the same block the generator parses)
 *     - ODDS_API_CFB_NAME_ALIASES (server/pipeline/odds-team-codes.ts)
 *   and prints it, with the teams behind each token.
 *
 *   A retired token can STILL BE ISSUED to another team:
 *     - FLA is the legacy token of Liberty and Kent State, and ESPN's (so the
 *       current) code for Florida. Listed under still_issued_to.
 *     - FCS schools keep their mascot slice, so HUS (Houston Christian) and RAI
 *       (Colgate) can appear on new rows. The generated data has no FCS schools,
 *       so this cannot be listed statically. For a situation whose game row has
 *       team names, the script re-runs the #152 rule on the stored name to say
 *       which case it is (name_check).
 *
 * BUCKETS (each CFB situation whose teams_json holds a retired token)
 *
 *   The game row is games.id = COALESCE(situations.game_id,
 *   situation_game_resolution.resolved_game_id), the join situation readers use.
 *   (a) the game row exists and has both home_team_name and away_team_name
 *   (b) the game row exists without both names
 *   (c) no game row: no game id at all, or a game id with no games row
 *
 * VISIBLE NOW (games behind buckets a and b, counted once per game)
 *   kickoff_within_48h  now <= games.game_time <= now + 48h
 *   kickoff_in_future   games.game_time > now
 */
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const HELP = `usage: node script/cfb-retired-code-census.cjs <pipeline.db> [--now=ISO]

Read-only. Counts CFB situations whose team token is a retired mascot-slice
code (#152), split by game-row state, and how many of their games are upcoming.
Prints JSON to stdout, including the retired list it derived.

  <pipeline.db>  path to the pipeline database (Render: /var/data/pipeline.db)
  --now=ISO      evaluate "upcoming" against this time instead of the clock
  --upcoming-unreadable  list upcoming CFB games with an unreadable code instead
  --days=N       window for --upcoming-unreadable (default 45)
  --help         show this help`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(HELP);
  process.exit(0);
}
const dbPath = args.find((a) => !a.startsWith("--"));
if (!dbPath) {
  console.error(HELP);
  process.exit(2);
}
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const NOW_ARG = flag("now");
const NOW = NOW_ARG ? Date.parse(NOW_ARG) : Date.now();
if (!Number.isFinite(NOW)) {
  console.error(`--now is not a date: ${NOW_ARG}`);
  process.exit(2);
}
const H48 = 48 * 60 * 60 * 1000;
const log = (msg) => console.error(`[cfb-retired-codes] ${msg}`);

/* ── the code tables, parsed from source (no app import) ─────────────────── */

const ROOT = path.resolve(__dirname, "..");
const SOURCES = {
  generated: "server/pipeline/cfb-espn-teams.generated.ts",
  odds: "server/pipeline/adapters/the-odds-api.ts",
  codes: "server/pipeline/odds-team-codes.ts",
};
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

/** Balanced-brace slice of `const <name> ... = { ... }` (as the generator does). */
function objectLiteral(source, name) {
  const start = source.search(new RegExp(`const ${name}\\b`));
  if (start === -1) throw new Error(`could not find ${name}`);
  const open = source.indexOf("{", source.indexOf("=", start));
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

function loadTables() {
  const gen = read(SOURCES.generated);
  const teamById = new Map();
  const teamRe = /"(\d+)":\s*\{\s*name:\s*"((?:[^"\\]|\\.)*)",\s*abbr:\s*"([^"]*)",\s*stored:\s*"([^"]*)",\s*fbs:\s*(true|false)\s*\}/g;
  for (const m of objectLiteral(gen, "CFB_ESPN_TEAM_BY_ID").matchAll(teamRe)) {
    teamById.set(m[1], { id: m[1], name: JSON.parse(`"${m[2]}"`), abbr: m[3], stored: m[4], fbs: m[5] === "true" });
  }
  const declaredTeams = Number(gen.match(/^\s\*\s+teams\s+(\d+)/m)?.[1]);
  if (!teamById.size || (Number.isFinite(declaredTeams) && declaredTeams !== teamById.size)) {
    throw new Error(`parsed ${teamById.size} teams, header says ${declaredTeams}`);
  }

  const keyToId = new Map();
  const keyRe = /^\s*(?:"((?:[^"\\]|\\.)*)"|([A-Za-z0-9_$]+)):\s*"(\d+)",?\s*$/gm;
  for (const m of objectLiteral(gen, "CFB_TEAM_KEY_TO_ESPN_ID").matchAll(keyRe)) {
    keyToId.set(m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : m[2], m[3]);
  }
  const declaredKeys = Number(gen.match(/^\s\*\s+lookup keys\s+(\d+)/m)?.[1]);
  if (Number.isFinite(declaredKeys) && declaredKeys !== keyToId.size) {
    throw new Error(`parsed ${keyToId.size} lookup keys, header says ${declaredKeys}`);
  }

  const nameToCode = objectLiteral(read(SOURCES.odds), "NAME_TO_CODE");
  const marker = nameToCode.indexOf("CFB — mapped");
  if (marker === -1) throw new Error("could not find the CFB block in NAME_TO_CODE");
  const handMap = new Map([...nameToCode.slice(marker).matchAll(/"([^"]+)":\s*"([A-Z0-9]+)"/g)].map((m) => [m[1], m[2]]));

  const aliases = new Map(
    [...objectLiteral(read(SOURCES.codes), "ODDS_API_CFB_NAME_ALIASES").matchAll(/"([^"]+)":\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]),
  );
  return { teamById, keyToId, handMap, aliases };
}

const T = loadTables();
const normalizeName = (v) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
const mascotSlice = (name) => name.split(" ").pop()?.slice(0, 3).toUpperCase() ?? name.slice(0, 3).toUpperCase();
const cleanAbbr = (abbr) => abbr.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Mirror of cfb-game-tokens.ts cfbTeamFor. */
function cfbTeamFor(input) {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) return null;
  const id = T.keyToId.get(raw.toUpperCase()) ?? T.keyToId.get(normalizeName(raw));
  return id ? T.teamById.get(id) ?? null : null;
}
/** Mirror of odds-team-codes.ts teamCode for CFB. */
function currentCode(name) {
  const mapped = T.handMap.get(name);
  if (mapped) return mapped;
  const team = cfbTeamFor(T.aliases.get(name) ?? name);
  const code = team ? cleanAbbr(team.abbr) : "";
  return code || mascotSlice(name);
}
/** Mirror of cfb-unreadable-codes.ts readableCfbCode: the #152 code without the mascot-slice fallback. */
function readableCode(name) {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed) return null;
  const mapped = T.handMap.get(trimmed);
  if (mapped) return mapped;
  const team = cfbTeamFor(T.aliases.get(trimmed) ?? trimmed);
  const code = team ? cleanAbbr(team.abbr) : "";
  return code || null;
}
/** Mirror of odds-team-codes.ts legacyTeamCode. */
const legacyCode = (name) => T.handMap.get(name) ?? mascotSlice(name);

/* ── derive the retired list ─────────────────────────────────────────────── */

// The hand map is keyed by Odds API names; find the ESPN team each one is.
const handCodeById = new Map();
for (const [name, code] of T.handMap) {
  const team = cfbTeamFor(T.aliases.get(name) ?? name);
  if (team) handCodeById.set(team.id, code);
}
const currentById = (team) => handCodeById.get(team.id) ?? cleanAbbr(team.abbr) ?? team.stored;

const changedTeams = [...T.teamById.values()].filter((team) => team.stored !== currentById(team));
const retired = new Map(); // token -> { legacy_of: [], still_issued_to: [] }
for (const team of changedTeams) {
  if (!retired.has(team.stored)) retired.set(team.stored, { legacy_of: [], still_issued_to: [] });
  retired.get(team.stored).legacy_of.push(team.name);
}
for (const team of T.teamById.values()) {
  const entry = retired.get(currentById(team));
  if (entry) entry.still_issued_to.push(team.name);
}
const RETIRED = new Set(retired.keys());

/* ── database ────────────────────────────────────────────────────────────── */

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
db.pragma("query_only = ON");
const tableExists = (name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
const columns = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));

for (const t of ["situations", "games"]) {
  if (!tableExists(t)) {
    console.error(`[cfb-retired-codes] table ${t} is missing from ${dbPath}: is this pipeline.db?`);
    process.exit(1);
  }
}
const gameCols = columns("games");
const hasNames = gameCols.has("home_team_name") && gameCols.has("away_team_name");
const hasResolution = tableExists("situation_game_resolution");

log(`reading ${dbPath} (readonly, query_only); ${RETIRED.size} retired tokens`);

if (args.includes("--upcoming-unreadable")) {
  const days = Number(flag("days") ?? 45);
  if (!Number.isFinite(days) || days <= 0) {
    console.error(`--days must be a positive number: ${flag("days")}`);
    process.exit(2);
  }
  const until = NOW + days * 86_400_000;
  const rows = db
    .prepare(
      `SELECT id, home_team, away_team, game_time, ${hasNames ? "home_team_name, away_team_name" : "NULL AS home_team_name, NULL AS away_team_name"}
         FROM games WHERE league = 'CFB' ORDER BY game_time, id`,
    )
    .all();
  const side = (code, name) => {
    const token = String(code ?? "").trim().toUpperCase();
    const readable = readableCode(name);
    const reason = !token ? "no_code" : !name || !String(name).trim() ? "no_name" : readable == null ? "slice_only" : readable !== token ? "not_current_code" : null;
    return { code: token || null, name: name ?? null, readable_code: readable, unreadable: reason };
  };
  const games = [];
  let upcoming = 0;
  for (const g of rows) {
    const t = Date.parse(g.game_time ?? "");
    if (!Number.isFinite(t) || t <= NOW || t > until) continue;
    upcoming++;
    const away = side(g.away_team, g.away_team_name);
    const home = side(g.home_team, g.home_team_name);
    if (away.unreadable || home.unreadable) games.push({ id: g.id, game_time: g.game_time, away, home });
  }
  console.log(JSON.stringify({
    generated_at: new Date().toISOString(),
    now: new Date(NOW).toISOString(),
    database: { file: path.basename(dbPath), readonly: true, query_only: true, games_have_name_columns: hasNames },
    mode: "upcoming-unreadable",
    window_days: days,
    rule: "side readable iff code == NAME_TO_CODE[name] ?? ESPN abbr(name); no name or slice-only = unreadable; never by token alone",
    upcoming_cfb_games: upcoming,
    unreadable_games: games.length,
    games,
  }, null, 2));
  db.close();
  process.exit(0);
}

const situations = db
  .prepare(
    `SELECT s.situation_id, s.teams_json, s.game_id, ${hasResolution ? "r.resolved_game_id" : "NULL"} AS resolved_game_id
       FROM situations s
       ${hasResolution ? "LEFT JOIN situation_game_resolution r ON r.situation_id = s.situation_id" : ""}
      WHERE s.league = 'CFB'`,
  )
  .all();

const gameStmt = db.prepare(
  `SELECT id, home_team, away_team, game_time, ${hasNames ? "home_team_name, away_team_name" : "NULL AS home_team_name, NULL AS away_team_name"}
     FROM games WHERE id = ?`,
);

const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;
const tokensOf = (json) => {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((t) => typeof t === "string").map((t) => t.trim().toUpperCase()) : [];
  } catch {
    return null;
  }
};

const buckets = {
  a_game_row_with_names: 0,
  b_game_row_without_names: 0,
  b_detail: { one_name_only: 0, no_names: 0 },
  c_no_game_row: 0,
  c_detail: { no_game_id: 0, game_id_not_in_games: 0 },
};
const nameCheck = { retired_for_this_team: 0, current_code_for_this_team: 0, token_not_on_game_row: 0 };
const perToken = {};
const gamesSeen = new Map(); // game id -> game_time ms (or null)
let unparseableTeams = 0;
let gameIdOnly = 0;

for (const s of situations) {
  const tokens = tokensOf(s.teams_json);
  if (tokens === null) {
    unparseableTeams++;
    continue;
  }
  const hits = [...new Set(tokens.filter((t) => RETIRED.has(t)))];
  const gid = s.game_id ?? s.resolved_game_id ?? null;
  if (!hits.length) {
    if (gid && gid.startsWith("CFB_") && gid.split("_").slice(-2).some((t) => RETIRED.has(t))) gameIdOnly++;
    continue;
  }
  for (const t of hits) perToken[t] = (perToken[t] ?? 0) + 1;

  const game = gid ? gameStmt.get(gid) : null;
  if (!game) {
    buckets.c_no_game_row++;
    buckets.c_detail[gid ? "game_id_not_in_games" : "no_game_id"]++;
    continue;
  }
  const t = Date.parse(game.game_time ?? "");
  gamesSeen.set(game.id, Number.isFinite(t) ? t : null);

  const names = [game.home_team_name, game.away_team_name].filter(nonEmpty).length;
  if (names === 2) {
    buckets.a_game_row_with_names++;
    // Re-run the #152 rule on the stored name of the side carrying the token.
    for (const token of hits) {
      const side =
        game.home_team?.toUpperCase() === token ? game.home_team_name : game.away_team?.toUpperCase() === token ? game.away_team_name : null;
      if (side == null) nameCheck.token_not_on_game_row++;
      else if (currentCode(side) === token) nameCheck.current_code_for_this_team++;
      else if (legacyCode(side) === token) nameCheck.retired_for_this_team++;
      else nameCheck.token_not_on_game_row++;
    }
  } else {
    buckets.b_game_row_without_names++;
    buckets.b_detail[names === 1 ? "one_name_only" : "no_names"]++;
  }
}

let within48h = 0;
let future = 0;
let noTime = 0;
for (const t of gamesSeen.values()) {
  if (t == null) {
    noTime++;
    continue;
  }
  if (t > NOW) future++;
  if (t >= NOW && t <= NOW + H48) within48h++;
}

// Context for the #152 numbers (744 of 965 games): games rows carrying a retired token.
const tokenList = [...RETIRED];
const ph = tokenList.map(() => "?").join(",");
const gamesContext = db
  .prepare(
    `SELECT COUNT(*) AS cfb_games,
            SUM(CASE WHEN home_team IN (${ph}) OR away_team IN (${ph}) OR spread_team IN (${ph}) THEN 1 ELSE 0 END) AS with_retired_token
       FROM games WHERE league = 'CFB'`,
  )
  .get(...tokenList, ...tokenList, ...tokenList);
// #152's own definition ("code would differ under the new rule"): re-run the
// rule on each side's stored name. FCS schools that keep a listed slice and
// Florida's FLA count here only if their code really changed.
const nameDiffer = { rows_with_both_names: 0, code_would_differ: 0, upcoming_code_would_differ: 0 };
if (hasNames) {
  for (const g of db
    .prepare("SELECT home_team, away_team, home_team_name, away_team_name, game_time FROM games WHERE league = 'CFB'")
    .iterate()) {
    if (!nonEmpty(g.home_team_name) || !nonEmpty(g.away_team_name)) continue;
    nameDiffer.rows_with_both_names++;
    const differs =
      currentCode(g.home_team_name) !== String(g.home_team ?? "").toUpperCase() ||
      currentCode(g.away_team_name) !== String(g.away_team ?? "").toUpperCase();
    if (!differs) continue;
    nameDiffer.code_would_differ++;
    const t = Date.parse(g.game_time ?? "");
    if (Number.isFinite(t) && t > NOW) nameDiffer.upcoming_code_would_differ++;
  }
}
db.close();

const withRetired = buckets.a_game_row_with_names + buckets.b_game_row_without_names + buckets.c_no_game_row;
console.log(
  JSON.stringify(
    {
      generated_at: new Date().toISOString(),
      now: new Date(NOW).toISOString(),
      database: { file: path.basename(dbPath), readonly: true, query_only: true, games_have_name_columns: hasNames, situation_game_resolution: hasResolution },
      retired_list: {
        derived_from: SOURCES,
        rule: "generated `stored` token of a team whose #152 code (NAME_TO_CODE, else ESPN abbr letters+digits) differs from it",
        teams_in_generated_data: T.teamById.size,
        teams_whose_code_changed: changedTeams.length,
        fbs_teams_whose_code_changed: changedTeams.filter((t) => t.fbs).length,
        token_count: RETIRED.size,
        tokens: tokenList.sort(),
        detail: Object.fromEntries(
          [...retired.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([token, e]) => [
            token,
            e.still_issued_to.length ? { legacy_of: e.legacy_of, still_issued_to: e.still_issued_to } : { legacy_of: e.legacy_of },
          ]),
        ),
        caveat: "FCS schools (absent from the generated data) keep their mascot slice and can still be issued a token on this list, e.g. HUS for Houston Christian. name_check below separates that case where the game row has names.",
      },
      situations: {
        cfb_total: situations.length,
        with_retired_token: withRetired,
        buckets,
        name_check_bucket_a: { ...nameCheck, counted: "per (situation, retired token)" },
        by_token: Object.fromEntries(Object.entries(perToken).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))),
        unparseable_teams_json: unparseableTeams,
        retired_token_in_game_id_only: gameIdOnly,
      },
      games_behind_buckets_a_b: {
        distinct_games: gamesSeen.size,
        kickoff_within_48h: within48h,
        kickoff_in_future: future,
        no_parseable_game_time: noTime,
      },
      games_table_context: {
        cfb_games: gamesContext.cfb_games,
        with_retired_token: gamesContext.with_retired_token ?? 0,
        by_stored_name_152_rule: hasNames ? nameDiffer : "games has no team-name columns",
      },
    },
    null,
    2,
  ),
);
