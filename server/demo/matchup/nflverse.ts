/**
 * nflverse release files, downloaded at run time (same files and approach as
 * the #183 spike, script/spikes/nfl-matchup-spike.cjs on that branch). Nothing
 * here is ever written into the repo; --cache keeps the .gz files in a folder
 * the caller names (outside the repo).
 *
 * File names (nflverse-data releases, 2026): stats_player/stats_player_week_{yr},
 * stats_team/stats_team_week_{yr}, schedules/games, depth_charts/depth_charts_{yr}
 * (daily dt snapshots, ESPN format since 2025), snap_counts/snap_counts_{yr}
 * (Pro Football Reference), rosters/roster_{yr} (gsis_id → pfr_id).
 */
import fs from "fs";
import path from "path";
import zlib from "zlib";

const BASE = "https://github.com/nflverse/nflverse-data/releases/download";

export type CsvRow = Record<string, string | null>;

/** One CSV line; `open` = a quoted field runs onto the next line. */
export function splitCsvLine(line: string): { cells: string[]; open: boolean } {
  const out: string[] = [];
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

/**
 * Parses CSV text, keeping only `cols` ("" and "NA" → null). Missing columns
 * come back null on every row and are listed in `missing`.
 */
export function parseCsv(text: string, cols: string[], filter?: (r: CsvRow) => boolean): { rows: CsvRow[]; missing: string[] } {
  const lines = text.split(/\r?\n/);
  let header: string[] | null = null;
  let idx: Array<[string, number]> = [];
  const rows: CsvRow[] = [];
  let pending = "";
  for (const lineIn of lines) {
    const line = pending ? `${pending}\n${lineIn}` : lineIn;
    const { cells, open } = splitCsvLine(line);
    if (open) { pending = line; continue; }
    pending = "";
    if (!header) {
      header = cells;
      idx = cols.map((c) => [c, header!.indexOf(c)]);
      continue;
    }
    if (line === "") continue;
    const r: CsvRow = {};
    for (const [c, i] of idx) {
      const v = i < 0 ? "" : cells[i] ?? "";
      r[c] = v === "" || v === "NA" ? null : v;
    }
    if (filter && !filter(r)) continue;
    rows.push(r);
  }
  return { rows, missing: idx.filter(([, i]) => i < 0).map(([c]) => c) };
}

export interface NflverseFileInfo {
  file: string;
  bytes: number;
  rows: number;
  missingColumns: string[];
  fromCache: boolean;
}

export async function loadNflverseCsv(
  tag: string,
  name: string,
  cols: string[],
  opts: { cacheDir?: string | null; filter?: (r: CsvRow) => boolean; log?: (s: string) => void } = {},
): Promise<{ rows: CsvRow[]; info: NflverseFileInfo }> {
  const cached = opts.cacheDir ? path.join(opts.cacheDir, name) : null;
  let buf: Buffer;
  let fromCache = false;
  if (cached && fs.existsSync(cached)) {
    buf = fs.readFileSync(cached);
    fromCache = true;
  } else {
    const res = await fetch(`${BASE}/${tag}/${name}`, { redirect: "follow" });
    if (!res.ok) throw new Error(`${tag}/${name}: HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
    if (cached) {
      fs.mkdirSync(path.dirname(cached), { recursive: true });
      fs.writeFileSync(cached, buf);
    }
  }
  const text = name.endsWith(".gz") ? zlib.gunzipSync(buf).toString("utf8") : buf.toString("utf8");
  const { rows, missing } = parseCsv(text, cols, opts.filter);
  const info = { file: `${tag}/${name}`, bytes: buf.length, rows: rows.length, missingColumns: missing, fromCache };
  opts.log?.(`loaded ${info.file}: ${rows.length} rows${fromCache ? " (cache)" : ""}${missing.length ? `; MISSING columns: ${missing.join(", ")}` : ""}`);
  return { rows, info };
}

/** Column lists the builder reads. */
export const NFLVERSE_COLUMNS = {
  playerWeek: ["player_id", "player_display_name", "position", "season", "week", "season_type", "game_id", "team", "opponent_team",
    "attempts", "passing_yards", "carries", "rushing_yards", "targets", "receiving_yards"],
  teamWeek: ["season", "week", "season_type", "game_id", "team", "opponent_team", "passing_yards", "sack_yards_lost", "rushing_yards"],
  schedule: ["game_id", "season", "game_type", "week", "gameday", "gametime", "away_team", "home_team"],
  depth: ["dt", "team", "player_name", "gsis_id", "pos_abb", "pos_slot", "pos_rank"],
  snaps: ["game_id", "season", "game_type", "week", "player", "pfr_player_id", "position", "team", "opponent", "offense_snaps"],
  roster: ["team", "position", "full_name", "gsis_id", "pfr_id"],
} as const;
