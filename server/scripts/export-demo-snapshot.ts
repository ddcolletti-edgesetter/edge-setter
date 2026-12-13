/**
 * Export one NFL replay week to a snapshot file for the /demo pages.
 *
 *   node dist/export-demo-snapshot.cjs /var/data/pipeline.db \
 *     --week=7 --start=2026-10-20T10:00:00Z --end=2026-10-27T10:00:00Z \
 *     --clock=2026-10-25T15:00:00Z [--out=/var/data/demo/nfl-demo-snapshot.json]
 *
 * Reads pipeline.db with { readonly, fileMustExist } and PRAGMA query_only, and
 * imports no app store (importing store.ts opens the DB read-write). Writes one
 * file, via a temp file and rename. Refuses an --out inside the working
 * directory: the snapshot holds third-party news facts and must not be
 * committed to the public repo.
 *
 * Prints a short JSON summary of what was written to stdout.
 */
import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import { DEFAULT_DEMO_SNAPSHOT_PATH } from "../demo/routes";
import { buildDemoSnapshot, type DemoEspnRow, type DemoGameRow, type DemoNewsRow } from "../demo/build-snapshot";

function arg(args: string[], name: string): string | undefined {
  return args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
}

/** String compare margin: stored ISO strings differ in precision ("…00.000Z" vs "…00Z"). The builder re-filters exactly. */
const widen = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();

function main(): void {
  const args = process.argv.slice(2);
  const dbPath = args.find((a) => !a.startsWith("--"));
  const week = Number(arg(args, "week"));
  const start = arg(args, "start");
  const end = arg(args, "end");
  const clock = arg(args, "clock");
  const out = path.resolve(arg(args, "out") ?? DEFAULT_DEMO_SNAPSHOT_PATH);
  if (!dbPath || !Number.isInteger(week) || !start || !end || !clock
      || [start, end, clock].some((v) => !Number.isFinite(Date.parse(v)))) {
    console.error("usage: export-demo-snapshot <pipeline.db> --week=N --start=ISO --end=ISO --clock=ISO [--out=path]");
    process.exit(2);
  }
  if (!(Date.parse(start) <= Date.parse(clock) && Date.parse(clock) < Date.parse(end))) {
    console.error("--clock must be inside [--start, --end)");
    process.exit(2);
  }
  const cwd = path.resolve(process.cwd());
  if (out === cwd || out.startsWith(cwd + path.sep)) {
    console.error(`refusing --out inside the working directory (${cwd}): the snapshot must not land in the repo`);
    process.exit(2);
  }

  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  db.pragma("query_only = ON");
  const cols = (table: string) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => c.name));
  const gameCols = cols("games");
  const rawCols = cols("raw_events");
  const nameCol = (c: string) => (gameCols.has(c) ? c : `NULL AS ${c}`);

  const games = db.prepare(
    `SELECT id, home_team, away_team, ${nameCol("home_team_name")}, ${nameCol("away_team_name")}, game_time, created_at
       FROM games WHERE league = 'NFL' AND game_time >= ? AND game_time < ?`,
  ).all(widen(start, -1), widen(end, 1)) as DemoGameRow[];

  const espnRows = db.prepare(
    `SELECT id, player, team, received_at,
            CASE WHEN json_valid(payload) THEN json_extract(payload, '$.designation') END AS designation,
            CASE WHEN json_valid(payload) THEN json_extract(payload, '$.body_part') END AS body_part
       FROM raw_events
      WHERE league = 'NFL' AND source_id = 'espn' AND event_type = 'injury_update'
        AND player IS NOT NULL AND received_at <= ?`,
  ).all(widen(clock, 1)) as DemoEspnRow[];

  const candidate = rawCols.has("player_candidate") ? "player_candidate" : "NULL AS player_candidate";
  const newsRaw = db.prepare(
    `SELECT id, source_id, team, player, ${candidate}, received_at, payload
       FROM raw_events
      WHERE league = 'NFL' AND (source_id LIKE 'x\\_%' ESCAPE '\\' OR source_id LIKE 'rss\\_%' ESCAPE '\\')
        AND received_at >= ? AND received_at <= ?`,
  ).all(widen(start, -1), widen(clock, 1)) as Array<Omit<DemoNewsRow, "payload"> & { payload: string }>;
  db.close();

  const newsRows: DemoNewsRow[] = newsRaw.map((r) => {
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(r.payload) ?? {}; } catch { payload = {}; }
    return { ...r, payload };
  });

  const snapshot = buildDemoSnapshot({
    week, windowStart: start, windowEnd: end, clock, generatedAt: new Date().toISOString(),
    games, espnRows, newsRows,
  });

  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(snapshot));
  fs.renameSync(tmp, out);

  const byKind = (k: string) => snapshot.items.filter((i) => i.kind === k).length;
  const byLife = (l: string | null) => snapshot.items.filter((i) => i.lifecycle === l).length;
  console.log(JSON.stringify({
    out,
    bytes: fs.statSync(out).size,
    read: { game_rows: games.length, espn_rows_to_clock: espnRows.length, x_rss_rows_in_window: newsRows.length },
    written: {
      games: snapshot.games.length,
      teams: snapshot.teams.length,
      players: snapshot.players.length,
      players_2plus_rows: snapshot.players.filter((p) => p.itemCount >= 2).length,
      sources: snapshot.sources.length,
      items: snapshot.items.length,
      items_by_kind: { espn: byKind("espn"), x: byKind("x"), rss: byKind("rss") },
      items_by_lifecycle: { Official: byLife("Official"), Corroborated: byLife("Corroborated"), Reported: byLife("Reported"), seen_only: byLife(null) },
      x_rss_with_posted_time: snapshot.items.filter((i) => i.kind !== "espn" && i.postedAt).length,
    },
  }, null, 2));
}

main();
