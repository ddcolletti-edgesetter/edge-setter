/**
 * Export the replay demo's Matchup data for one week.
 *
 *   node dist/export-demo-matchup.cjs /var/data/pipeline.db --week=14
 *     [--out=/var/data/demo/nfl-demo-matchup-week14.json]
 *     [--snapshot=/var/data/demo/nfl-demo-snapshot-week14.json]
 *     [--overrides=/var/data/demo/matchup-overrides.json]
 *     [--cache=DIR] [--season=2026] [--show-logs=Name One,Name Two]
 *
 * Inputs: nflverse release files downloaded at run time (player and team
 * weekly stats, schedule, depth charts, PFR snap counts, roster), the Week
 * snapshot file (games, and injury status as of its clock), the overrides file
 * if present, and stored odds rows in pipeline.db (read-only, query_only).
 *
 * Writes one file (temp + rename). Refuses an --out inside the working
 * directory (the file holds third-party stats and must not be committed), and
 * refuses to overwrite a file that is not a Matchup file for the same week.
 *
 * Prints the review to the terminal: chosen players and why, empty slots and
 * why, n per player, five full game logs, and games with no line.
 */
import fs from "fs";
import path from "path";
import type { DemoSnapshot } from "../../shared/demo-snapshot";
import type { DemoMatchupFile, DemoMatchupPlayer } from "../../shared/demo-matchup";
import {
  buildDemoMatchup,
  describeSpread,
  LAST3_RULE,
  spreadSignAgreesWithMoneyline,
  SPREAD_RULE,
  WR_RULE,
  kickoffBoundFor,
  parseOverrides,
  pickPregameLine,
  type MatchupCandidate,
  type MatchupOverride,
  type PregameLineResult,
} from "../demo/matchup/build-matchup";
import { loadNflverseCsv, NFLVERSE_COLUMNS, type CsvRow, type NflverseFileInfo } from "../demo/matchup/nflverse";
import { readStoredOdds } from "../demo/matchup/read-odds";
import { argValue, demoSnapshotPathForWeek } from "../demo/weeks";

export const DEFAULT_MATCHUP_OVERRIDES_PATH = "/var/data/demo/matchup-overrides.json";
export const demoMatchupPathForWeek = (week: number) =>
  path.posix.join(path.posix.dirname(demoSnapshotPathForWeek(week)), `nfl-demo-matchup-week${week}.json`);

const USAGE = "usage: export-demo-matchup <pipeline.db> --week=N [--out=path] [--snapshot=path] [--overrides=path] [--cache=dir] [--season=YYYY] [--show-logs=Name,Name]";

function fail(msg: string): never {
  console.error(msg);
  process.exit(2);
}

/** null when writing `week` to `file` is safe: no file yet, or a Matchup file for the same week. */
export function refuseOtherMatchupWeek(file: string, week: number): string | null {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch (e: any) {
    return e?.code === "ENOENT" ? null : `cannot read existing ${file}: ${e?.message ?? e}`;
  }
  let parsed: any;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  if (!parsed || typeof parsed !== "object" || !parsed.roleFilters || typeof parsed.week !== "number") {
    return `refusing to overwrite ${file}: it is not a demo Matchup file`;
  }
  if (parsed.week !== week) return `refusing to overwrite ${file}: it holds Week ${parsed.week}, not Week ${week}. Give a different --out.`;
  return null;
}

function readJson<T>(file: string, what: string): T {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch (e: any) {
    return fail(`cannot read ${what} ${file}: ${e?.message ?? e}`);
  }
}

const mixedText = (c: MatchupCandidate) =>
  c.mixedTeams.length ? `  MIXED (last 3 games overall include ${c.mixedTeams.join(", ")}; not counted)` : "";

function candText(c: MatchupCandidate): string {
  if (!c.weeks.length) return `${c.name}: no games for this team${mixedText(c)}`;
  const lo = Math.min(...c.weeks), hi = Math.max(...c.weeks);
  return `${c.name}: ${c.volume} over weeks ${c.weeks.join(", ")} (${lo}-${hi}, span ${hi - lo + 1}, n = ${c.weeks.length})${c.stale ? "  STALE" : ""}${c.wide ? "  WIDE (span over 5 weeks)" : ""}${mixedText(c)}`;
}

function printLog(p: DemoMatchupPlayer) {
  console.log(`\n  ${p.name} (${p.team} ${p.slot}, ${p.position}) — ${p.roleFilter.statLabel}; ${p.roleFilter.label}; n = ${p.n} (${p.denominator})`);
  console.log("    wk  team opp  yards  vol  counted  note");
  for (const l of p.log) {
    console.log(`    ${String(l.week).padStart(2)}  ${(l.team ?? "-").padEnd(4)} ${(l.opponent ?? "-").padEnd(4)} ${String(l.yards).padStart(5)}  ${String(l.volume).padStart(3)}  ${l.counted ? "yes    " : "no     "}  ${l.note ?? ""}`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dbPath = args.find((a) => !a.startsWith("--"));
  const week = Number(argValue(args, "week"));
  if (!dbPath) fail(`missing <pipeline.db>\n${USAGE}`);
  if (!Number.isInteger(week) || week < 2) fail(`missing or bad --week=N\n${USAGE}`);

  const out = path.resolve(argValue(args, "out") ?? demoMatchupPathForWeek(week));
  const cwd = path.resolve(process.cwd());
  if (out === cwd || out.startsWith(cwd + path.sep)) fail(`refusing --out inside the working directory (${cwd}): the Matchup file must not land in the repo`);
  const refused = refuseOtherMatchupWeek(out, week);
  if (refused) fail(refused);
  const cacheDir = argValue(args, "cache") ?? null;
  if (cacheDir) {
    const c = path.resolve(cacheDir);
    if (c === cwd || c.startsWith(cwd + path.sep)) fail("refusing --cache inside the working directory: nflverse files must not land in the repo");
  }

  const snapshotPath = argValue(args, "snapshot") ?? demoSnapshotPathForWeek(week);
  const snapshot = readJson<DemoSnapshot>(snapshotPath, "Week snapshot");
  if (snapshot.week !== week) fail(`${snapshotPath} holds Week ${snapshot.week}, not Week ${week}`);
  const clock = snapshot.clock;
  const clockDate = new Date(clock);
  const season = Number(argValue(args, "season") ?? (clockDate.getUTCMonth() >= 2 ? clockDate.getUTCFullYear() : clockDate.getUTCFullYear() - 1));

  const overridesPath = argValue(args, "overrides") ?? DEFAULT_MATCHUP_OVERRIDES_PATH;
  let overrides: MatchupOverride[] = [];
  if (fs.existsSync(overridesPath)) {
    const parsed = parseOverrides(readJson<unknown>(overridesPath, "overrides file"));
    if (parsed.errors.length) fail(`overrides file ${overridesPath}:\n  ${parsed.errors.join("\n  ")}`);
    overrides = parsed.overrides;
  }

  const log = (s: string) => console.error(s);
  const files: NflverseFileInfo[] = [];
  const load = async (tag: string, name: string, cols: readonly string[], filter?: (r: CsvRow) => boolean) => {
    const { rows, info } = await loadNflverseCsv(tag, name, [...cols], { cacheDir, filter, log });
    files.push(info);
    return rows;
  };
  const [playerWeek, teamWeek, schedule, depth, roster] = await Promise.all([
    load("stats_player", `stats_player_week_${season}.csv.gz`, NFLVERSE_COLUMNS.playerWeek),
    load("stats_team", `stats_team_week_${season}.csv.gz`, NFLVERSE_COLUMNS.teamWeek),
    load("schedules", "games.csv.gz", NFLVERSE_COLUMNS.schedule, (r) => Number(r.season) === season),
    load("depth_charts", `depth_charts_${season}.csv.gz`, NFLVERSE_COLUMNS.depth, (r) => ["QB", "RB", "WR", "TE"].includes((r.pos_abb ?? "").toUpperCase())),
    load("rosters", `roster_${season}.csv.gz`, NFLVERSE_COLUMNS.roster),
  ]);
  let snaps: CsvRow[] | null = null;
  let snapsError: string | null = null;
  try {
    snaps = await load("snap_counts", `snap_counts_${season}.csv.gz`, NFLVERSE_COLUMNS.snaps);
  } catch (e: any) {
    snapsError = e?.message ?? String(e);
    log(`snap counts not loaded: ${snapsError}`);
  }

  const games = snapshot.games.map((g) => ({ id: g.id, home: g.home.code, away: g.away.code, kickoff: g.kickoff }));
  const bounds = new Map(games.map((g) => [g.id, kickoffBoundFor(g, schedule, season, week)]));
  const odds = readStoredOdds(dbPath!, games.map((g) => g.id));
  const lines = new Map<string, PregameLineResult>();
  for (const g of games) lines.set(g.id, pickPregameLine(odds.byGame.get(g.id) ?? [], bounds.get(g.id)!.bound, clock));
  const anyLine = [...lines.values()].some((l) => l.line);
  let lineStop: string | null = null;
  if (!odds.tableExists || !anyLine) {
    lineStop = !odds.tableExists
      ? "the DB has no odds_snapshots table"
      : `the DB has no usable pre-kickoff odds history for any Week ${week} game`;
    for (const g of games) {
      const prev = lines.get(g.id);
      lines.set(g.id, { line: null, missing: prev?.missing ? `${lineStop} (${prev.missing})` : lineStop, inPlayExcluded: prev?.inPlayExcluded ?? 0 });
    }
  }

  const { file, review } = buildDemoMatchup({
    season, week, clock, generatedAt: new Date().toISOString(),
    games, playerWeek, teamWeek, depth, snaps, roster,
    snapshotItems: snapshot.items, overrides, lines,
    weekWindow: snapshot.windowStart && snapshot.windowEnd ? { start: snapshot.windowStart, end: snapshot.windowEnd } : undefined,
    kickoffBounds: new Map([...bounds].map(([id, b]) => [id, b.bound])),
  });

  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(file));
  fs.renameSync(tmp, out);

  // ── review (terminal only) ──
  const weeksIn = (rows: CsvRow[]) => [...new Set(rows.filter((r) => (r.season_type ?? r.game_type ?? "REG") === "REG").map((r) => Number(r.week)))].sort((a, b) => a - b);
  console.log(`MATCHUP EXPORT — Week ${week}, season ${season}, games through Week ${file.throughWeek}, clock ${clock}`);
  console.log(`wrote ${out} (${fs.statSync(out).size} bytes)`);
  console.log(`snapshot: ${snapshotPath}; overrides: ${fs.existsSync(overridesPath) ? `${overridesPath} (${overrides.length})` : `${overridesPath} (not present)`}`);
  console.log("\nnflverse files:");
  for (const f of files) console.log(`  ${f.file}: ${f.rows} rows${f.missingColumns.length ? `; MISSING columns ${f.missingColumns.join(", ")}` : ""}`);
  console.log(`  player stats weeks (REG): ${weeksIn(playerWeek).join(",")}`);
  console.log(`  snap count weeks (REG): ${snaps ? weeksIn(snaps).join(",") : `not loaded (${snapsError})`}`);

  console.log("\nRULES:");
  console.log(`  ${WR_RULE}`);
  console.log(`  ${LAST3_RULE}`);
  console.log("  Every game-log row keeps the team the player was on that week (the stat row's own team), so a traded player's log crosses teams.");

  const c = review.coverage;
  console.log("\nCOVERAGE:");
  console.log(`  teams included (${c.teamsIncluded.length}): ${c.teamsIncluded.join(" ")}`);
  console.log(`  teams on bye (${c.teamsOnBye.length}): ${c.teamsOnBye.join(" ") || "none"}`);
  console.log(`  slots expected ${c.teamsIncluded.length} teams x 3 = ${c.slotsExpected}; filled ${c.slotsFilled}; empty ${c.slotsEmpty}; ${c.slotsFilled + c.slotsEmpty === c.slotsExpected ? "reconciles" : "DOES NOT RECONCILE"}`);
  if (c.slotsExpected !== 90) console.log(`  not 90 because ${32 - c.teamsIncluded.length} teams are on bye (${c.teamsOnBye.length} of 32 not on the Week ${week} slate)`);

  console.log("\nDEPTH CHART DATE:");
  console.log(`  nflverse depth charts carry a date (dt), not a week. Used: each team's latest dt on or before the earlier of the clock ${clock} and its own kickoff.`);
  console.log(`  Week ${week} window: ${snapshot.windowStart} to ${snapshot.windowEnd}; a dt inside it is a Week ${week} chart.`);
  const byDt = new Map<string, string[]>();
  for (const d of review.depthCharts) {
    const k = `${d.dt ?? "none"} (${d.inWeekWindow === null ? "window unknown" : d.inWeekWindow ? `Week ${week}` : `NOT Week ${week}`})`;
    byDt.set(k, [...(byDt.get(k) ?? []), d.team]);
  }
  for (const [k, teams] of byDt) console.log(`  ${k}: ${teams.length} teams${teams.length < 32 ? ` (${teams.join(" ")})` : ""}`);
  const notWeek = review.depthCharts.filter((d) => d.inWeekWindow !== true);
  console.log(notWeek.length ? `  NOT a Week ${week} chart for: ${notWeek.map((d) => d.team).join(" ")}` : `  every team's chart is dated inside the Week ${week} window`);
  console.log("  per team: the latest chart on or before the earlier of the clock and the team's own kickoff (cutoff); a chart dated after kickoff is flagged:");
  for (const d of review.depthCharts) {
    console.log(`    ${d.team.padEnd(4)} chart ${d.dt ?? "none"}  kickoff ${d.kickoff}  cutoff ${d.cutoff}${d.afterKickoff ? "  AFTER KICKOFF" : ""}`);
  }
  const after = review.depthCharts.filter((d) => d.afterKickoff);
  console.log(after.length ? `  charts dated after their game's kickoff: ${after.length} (${after.map((d) => d.team).join(" ")})` : "  no chart is dated after its game's kickoff");

  console.log("\nDENOMINATOR:");
  console.log(`  ${review.denominators.games_with_snaps} players: games_with_snaps (PFR snap counts joined; games played with no recorded stat are in the log)`);
  console.log(`  ${review.denominators.games_with_recorded_stats} players: games_with_recorded_stats (no snap join; card says "games with recorded stats")`);
  console.log("  Either way n = games that met the role filter: a snap-only game has zero volume and never meets it.");

  console.log("\nKEY PLAYERS (every team):");
  for (const t of review.teams) {
    console.log(`  ${t.team} (${t.gameId})`);
    for (const s of t.slots) {
      console.log(s.chosen
        ? `    ${s.slot}: ${s.chosen} [injury: ${s.injury ?? "none on record"}] — log n = ${s.n} (${s.denominator}${s.snapOnlyRows ? `, ${s.snapOnlyRows} snap-only rows` : ""}) — ${s.why}; window ${s.window}`
        : `    ${s.slot}: EMPTY [${s.code}] — ${s.why}`);
      for (const c of s.candidates.slice(0, 4)) console.log(`        ${candText(c)}`);
    }
  }

  console.log(`\nSTALE WINDOWS (newest game in the player's last-3 window before Week ${review.staleBefore}):`);
  for (const slot of ["QB", "RB", "WR"] as const) {
    const st = review.staleByPosition[slot];
    console.log(`  ${slot}: ${st.stale} of ${st.candidates} candidates stale; ${st.staleTopExcluded} slots where a stale window had the most volume (not eligible)`);
  }
  const allCands = review.teams.flatMap((t) => t.slots.flatMap((x) => x.candidates));
  console.log(`  WIDE windows (oldest to newest game over 5 weeks, print only): ${allCands.filter((c) => c.wide).length} of ${allCands.length} candidates`);
  console.log("\nMIXED TEAMS (last 3 games overall include a former team; only games for the current team are counted):");
  const mixedRows = review.teams.flatMap((t) => t.slots.flatMap((x) => {
    const inf = review.info.find((y) => y.team === t.team && y.slot === x.slot);
    const people = [...x.candidates, ...(inf ? [inf.starter] : [])];
    const seen = new Set<string>();
    return people.filter((c) => c.mixedTeams.length && !seen.has(c.name) && seen.add(c.name)).map((c) => `${t.team} ${x.slot}${x.chosen === c.name ? " (chosen)" : ""}: ${candText(c)}`);
  }));
  console.log(`  ${mixedRows.length} starters / candidates`);
  for (const m of mixedRows) console.log(`    ${m}`);

  console.log(`\nEMPTY SLOTS (${review.emptySlots.length}):`);
  for (const code of ["not_in_depth_chart", "no_id_match"] as const) {
    const list = review.emptySlots.filter((e) => e.code === code);
    console.log(`  ${code}: ${list.length}`);
    for (const e of list) console.log(`    ${e.team} ${e.slot}: ${e.reason}`);
  }

  console.log(`\nINFO: volume leader differs from the starter (${review.info.length}; print only, the starter is always shown):`);
  console.log("  leader = most volume over the last 3 games for this team, among players on this team's depth chart with a current window");
  for (const i of review.info) {
    console.log(`  ${i.team} ${i.slot}: ${i.ratio === null ? `ratio leader/starter ${i.leader.volume}/0 = n/a (starter 0)` : `ratio leader/starter ${i.leader.volume}/${i.starter.volume} = ${i.ratio.toFixed(2)}`}`);
    console.log(`      starter ${candText(i.starter)}  [injury: ${i.starter.injury ?? "none on record"}]`);
    console.log(`      leader  ${candText(i.leader)}  [injury: ${i.leader.injury ?? "none on record"}]`);
  }

  console.log(`\nINJURY FLAGS on chosen players (${review.injuryFlags.length}):`);
  for (const f of review.injuryFlags) console.log(`  ${f.team} ${f.slot} ${f.name}: ${f.statusLabel} (stored ${f.spottedAt})`);
  if (review.overridesUnused.length) {
    console.log(`\nOVERRIDES NOT USED (team not on the Week ${week} slate):`);
    for (const o of review.overridesUnused) console.log(`  ${o.team} ${o.slot} ${o.player}`);
  }

  const all = file.games.flatMap((g) => g.sides.flatMap((s) => s.players));
  const wanted = (argValue(args, "show-logs") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  let shown: DemoMatchupPlayer[];
  if (wanted.length) shown = all.filter((p) => wanted.includes(p.name.toLowerCase()));
  else {
    shown = [];
    for (const slot of ["QB", "RB", "WR", "QB", "RB"] as const) {
      const p = all.find((x) => x.slot === slot && !shown.includes(x));
      if (p) shown.push(p);
    }
  }
  console.log(`\nGAME LOGS TO CHECK AGAINST ESPN (${shown.length}):`);
  for (const p of shown) printLog(p);

  console.log(`\nTEAM JOIN CHECK: chosen players with games for more than one team (${review.multiTeam.length}); full logs:`);
  for (const m of review.multiTeam) {
    const p = all.find((x) => x.name === m.name && x.team === m.team)!;
    if (!shown.includes(p)) printLog(p);
    else console.log(`\n  ${p.name}: log printed above (teams ${m.teams.join(", ")})`);
  }

  console.log("\nOPPONENT PASS YARDS LABEL:");
  console.log(`  gross (differs from net): ${review.opponentPassLabel.gross}; net (same): ${review.opponentPassLabel.net}; net unknown (no sack yards column): ${review.opponentPassLabel.netUnknown}`);

  console.log("\nTHE LINE:");
  if (lineStop) console.log(`  STOPPED: ${lineStop}. No line in the file.`);
  console.log(`  odds rows at or after kickoff left out: ${review.inPlayRowsExcluded}`);
  for (const g of file.games) {
    const b = bounds.get(g.gameId)!;
    if (b.nflverse && Math.abs(Date.parse(b.nflverse) - Date.parse(g.kickoff)) > 15 * 60_000) {
      console.log(`  KICKOFF DIFFERS ${g.gameId}: stored ${g.kickoff}, nflverse ${b.nflverse}; compared against ${b.bound}`);
    }
    if (!b.nflverse) console.log(`  no nflverse schedule row for ${g.gameId}: compared against the stored kickoff only`);
  }
  console.log(`  ${SPREAD_RULE}`);
  const withLine = file.games.filter((g) => g.line).slice(0, 3);
  const mlText = (gameId: string, at: string) => {
    const row = (odds.byGame.get(gameId) ?? []).find((r) => r.snapshot_at === at && r.spread_line != null);
    return row && (row.moneyline_home != null || row.moneyline_away != null) ? `; same row moneyline home ${row.moneyline_home} / away ${row.moneyline_away}` : "";
  };
  console.log(`  first ${withLine.length} games with a line:`);
  for (const g of withLine) {
    const l = g.line!;
    const sp = l.spread
      ? `spread stored ${l.spread.line} against ${l.spreadTeam ?? "?"} → reads "${describeSpread(g.home, g.away, l.spreadTeam, l.spread.line)}" (${l.spread.sportsbook}, ${l.spread.marketSource}, stored ${l.spread.storedAt}${mlText(g.gameId, l.spread.storedAt)})`
      : "spread: none before kickoff";
    const tot = l.total ? `total ${l.total.line} (${l.total.sportsbook}, ${l.total.marketSource}, stored ${l.total.storedAt})` : "total: none before kickoff";
    console.log(`    ${g.away} @ ${g.home}, kickoff ${g.kickoff}: ${sp}; ${tot}`);
  }
  // Sign check on every game's spread row: spread sign vs the same row's moneylines.
  const sign = { agree: 0, disagree: [] as string[], unknown: 0 };
  for (const g of file.games) {
    const sp = g.line?.spread;
    if (!sp) continue;
    const row = (odds.byGame.get(g.gameId) ?? []).find((r) => r.snapshot_at === sp.storedAt && r.spread_line === sp.line);
    const ok = row ? spreadSignAgreesWithMoneyline(row, g.home) : null;
    if (ok === true) sign.agree++;
    else if (ok === false) sign.disagree.push(`${g.gameId} (spread ${sp.line}, ML home ${row!.moneyline_home} / away ${row!.moneyline_away})`);
    else sign.unknown++;
  }
  console.log(`  sign check vs same-row moneylines: ${sign.agree} agree, ${sign.disagree.length} disagree, ${sign.unknown} cannot tell${sign.disagree.length ? `\n    DISAGREE: ${sign.disagree.join("\n    DISAGREE: ")}` : ""}`);
  console.log("  every game: kickoff, the bound used, and the stored time of the odds row each number came from:");
  for (const g of file.games) {
    const l = g.line;
    const b = bounds.get(g.gameId)!;
    const part = (name: string, p: NonNullable<typeof l>["spread"]) => (p ? `${name} ${p.line} stored ${p.storedAt}${p.afterClock ? " (after demo clock)" : ""}` : `${name} none`);
    console.log(`    ${g.away} @ ${g.home}  kickoff ${g.kickoff} (bound ${b.bound})  ${l ? `${part("spread", l.spread)}; ${part("total", l.total)}` : `no line: ${g.lineMissing}`}`);
  }
  console.log(`  games with no line (${review.lineMissing.length}):`);
  for (const m of review.lineMissing) console.log(`    ${m.gameId}: ${m.reason}`);
  if (review.linesAfterClock.length) {
    console.log(`  stored after the demo clock but before kickoff (${review.linesAfterClock.length}):`);
    for (const a of review.linesAfterClock) console.log(`    ${a.gameId} ${a.part} stored ${a.storedAt}`);
  }

  console.log("\nINJURY FLAG NAME MATCH:");
  console.log(`  exact name: ${review.injuryMatch.exact}; same name without Jr/Sr/II/III: ${review.injuryMatch.nameWithoutSuffix}; none on record: ${review.injuryMatch.none}`);
  console.log("  (none on record can also mean the snapshot spells the name differently)");

  const summary = (f: DemoMatchupFile) => ({
    games: f.games.length,
    players: all.length,
    empty_slots: review.emptySlots.length,
    games_with_line: f.games.filter((g) => g.line).length,
    players_with_injury_flag: all.filter((p) => p.injury).length,
  });
  console.log(`\n${JSON.stringify(summary(file))}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
