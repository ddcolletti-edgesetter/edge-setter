/**
 * Export one NFL replay week to a snapshot file for the /demo pages.
 *
 *   node dist/export-demo-snapshot.cjs /var/data/pipeline.db --week=14
 *   node dist/export-demo-snapshot.cjs /var/data/pipeline.db \
 *     --week=N --start=ISO --end=ISO --clock=ISO [--out=path]
 *
 * A week in DEMO_WEEKS (server/demo/weeks.ts: 7 and 14) needs only --week.
 * --out defaults to the week's own file: Week 7 → nfl-demo-snapshot.json (the
 * file the server reads by default), week N → nfl-demo-snapshot-weekN.json
 * beside it. Refuses to write over a file that holds a different week.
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
import { buildDemoSnapshot } from "../demo/build-snapshot";
import { readDemoInputs } from "../demo/read-inputs";
import { refuseOtherWeek, resolveDemoWeekArgs } from "../demo/weeks";

function main(): void {
  const parsed = resolveDemoWeekArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`${parsed.error}\nusage: export-demo-snapshot <pipeline.db> --week=N [--start=ISO --end=ISO --clock=ISO] [--out=path]`);
    process.exit(2);
  }
  const { dbPath, week, start, end, clock } = parsed;
  const out = path.resolve(parsed.out);
  const cwd = path.resolve(process.cwd());
  if (out === cwd || out.startsWith(cwd + path.sep)) {
    console.error(`refusing --out inside the working directory (${cwd}): the snapshot must not land in the repo`);
    process.exit(2);
  }
  const refused = refuseOtherWeek(out, week);
  if (refused) {
    console.error(refused);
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
    week,
    window: { start, end, clock },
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
