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
  kickoffBoundFor,
  parseOverrides,
  pickPregameLine,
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

  console.log("\nDENOMINATOR:");
  console.log(`  ${review.denominators.games_with_snaps} players: games_with_snaps (PFR snap counts joined; games played with no recorded stat are in the log)`);
  console.log(`  ${review.denominators.games_with_recorded_stats} players: games_with_recorded_stats (no snap join; card says "games with recorded stats")`);
  console.log("  Either way n = games that met the role filter: a snap-only game has zero volume and never meets it.");

  console.log("\nKEY PLAYERS (every team):");
  for (const t of review.teams) {
    console.log(`  ${t.team} (${t.gameId})`);
    for (const s of t.slots) {
      console.log(s.chosen
        ? `    ${s.slot}: ${s.chosen} — n = ${s.n} (${s.denominator}${s.snapOnlyRows ? `, ${s.snapOnlyRows} snap-only rows` : ""}) — ${s.why}`
        : `    ${s.slot}: EMPTY — ${s.why}`);
    }
  }

  console.log(`\nEMPTY SLOTS (${review.emptySlots.length}):`);
  for (const e of review.emptySlots) console.log(`  ${e.team} ${e.slot}: ${e.reason}`);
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
