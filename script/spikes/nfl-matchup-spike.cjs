#!/usr/bin/env node
/*
 * SPIKE - do not merge. Read-only research script.
 *
 * Downloads free nflverse data at runtime (GitHub releases of nflverse/nflverse-data)
 * and prints, for each game on the current NFL week, team unit-vs-unit rows and
 * per-player threshold hit rates. Informational only: no projections, no picks.
 *
 * Touches nothing in this repo's DB, server, client or env. Writes nothing to disk
 * unless --cache DIR is given (then downloaded files are cached there; do not commit them).
 *
 * Usage:
 *   node script/spikes/nfl-matchup-spike.cjs [--season 2026] [--week 14] [--game 2026_14_MIN_NE]
 *                                            [--cache DIR] [--meta-only]
 * Output: JSON on stdout { meta, games: [...] }. Progress lines on stderr.
 */
"use strict";

const zlib = require("zlib");
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { Readable } = require("stream");

const BASE = "https://github.com/nflverse/nflverse-data/releases/download";
const args = process.argv.slice(2);
const arg = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : d;
};
const CACHE = arg("--cache", null);
const ONLY_GAME = arg("--game", null);
const META_ONLY = args.includes("--meta-only");
const LAST_N_TEAM = 5; // last-5-games team window
const KEY_WINDOW = 3; // "1" = most volume over the team's last 3 games played
const MIN_N = 8; // flag threshold for small samples

const THRESHOLDS = {
  QB: { stat: "passing_yards", label: "pass_yds", cuts: [200, 250, 300] },
  RB: { stat: "rushing_yards", label: "rush_yds", cuts: [50, 75, 100] },
  WR: { stat: "receiving_yards", label: "rec_yds", cuts: [50, 75, 100] },
  TE: { stat: "receiving_yards", label: "rec_yds", cuts: [30, 50, 75] },
};
const VOLUME = { QB: "attempts", RB: "carries", WR: "targets", TE: "targets" };

const log = (...a) => process.stderr.write(a.join(" ") + "\n");

// ---------- download + CSV ----------
const fileMeta = [];
async function fetchGz(tag, name) {
  const t0 = Date.now();
  let buf;
  const cached = CACHE ? path.join(CACHE, name) : null;
  if (cached && fs.existsSync(cached)) {
    buf = fs.readFileSync(cached);
  } else {
    const res = await fetch(`${BASE}/${tag}/${name}`, { redirect: "follow" });
    if (!res.ok) throw new Error(`${tag}/${name}: HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
    if (cached) {
      fs.mkdirSync(CACHE, { recursive: true });
      fs.writeFileSync(cached, buf);
    }
  }
  const m = { file: `${tag}/${name}`, gz_bytes: buf.length, download_ms: Date.now() - t0, from_cache: !!(cached && fs.existsSync(cached)) };
  fileMeta.push(m);
  return { buf, m };
}

function splitCsvLine(line) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return { cells: out, open: q };
}

/** Streams a gz CSV; keeps only `cols` (null = all); `filter(row)` drops rows early. */
async function loadCsv(tag, name, cols, filter) {
  const { buf, m } = await fetchGz(tag, name);
  const t0 = Date.now();
  const rl = readline.createInterface({ input: Readable.from(buf).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  let header = null;
  let idx = null;
  const rows = [];
  let pending = "";
  let raw = 0;
  const nulls = {};
  for await (const lineIn of rl) {
    const line = pending ? pending + "\n" + lineIn : lineIn;
    const { cells, open } = splitCsvLine(line);
    if (open) { pending = line; continue; }
    pending = "";
    if (!header) {
      header = cells;
      const want = cols || header;
      idx = want.map((c) => [c, header.indexOf(c)]);
      for (const [c, i] of idx) if (i < 0) log(`WARN ${name}: column ${c} missing`);
      for (const [c] of idx) nulls[c] = 0;
      continue;
    }
    raw++;
    const r = {};
    for (const [c, i] of idx) {
      const v = i < 0 ? "" : cells[i];
      r[c] = v === "" || v === "NA" ? null : v;
    }
    if (filter && !filter(r)) continue;
    for (const [c] of idx) if (r[c] === null) nulls[c]++;
    rows.push(r);
  }
  m.raw_rows = raw;
  m.kept_rows = rows.length;
  m.parse_ms = Date.now() - t0;
  m.null_rate = Object.fromEntries(Object.entries(nulls).filter(([, n]) => n > 0).map(([c, n]) => [c, +(n / Math.max(rows.length, 1)).toFixed(3)]));
  log(`loaded ${tag}/${name}: ${(buf.length / 1e6).toFixed(1)} MB gz, ${rows.length}/${raw} rows, ${m.download_ms}+${m.parse_ms} ms`);
  return rows;
}

async function timestamp(tag) {
  try {
    const r = await fetch(`${BASE}/${tag}/timestamp.txt`, { redirect: "follow" });
    return r.ok ? (await r.text()).trim() : null;
  } catch { return null; }
}

const num = (v) => (v === null || v === undefined ? null : Number(v));
const r3 = (x) => (x === null || Number.isNaN(x) ? null : Math.round(x * 1000) / 1000);
const r1 = (x) => (x === null || Number.isNaN(x) ? null : Math.round(x * 10) / 10);

/** rank of 32: 1 = best. higherIsBetter decides direction. Ties share the better rank. */
function rankMap(values, higherIsBetter) {
  const entries = Object.entries(values).filter(([, v]) => v !== null && !Number.isNaN(v));
  const out = {};
  for (const [t, v] of entries) {
    out[t] = 1 + entries.filter(([, w]) => (higherIsBetter ? w > v : w < v)).length;
  }
  return out;
}

// ---------- main ----------
(async () => {
  const tStart = Date.now();
  const games = await loadCsv("schedules", "games.csv.gz",
    ["game_id", "season", "game_type", "week", "gameday", "gametime", "away_team", "home_team", "away_score", "home_score"]);

  // current week = earliest week of the latest season with an unplayed REG/POST game
  const seasonArg = arg("--season", null);
  const season = seasonArg ? Number(seasonArg) : Math.max(...games.map((g) => Number(g.season)));
  const seasonGames = games.filter((g) => Number(g.season) === season);
  const unplayed = seasonGames.filter((g) => g.home_score === null).sort((a, b) => a.gameday.localeCompare(b.gameday));
  const week = Number(arg("--week", unplayed.length ? unplayed[0].week : Math.max(...seasonGames.map((g) => Number(g.week)))));
  const slate = seasonGames.filter((g) => Number(g.week) === week && (!ONLY_GAME || g.game_id === ONLY_GAME));
  log(`season ${season}, week ${week}, ${slate.length} games`);

  const [stamps, pbp, teamWeek, playerWeek, injuries, roster, depth, snaps] = await Promise.all([
    Promise.all(["pbp", "stats_team", "stats_player", "schedules", "injuries", "rosters", "depth_charts", "snap_counts"].map(async (t) => [t, await timestamp(t)])).then(Object.fromEntries),
    loadCsv("pbp", `play_by_play_${season}.csv.gz`,
      ["game_id", "season_type", "week", "posteam", "defteam", "down", "pass", "rush", "epa", "success", "third_down_converted", "third_down_failed", "fixed_drive", "fixed_drive_result", "drive_inside20", "two_point_attempt", "play_type", "yards_gained"],
      (r) => r.posteam !== null),
    loadCsv("stats_team", `stats_team_week_${season}.csv.gz`,
      ["season", "week", "team", "season_type", "game_id", "opponent_team", "attempts", "passing_yards", "sacks_suffered", "carries", "rushing_yards", "def_sacks"]),
    loadCsv("stats_player", `stats_player_week_${season}.csv.gz`,
      ["player_id", "player_display_name", "position", "week", "season_type", "game_id", "team", "opponent_team", "attempts", "completions", "passing_yards", "carries", "rushing_yards", "targets", "receptions", "receiving_yards"]),
    loadCsv("injuries", `injuries_${season}.csv.gz`,
      ["team", "week", "game_type", "gsis_id", "position", "full_name", "report_primary_injury", "report_status", "practice_primary_injury", "practice_status"]),
    loadCsv("rosters", `roster_${season}.csv.gz`,
      ["team", "position", "status", "full_name", "gsis_id", "espn_id", "pfr_id", "week"]),
    loadCsv("depth_charts", `depth_charts_${season}.csv.gz`,
      ["dt", "team", "player_name", "gsis_id", "pos_grp", "pos_abb", "pos_slot", "pos_rank"],
      (r) => ["QB", "RB", "WR", "TE"].includes(r.pos_abb)),
    loadCsv("snap_counts", `snap_counts_${season}.csv.gz`,
      ["game_id", "week", "player", "pfr_player_id", "position", "team", "offense_snaps", "offense_pct"]),
  ]);

  // ---------- team units from play-by-play ----------
  // plays: pass==1 (dropbacks incl. sacks & scrambles) or rush==1 (designed runs), epa not null, no 2pt
  const plays = pbp.filter((p) => p.epa !== null && p.two_point_attempt !== "1" && (p.pass === "1" || p.rush === "1"));
  const playedWeeks = [...new Set(teamWeek.map((r) => Number(r.week)))].sort((a, b) => a - b);
  // each team's games, chronological, from team weekly stats (one row per team-game)
  const teamGames = {};
  for (const r of teamWeek) (teamGames[r.team] ||= []).push(r);
  for (const t in teamGames) teamGames[t].sort((a, b) => Number(a.week) - Number(b.week));
  const teams = Object.keys(teamGames).sort();
  const lastNGameIds = (team, n) => new Set(teamGames[team].slice(-n).map((r) => r.game_id));

  function unitStats(team, side, gameIds) {
    // side 'off' => plays where posteam=team ; 'def' => defteam=team
    const key = side === "off" ? "posteam" : "defteam";
    const P = plays.filter((p) => p[key] === team && gameIds.has(p.game_id));
    const agg = (f) => {
      const s = P.filter(f);
      const e = s.reduce((a, p) => a + Number(p.epa), 0);
      const succ = s.reduce((a, p) => a + Number(p.success || 0), 0);
      return { plays: s.length, epa_per_play: s.length ? e / s.length : null, success_rate: s.length ? succ / s.length : null };
    };
    const pass = agg((p) => p.pass === "1");
    const rush = agg((p) => p.rush === "1" && p.pass !== "1");
    // 3rd down: rows carrying a third_down_converted/failed flag (includes penalties-free 3rd-down plays only)
    const all3 = pbp.filter((p) => p[key] === team && gameIds.has(p.game_id) && p.down === "3");
    const conv = all3.filter((p) => p.third_down_converted === "1").length;
    const fail = all3.filter((p) => p.third_down_failed === "1").length;
    // red zone: drives that had a play inside the 20 (drive_inside20==1), TD rate per drive
    const drives = new Map();
    for (const p of pbp) {
      if (p[key] !== team || !gameIds.has(p.game_id) || p.fixed_drive === null) continue;
      const k = p.game_id + "#" + p.fixed_drive;
      const d = drives.get(k) || { rz: false, result: p.fixed_drive_result };
      if (p.drive_inside20 === "1") d.rz = true;
      d.result = p.fixed_drive_result || d.result;
      drives.set(k, d);
    }
    const rz = [...drives.values()].filter((d) => d.rz);
    const rzTd = rz.filter((d) => d.result === "Touchdown").length;
    // sacks + yardage from team weekly stats
    const tw = teamGames[team].filter((r) => gameIds.has(r.game_id));
    const oppRows = teamWeek.filter((r) => gameIds.has(r.game_id) && r.team !== team);
    const sum = (rows, c) => rows.reduce((a, r) => a + (num(r[c]) || 0), 0);
    const passYds = side === "off" ? sum(tw, "passing_yards") : sum(oppRows, "passing_yards");
    const passAtt = side === "off" ? sum(tw, "attempts") : sum(oppRows, "attempts");
    const rushYds = side === "off" ? sum(tw, "rushing_yards") : sum(oppRows, "rushing_yards");
    const carries = side === "off" ? sum(tw, "carries") : sum(oppRows, "carries");
    return {
      n_games: gameIds.size,
      pass_epa_per_play: pass.epa_per_play, pass_success_rate: pass.success_rate, pass_plays: pass.plays,
      rush_epa_per_play: rush.epa_per_play, rush_success_rate: rush.success_rate, rush_plays: rush.plays,
      pass_yds_per_game: passYds / tw.length, pass_yds_per_att: passAtt ? passYds / passAtt : null,
      rush_yds_per_game: rushYds / tw.length, rush_yds_per_carry: carries ? rushYds / carries : null,
      // sacks made = opponents' sacks_suffered: def_sacks sums individual credits and misses
      // team/uncredited sacks (BUF wk13 2026: def_sacks 5 vs 6 suffered; ESPN shows 6)
      sacks: side === "off" ? sum(tw, "sacks_suffered") : sum(oppRows, "sacks_suffered"),
      third_down_rate: conv + fail ? conv / (conv + fail) : null, third_down_att: conv + fail,
      red_zone_td_rate: rz.length ? rzTd / rz.length : null, red_zone_drives: rz.length,
    };
  }

  const units = { season: {}, last5: {} };
  for (const t of teams) {
    const all = new Set(teamGames[t].map((r) => r.game_id));
    const l5 = lastNGameIds(t, LAST_N_TEAM);
    units.season[t] = { off: unitStats(t, "off", all), def: unitStats(t, "def", all) };
    units.last5[t] = { off: unitStats(t, "off", l5), def: unitStats(t, "def", l5) };
  }
  // ranks: offense higher better (except sacks taken); defense lower allowed better (except sacks made)
  const METRICS = ["pass_epa_per_play", "pass_success_rate", "rush_epa_per_play", "rush_success_rate", "pass_yds_per_game", "pass_yds_per_att", "rush_yds_per_game", "rush_yds_per_carry", "third_down_rate", "red_zone_td_rate", "sacks"];
  const ranks = {};
  for (const win of ["season", "last5"]) {
    ranks[win] = { off: {}, def: {} };
    for (const side of ["off", "def"]) for (const m of METRICS) {
      const vals = Object.fromEntries(teams.map((t) => [t, m === "sacks" ? units[win][t][side].sacks / units[win][t][side].n_games : units[win][t][side][m]]));
      const higherBetter = side === "off" ? m !== "sacks" : m === "sacks";
      ranks[win][side][m] = rankMap(vals, higherBetter);
    }
  }
  const unitRow = (t, side, m, label, basis) => ({
    unit: label, basis,
    season: { value: m === "sacks" ? units.season[t][side].sacks : r3(units.season[t][side][m]), rank: ranks.season[side][m][t], of: teams.length, n_games: units.season[t][side].n_games },
    last5: { value: m === "sacks" ? units.last5[t][side].sacks : r3(units.last5[t][side][m]), rank: ranks.last5[side][m][t], of: teams.length, n_games: units.last5[t][side].n_games },
  });
  function teamUnits(t) {
    const S = units.season[t];
    return {
      offense: [
        unitRow(t, "off", "pass_epa_per_play", "pass offense EPA/play", "pbp dropbacks incl. sacks+scrambles"),
        unitRow(t, "off", "pass_success_rate", "pass offense success rate", "pbp"),
        unitRow(t, "off", "pass_yds_per_att", "pass offense yds/att", "team weekly stats, sack yards excluded"),
        unitRow(t, "off", "rush_epa_per_play", "rush offense EPA/play", "pbp designed runs (no scrambles)"),
        unitRow(t, "off", "rush_success_rate", "rush offense success rate", "pbp"),
        unitRow(t, "off", "rush_yds_per_carry", "rush offense yds/carry", "team weekly stats (incl. QB scrambles)"),
        unitRow(t, "off", "sacks", "sacks taken (total; rank by per game, 1 = fewest)", "team weekly stats"),
        unitRow(t, "off", "third_down_rate", "3rd-down conversion rate", "pbp third_down_converted/(converted+failed)"),
        unitRow(t, "off", "red_zone_td_rate", "red-zone TD rate (per drive reaching the 20)", "pbp drive_inside20 + fixed_drive_result"),
      ],
      defense: [
        unitRow(t, "def", "pass_epa_per_play", "pass defense EPA/play allowed (1 = lowest)", "pbp"),
        unitRow(t, "def", "pass_success_rate", "pass defense success rate allowed", "pbp"),
        unitRow(t, "def", "pass_yds_per_game", "pass yds allowed/game", "opponent team weekly stats"),
        unitRow(t, "def", "rush_epa_per_play", "rush defense EPA/play allowed", "pbp"),
        unitRow(t, "def", "rush_success_rate", "rush defense success rate allowed", "pbp"),
        unitRow(t, "def", "rush_yds_per_game", "rush yds allowed/game", "opponent team weekly stats"),
        unitRow(t, "def", "sacks", "sacks made (total; rank by per game, 1 = most)", "opponent team weekly stats sacks_suffered"),
        unitRow(t, "def", "third_down_rate", "3rd-down rate allowed", "pbp"),
        unitRow(t, "def", "red_zone_td_rate", "red-zone TD rate allowed", "pbp"),
      ],
      games_played: S.off.n_games,
    };
  }

  // ---------- players ----------
  const regPost = playerWeek.filter((r) => r.season_type === "REG" || r.season_type === "POST");
  const byPlayer = {};
  for (const r of regPost) (byPlayer[r.player_id] ||= []).push(r);
  for (const p in byPlayer) byPlayer[p].sort((a, b) => Number(a.week) - Number(b.week));
  const rosterById = Object.fromEntries(roster.map((r) => [r.gsis_id, r]));
  // snaps by pfr id -> game_id -> offense_snaps
  const snapsByPfr = {};
  for (const s of snaps) (snapsByPfr[s.pfr_player_id] ||= {})[s.game_id] = num(s.offense_snaps);
  const snapWeeks = [...new Set(snaps.map((s) => Number(s.week)))];
  const maxSnapWeek = Math.max(...snapWeeks);

  function keyPlayer(team, pos) {
    const recent = lastNGameIds(team, KEY_WINDOW);
    const vol = VOLUME[pos];
    const tally = {};
    for (const r of regPost) {
      if (r.team !== team || !recent.has(r.game_id) || r.position !== pos) continue;
      tally[r.player_id] = (tally[r.player_id] || 0) + (num(r[vol]) || 0);
    }
    const ranked = Object.entries(tally).sort((a, b) => b[1] - a[1]);
    if (!ranked.length) return null;
    const [pid, v] = ranked[0];
    const runnerUp = ranked[1] ? { player_id: ranked[1][0], volume: ranked[1][1] } : null;
    return { pid, volume: v, runnerUp };
  }

  function playerBlock(team, opp, pos) {
    const k = keyPlayer(team, pos);
    if (!k) return { position: pos, player: null, note: "no player at this position recorded volume in the last 3 games" };
    const rows = byPlayer[k.pid];
    const name = rows[rows.length - 1].player_display_name;
    const ros = rosterById[k.pid] || null;
    const T = THRESHOLDS[pos];
    // games played: stat rows (nflfastR rows exist only when the player recorded a stat)
    // plus PFR snap-count games with offense_snaps>0 and no stat row (counted as 0 yds)
    const statGames = rows.map((r) => ({ week: Number(r.week), game_id: r.game_id, team: r.team, opp: r.opponent_team, val: num(r[T.stat]) || 0, vol: num(r[VOLUME[pos]]) || 0, snaps: null }));
    const pfr = ros && ros.pfr_id;
    let zeroStatGames = 0;
    if (pfr && snapsByPfr[pfr]) {
      for (const g of statGames) g.snaps = snapsByPfr[pfr][g.game_id] ?? null;
      for (const [gid, sn] of Object.entries(snapsByPfr[pfr])) {
        if (sn > 0 && !statGames.some((g) => g.game_id === gid)) {
          const parts = gid.split("_");
          statGames.push({ week: Number(parts[1]), game_id: gid, team: null, opp: null, val: 0, vol: 0, snaps: sn, zero_stat_row: true });
          zeroStatGames++;
        }
      }
      statGames.sort((a, b) => a.week - b.week);
    }
    const n = statGames.length;
    const hit = T.cuts.map((c) => ({ threshold: `${T.label} >= ${c}`, k: statGames.filter((g) => g.val >= c).length, n }));
    const last5 = statGames.slice(-5).map((g) => ({ week: g.week, opp: g.opp, [T.label]: g.val, [VOLUME[pos]]: g.vol, offense_snaps: g.snaps, ...(g.zero_stat_row ? { note: "snaps>0 but no nflfastR stat row" } : {}) }));
    const teamsPlayedFor = [...new Set(rows.map((r) => r.team))];

    // availability
    const inj = injuries.filter((i) => i.gsis_id === k.pid).sort((a, b) => Number(b.week) - Number(a.week))[0] || null;
    const depthTeam = depth.filter((d) => d.team === team);
    const latestDt = depthTeam.reduce((a, d) => (d.dt > a ? d.dt : a), "");
    const dRows = depthTeam.filter((d) => d.dt === latestDt && d.gsis_id === k.pid);
    const posDepth = depthTeam.filter((d) => d.dt === latestDt && d.pos_abb === pos).sort((a, b) => Number(a.pos_rank) - Number(b.pos_rank) || Number(a.pos_slot) - Number(b.pos_slot));

    return {
      position: pos,
      player: name, gsis_id: k.pid, espn_id: ros ? ros.espn_id : null, pfr_id: pfr || null,
      why_1: `most ${VOLUME[pos]} at ${pos} for ${team} over its last ${KEY_WINDOW} games (${k.volume})` + (k.runnerUp ? `; next: ${k.runnerUp.player_id} with ${k.runnerUp.volume}` : ""),
      teams_this_season: teamsPlayedFor,
      games_played: n,
      games_played_basis: zeroStatGames ? `${rows.length} stat rows + ${zeroStatGames} snap-only games (PFR snaps>0)` : `${rows.length} stat rows` + (pfr ? " (PFR snaps agree)" : " (no PFR id: snap cross-check impossible)"),
      small_sample: n < MIN_N,
      hit_rates: hit,
      last5,
      availability: {
        injury_report: inj ? { week: Number(inj.week), report_status: inj.report_status, injury: inj.report_primary_injury || inj.practice_primary_injury, practice_status: inj.practice_status, current_week: Number(inj.week) === week } : { listed: false, note: `not on any ${season} nflverse injury report row` },
        depth_chart: { as_of: latestDt || null, rows: dRows.map((d) => ({ pos_abb: d.pos_abb, pos_rank: Number(d.pos_rank), pos_grp: d.pos_grp })), listed: dRows.length > 0, position_order: posDepth.slice(0, 4).map((d) => `${d.pos_rank}:${d.player_name}`) },
        roster_status: ros ? ros.status : null,
      },
      opponent_allowed: oppAllowed(opp, pos),
    };
  }

  // what a defense allowed to a position group: per-game sum of that stat by players at that position
  function oppAllowed(def, pos) {
    const T = THRESHOLDS[pos];
    const byGame = {};
    for (const r of regPost) {
      if (r.opponent_team !== def || r.position !== pos) continue;
      byGame[r.game_id] = (byGame[r.game_id] || 0) + (num(r[T.stat]) || 0);
    }
    const all = teamGames[def].map((g) => byGame[g.game_id] || 0);
    const per = all.reduce((a, b) => a + b, 0) / all.length;
    const l5 = all.slice(-5);
    // rank: 1 = allowed fewest
    const vals = Object.fromEntries(teams.map((t) => {
      const g = {};
      for (const r of regPost) if (r.opponent_team === t && r.position === pos) g[r.game_id] = (g[r.game_id] || 0) + (num(r[T.stat]) || 0);
      const a = teamGames[t].map((x) => g[x.game_id] || 0);
      return [t, a.reduce((x, y) => x + y, 0) / a.length];
    }));
    const rk = rankMap(vals, false)[def];
    return { metric: `${pos} ${T.label} allowed per game (all ${pos}s combined)`, season: { value: r1(per), rank: rk, of: teams.length, n_games: all.length }, last5: { value: r1(l5.reduce((a, b) => a + b, 0) / l5.length), n_games: l5.length }, game_by_game: all };
  }

  // ---------- assemble ----------
  const out = [];
  if (!META_ONLY) for (const g of slate) {
    const side = (t, o) => ({ team: t, units: teamUnits(t), key_players: ["QB", "RB", "WR", "TE"].map((p) => playerBlock(t, o, p)) });
    out.push({ game_id: g.game_id, week, kickoff: `${g.gameday} ${g.gametime} ET`, away: side(g.away_team, g.home_team), home: side(g.home_team, g.away_team) });
  }

  // sample-size census over all key players on the slate (or all teams)
  const census = { players: 0, n_lt_8: 0, by_pos: {} };
  for (const t of teams) for (const pos of ["QB", "RB", "WR", "TE"]) {
    const k = keyPlayer(t, pos);
    if (!k) continue;
    const n = byPlayer[k.pid].length;
    census.players++;
    if (n < MIN_N) census.n_lt_8++;
    (census.by_pos[pos] ||= []).push(n);
  }
  for (const p in census.by_pos) { const a = census.by_pos[p].sort((x, y) => x - y); census.by_pos[p] = { min: a[0], median: a[Math.floor(a.length / 2)], max: a[a.length - 1], lt8: a.filter((x) => x < MIN_N).length, count: a.length }; }

  const meta = {
    season, week, games_on_slate: slate.length,
    stats_weeks_published: playedWeeks, pbp_weeks: [...new Set(pbp.map((p) => Number(p.week)))].sort((a, b) => a - b),
    snap_weeks: snapWeeks.sort((a, b) => a - b), max_snap_week: maxSnapWeek,
    injury_weeks: [...new Set(injuries.map((i) => Number(i.week)))].sort((a, b) => a - b),
    depth_chart_latest_dt: depth.reduce((a, d) => (d.dt > a ? d.dt : a), ""),
    release_timestamps: stamps,
    files: fileMeta,
    total_ms: Date.now() - tStart,
    key_player_sample_census: census,
    definitions: {
      key_player: `QB1/RB1/WR1/TE1 = most ${JSON.stringify(VOLUME)} at that roster position for the team over the team's last ${KEY_WINDOW} games played. A mid-season change (trade, benching, injury) shows up after the new player out-volumes the old one over that window; the hit-rate sample is the player's whole season, across teams if traded (teams_this_season).`,
      hit_rate_n: "n = games with an nflfastR stat row, plus PFR snap-count games with offense snaps > 0 and no stat row (counted as 0).",
      team_windows: `season-to-date = all REG games in stats_team_week; last5 = the team's last ${LAST_N_TEAM} games played`,
    },
  };
  process.stdout.write(JSON.stringify({ meta, games: out }, null, 1) + "\n");
})().catch((e) => { console.error(e); process.exit(1); });
