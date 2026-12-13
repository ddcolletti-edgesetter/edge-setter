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
import { DEFAULT_DEMO_SNAPSHOT_PATH } from "../demo/routes";
import { buildDemoSnapshot } from "../demo/build-snapshot";
import { readDemoInputs } from "../demo/read-inputs";

function arg(args: string[], name: string): string | undefined {
  return args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
}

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

  const { games, espnRows, newsRows, knownPlayerNames } = readDemoInputs(dbPath, start, end, clock);

  const snapshot = buildDemoSnapshot({
    week, windowStart: start, windowEnd: end, clock, generatedAt: new Date().toISOString(),
    games, espnRows, newsRows, knownPlayerNames,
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
      items_by_chip: { Official: byLife("Official"), two_plus_sources: byLife("Sources"), Reported: byLife("Reported"), seen_only: byLife(null) },
      x_rss_with_posted_time: snapshot.items.filter((i) => i.kind !== "espn" && i.postedAt).length,
    },
  }, null, 2));
}

main();
