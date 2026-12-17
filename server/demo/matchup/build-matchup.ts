/**
 * Builds the replay demo's Matchup file from already-loaded rows. Pure: no fs,
 * no network, no DB. The export script (server/scripts/export-demo-matchup.ts)
 * does the reading and prints the review this returns.
 *
 * Rules (Dom, 2026-12-16):
 * - Only regular-season games in weeks 1..week-1 (through Week 13 for Week 14).
 * - Key players per team: QB1, RB1, top WR by targets. The depth chart (latest
 *   snapshot on or before the demo clock) and the last-3-games volume leader
 *   must agree; when they do not, the slot stays empty and the review says why.
 *   An override (team, slot, player) wins over both.
 * - A game counts in n only when the role filter is met (QB >= 10 attempts,
 *   RB >= 5 carries, WR/TE >= 3 targets).
 * - Opponent numbers: pass and rush yards allowed per game, with n.
 * - Injury flag: the player's latest status in the Week snapshot (as of its
 *   clock), or none on record.
 */
import {
  DEMO_MATCHUP_ATTRIBUTION,
  DEMO_MATCHUP_ROLE_FILTERS,
  DEMO_MATCHUP_VERSION,
  type DemoMatchupAllowed,
  type DemoMatchupFile,
  type DemoMatchupGame,
  type DemoMatchupInjury,
  type DemoMatchupLine,
  type DemoMatchupLinePart,
  type DemoMatchupLogRow,
  type DemoMatchupPlayer,
  type DemoMatchupSide,
  type DemoMatchupSlot,
} from "../../../shared/demo-matchup";
import { canonicalNflCode, NFL_TEAM_NAMES } from "../../../shared/demo-snapshot";
import type { CsvRow } from "./nflverse";

export const MATCHUP_SLOTS: DemoMatchupSlot[] = ["QB", "RB", "WR"];
const SLOT_VOLUME = { QB: "attempts", RB: "carries", WR: "targets" } as const;
const LAST_N = 3;
/** A window whose oldest-to-newest span (inclusive) is over this many weeks is flagged WIDE (print only). */
const MAX_SPAN = 5;

export interface MatchupOverride {
  team: string;
  slot: DemoMatchupSlot;
  /** Player display name as nflverse prints it, or a gsis id ("00-0031234"). */
  player: string;
}

export interface MatchupGameIn {
  id: string;
  home: string;
  away: string;
  /** Stored game_time from the Week snapshot. */
  kickoff: string;
}

export interface MatchupSnapshotItem {
  id: string;
  player: string;
  team: string;
  status: string;
  statusLabel: string;
  spottedAt: string;
}

/** A stored odds_snapshots row, as the reader returns it. */
export interface OddsRowIn {
  sportsbook: string;
  market_source: string | null;
  spread_line: number | null;
  spread_team: string | null;
  total_line: number | null;
  /** Review only (sign check); never written to the file. */
  moneyline_home?: number | null;
  moneyline_away?: number | null;
  snapshot_at: string;
}

export interface MatchupInputs {
  season: number;
  week: number;
  clock: string;
  generatedAt: string;
  games: MatchupGameIn[];
  playerWeek: CsvRow[];
  teamWeek: CsvRow[];
  depth: CsvRow[];
  /** null = snap counts not loaded (every player falls back to recorded stats). */
  snaps: CsvRow[] | null;
  roster: CsvRow[];
  snapshotItems: MatchupSnapshotItem[];
  overrides: MatchupOverride[];
  /** Per game id, from pickPregameLine. Missing = no rows read for that game. */
  lines: Map<string, PregameLineResult>;
  /** The Week snapshot's window [start, end): a depth chart dated inside it is this week's. */
  weekWindow?: { start: string; end: string };
  /** Per game id: the kickoff the line was bounded by (earliest known). Defaults to the stored kickoff. */
  kickoffBounds?: Map<string, string>;
}

/**
 * Why a slot is empty.
 * not_in_depth_chart: no chart on or before the clock, or no player at the position.
 * no_id_match: the starter row has no gsis id, or an override names nobody / several players.
 * no_games: no player recorded volume, or the depth-chart starter has no games in weeks 1..N-1.
 * no_current_window: no depth-chart starter has a game in week N-3 or later.
 * tie: two or more current-window players share the most volume and depth-chart order cannot separate them.
 * disagree: a current-window player who is not a starter has the most volume.
 */
export type MatchupEmptyCode = "not_in_depth_chart" | "no_id_match" | "no_games" | "no_current_window" | "tie" | "disagree";

export interface MatchupReviewSlot {
  slot: DemoMatchupSlot;
  chosen: string | null;
  why: string;
  n: number | null;
  denominator: string | null;
  snapOnlyRows: number;
  code: MatchupEmptyCode | null;
  tie: string[] | null;
  /** Leader's last-3 window: "weeks 10, 12, 13, n = 3". */
  window: string | null;
  /** Every player considered for the slot, most volume first, with their own window. */
  candidates: MatchupCandidate[];
}

export interface MatchupCandidate {
  name: string;
  volume: number;
  weeks: number[];
  /** Newest game in the window is before week N-3 (before Week 11 for Week 14). */
  stale: boolean;
  /** Oldest to newest game spans more than 5 weeks (inclusive). Printed only; never changes a choice. */
  wide: boolean;
  /** Other teams in the player's last 3 games overall; the window itself only counts games for this team. */
  mixedTeams: string[];
}

/** candidates considered; stale windows among them; slots where a stale window had the most volume (not eligible). */
type StaleCount = { candidates: number; stale: number; staleTopExcluded: number };

export interface MatchupReview {
  teams: Array<{ team: string; gameId: string; slots: MatchupReviewSlot[] }>;
  emptySlots: Array<{
    team: string; slot: DemoMatchupSlot; code: MatchupEmptyCode; reason: string; tie: string[] | null;
    /** Each identified depth-chart starter's own window (weeks [] = no games). */
    starters: MatchupCandidate[];
    /** Most volume among current windows on this team, when there is one. */
    leader: MatchupCandidate | null;
  }>;
  coverage: { teamsIncluded: string[]; teamsOnBye: string[]; slotsExpected: number; slotsFilled: number; slotsEmpty: number };
  /** Per team on the slate: the depth chart date used, and whether it falls inside the week window. */
  depthCharts: Array<{ team: string; dt: string | null; inWeekWindow: boolean | null; gameId: string; kickoff: string; afterKickoff: boolean | null; cutoff: string }>;
  /** Chosen players whose weeks 1..N-1 rows name more than one team (each row keeps the team of that week). */
  multiTeam: Array<{ name: string; team: string; teams: string[] }>;
  /** Week a window's newest game must reach to be current (N-3). */
  staleBefore: number;
  /** Per slot: candidates considered, how many had a stale window, how many stale ones led on volume, ties involving one. */
  staleByPosition: Record<DemoMatchupSlot, StaleCount>;
  lineMissing: Array<{ gameId: string; reason: string }>;
  linesAfterClock: Array<{ gameId: string; part: "spread" | "total"; storedAt: string }>;
  inPlayRowsExcluded: number;
  overridesUnused: MatchupOverride[];
  injuryMatch: { exact: number; nameWithoutSuffix: number; none: number };
  denominators: { games_with_snaps: number; games_with_recorded_stats: number };
  opponentPassLabel: { gross: number; net: number; netUnknown: number };
}

// ── helpers ────────────────────────────────────────────────────────────────

const num = (v: string | null | undefined): number => {
  const n = v == null ? NaN : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const r1 = (x: number) => Math.round(x * 10) / 10;

/** Lowercase, no accents, no punctuation, no Jr/Sr/II/III/IV/V. */
export function nameKey(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((t) => t && !["jr", "sr", "ii", "iii", "iv", "v"].includes(t))
    .join(" ");
}
const exactKey = (name: string) => name.trim().toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

const isGsis = (s: string) => /^\d{2}-\d{7}$/.test(s.trim());

/** America/New_York wall time → UTC ISO. */
export function easternToUtc(date: string, time: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  const t = /^(\d{1,2}):(\d{2})/.exec(time ?? "");
  if (!m || !t) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +t[1], +t[2]);
  const offsetAt = (ms: number) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }).formatToParts(new Date(ms));
    const g = (k: string) => Number(parts.find((p) => p.type === k)!.value);
    return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")) - ms;
  };
  let utc = wall - offsetAt(wall);
  utc = wall - offsetAt(utc);
  return new Date(utc).toISOString();
}

// ── rules, stated once (printed in the review) ─────────────────────────────

export const WR_RULE =
  "WR rule: the depth chart's starting WRs are the top-listed player in each WR slot (ESPN numbers pos_rank across the slots, so only one WR is \"rank 1\"); the WR shown is the starter with the most targets over their last 3 games played, and the slot stays empty when the targets leader is not a starter.";
export const LAST3_RULE =
  "Last-3 window: each player's own last 3 games played for the team the player is on now, in weeks 1..N-1 (games for a former team are not counted; a window whose last 3 games overall include another team is flagged MIXED) ; a game = a stat row, or PFR offensive snaps > 0; byes and missed games are skipped, not counted as zero; the window's weeks and n are printed. A window is STALE when its newest game is before week N-3 (Week 11 for Week 14); a stale window cannot lead on volume. The leader is the most volume among current windows (a tie goes to the tied player listed highest on the depth chart). Empty: no_current_window when no starter has a current window; disagree when a current-window non-starter leads. A window spanning more than 5 weeks is flagged WIDE (print only).";
export const SPREAD_RULE =
  "Sign convention: odds_snapshots.spread_line is the HOME team's point (spread_team = home). Negative = home team favored by that many points; positive = away team favored by that many.";

/**
 * Does the stored spread's sign agree with the same row's moneylines? The
 * favorite has the lower (more negative) moneyline. null = cannot tell
 * (no moneylines, equal moneylines, or a 0 spread).
 */
export function spreadSignAgreesWithMoneyline(row: OddsRowIn, home: string): boolean | null {
  const { spread_line: line, moneyline_home: mh, moneyline_away: ma } = row;
  if (line == null || line === 0 || mh == null || ma == null || mh === ma) return null;
  const homeLine = row.spread_team && row.spread_team !== home ? -line : line;
  return homeLine < 0 === mh < ma;
}

/** "MIN -4.5" (home favored), "NE -3" (away favored), "even (0)". */
export function describeSpread(home: string, away: string, spreadTeam: string | null, line: number): string {
  if (line === 0) return "even (0)";
  const homeLine = spreadTeam && spreadTeam !== home ? -line : line;
  return homeLine < 0 ? `${home} ${homeLine}` : `${away} -${homeLine}`;
}

// ── the line ───────────────────────────────────────────────────────────────

export interface PregameLineResult {
  line: DemoMatchupLine | null;
  missing: string | null;
  /** Rows stored at or after kickoff, left out. */
  inPlayExcluded: number;
}

/**
 * The last stored spread and the last stored total strictly before kickoff.
 * kickoffBound is the earliest kickoff we know (stored game_time or the
 * nflverse schedule); anything stored at or after it is in-play and never used.
 */
export function pickPregameLine(rows: OddsRowIn[], kickoffBound: string, clock: string): PregameLineResult {
  const bound = Date.parse(kickoffBound);
  const clockMs = Date.parse(clock);
  const timed = rows
    .map((r) => ({ r, t: Date.parse(r.snapshot_at) }))
    .filter((x) => Number.isFinite(x.t));
  const pre = timed.filter((x) => x.t < bound).sort((a, b) => b.t - a.t);
  const inPlayExcluded = timed.length - pre.length;
  const part = (pick: (r: OddsRowIn) => number | null): DemoMatchupLinePart | null => {
    const hit = pre.find((x) => pick(x.r) != null);
    if (!hit) return null;
    return {
      line: pick(hit.r)!,
      sportsbook: hit.r.sportsbook,
      marketSource: hit.r.market_source ?? "unknown",
      storedAt: hit.r.snapshot_at,
      afterClock: hit.t > clockMs,
    };
  };
  const spread = part((r) => r.spread_line);
  const total = part((r) => r.total_line);
  if (!spread && !total) {
    const missing = rows.length === 0
      ? "no stored odds rows for this game"
      : pre.length === 0
        ? `all ${rows.length} stored odds rows are at or after kickoff`
        : "stored rows before kickoff carry no spread or total";
    return { line: null, missing, inPlayExcluded };
  }
  const spreadRow = spread ? pre.find((x) => x.r.spread_line != null)!.r : null;
  return {
    line: { spreadTeam: spreadRow?.spread_team ?? null, spread, total, kickoffBound },
    missing: null,
    inPlayExcluded,
  };
}

/** Earliest of the stored kickoff and nflverse's scheduled kickoff for the same pairing. */
export function kickoffBoundFor(game: MatchupGameIn, schedule: CsvRow[], season: number, week: number): { bound: string; nflverse: string | null } {
  const row = schedule.find((s) =>
    num(s.season) === season && num(s.week) === week &&
    canonicalNflCode(s.home_team) === game.home && canonicalNflCode(s.away_team) === game.away);
  const nfl = row ? easternToUtc(row.gameday ?? "", row.gametime ?? "") : null;
  const stored = Date.parse(game.kickoff);
  const other = nfl ? Date.parse(nfl) : NaN;
  const bound = Number.isFinite(other) && other < stored ? nfl! : new Date(stored).toISOString();
  return { bound, nflverse: nfl };
}

// ── builder ────────────────────────────────────────────────────────────────

interface PlayerRow {
  id: string;
  name: string;
  position: string;
  week: number;
  gameId: string;
  team: string | null;
  opponent: string | null;
  r: CsvRow;
}

export function buildDemoMatchup(inp: MatchupInputs): { file: DemoMatchupFile; review: MatchupReview } {
  const throughWeek = inp.week - 1;
  /** A last-3 window is stale when its newest game is before this week (Week 11 for Week 14). */
  const staleBefore = inp.week - 3;
  const clockMs = Date.parse(inp.clock);
  const inSeason = (r: CsvRow) =>
    (r.season == null || num(r.season) === inp.season) &&
    (r.season_type ?? r.game_type ?? "REG") === "REG" &&
    num(r.week) >= 1 && num(r.week) <= throughWeek;

  const players: PlayerRow[] = inp.playerWeek.filter(inSeason).filter((r) => r.player_id).map((r) => ({
    id: r.player_id!,
    name: r.player_display_name ?? r.player_id!,
    position: (r.position ?? "").toUpperCase(),
    week: num(r.week),
    gameId: r.game_id ?? "",
    team: canonicalNflCode(r.team),
    opponent: canonicalNflCode(r.opponent_team),
    r,
  }));
  const byPlayer = new Map<string, PlayerRow[]>();
  for (const p of players) {
    const list = byPlayer.get(p.id) ?? [];
    list.push(p);
    byPlayer.set(p.id, list);
  }

  const teamRows = inp.teamWeek.filter(inSeason);

  // Depth chart: each team's latest dt on or before the clock.
  const dtMs = (dt: string | null) => {
    if (!dt) return NaN;
    const t = Date.parse(dt.length <= 10 ? `${dt}T00:00:00Z` : dt);
    return t;
  };
  // Each team's cutoff: the earlier of the demo clock and its own game's
  // kickoff (the line's kickoff bound), so a Thursday team never gets a
  // chart written after its game.
  const teamCutoff = new Map<string, number>();
  for (const g of inp.games) {
    const cut = Math.min(clockMs, Date.parse(inp.kickoffBounds?.get(g.id) ?? g.kickoff));
    for (const t of [g.home, g.away]) teamCutoff.set(t, cut);
  }
  const depthByTeam = new Map<string, { dt: string; rows: CsvRow[] }>();
  for (const r of inp.depth) {
    const t = canonicalNflCode(r.team);
    const ms = dtMs(r.dt);
    if (!t || !Number.isFinite(ms) || ms > (teamCutoff.get(t) ?? clockMs)) continue;
    const cur = depthByTeam.get(t);
    if (!cur || ms > dtMs(cur.dt)) depthByTeam.set(t, { dt: r.dt!, rows: [r] });
    else if (r.dt === cur.dt) cur.rows.push(r);
  }

  // gsis → pfr via the roster file; snap rows by pfr id.
  const pfrByGsis = new Map<string, string>();
  for (const r of inp.roster) if (r.gsis_id && r.pfr_id) pfrByGsis.set(r.gsis_id, r.pfr_id);
  const snapsByPfr = new Map<string, CsvRow[]>();
  let snapMaxWeek = 0;
  for (const r of inp.snaps ?? []) {
    if (!inSeason(r) || !r.pfr_player_id) continue;
    snapMaxWeek = Math.max(snapMaxWeek, num(r.week));
    const list = snapsByPfr.get(r.pfr_player_id) ?? [];
    list.push(r);
    snapsByPfr.set(r.pfr_player_id, list);
  }
  const snapsCoverSeason = inp.snaps !== null && snapMaxWeek >= throughWeek;

  const review: MatchupReview = {
    teams: [], emptySlots: [], coverage: { teamsIncluded: [], teamsOnBye: [], slotsExpected: 0, slotsFilled: 0, slotsEmpty: 0 },
    depthCharts: [], multiTeam: [], staleBefore: 0,
    staleByPosition: {
      QB: { candidates: 0, stale: 0, staleTopExcluded: 0 },
      RB: { candidates: 0, stale: 0, staleTopExcluded: 0 },
      WR: { candidates: 0, stale: 0, staleTopExcluded: 0 },
    },
    lineMissing: [], linesAfterClock: [], inPlayRowsExcluded: 0, overridesUnused: [],
    injuryMatch: { exact: 0, nameWithoutSuffix: 0, none: 0 },
    denominators: { games_with_snaps: 0, games_with_recorded_stats: 0 },
    opponentPassLabel: { gross: 0, net: 0, netUnknown: 0 },
  };
  const usedOverrides = new Set<MatchupOverride>();
  review.staleBefore = staleBefore;
  const isStale = (weeks: number[]) => weeks.length > 0 && Math.max(...weeks) < staleBefore;
  const isWide = (weeks: number[]) => weeks.length > 0 && Math.max(...weeks) - Math.min(...weeks) + 1 > MAX_SPAN;
  /** "weeks 6, 7, 10 (6-10, span 5), n = 3" plus STALE / WIDE flags. */
  const windowText = (weeks: number[]) => {
    if (!weeks.length) return "no games";
    const lo = Math.min(...weeks), hi = Math.max(...weeks);
    return `weeks ${weeks.join(", ")} (${lo}-${hi}, span ${hi - lo + 1}), n = ${weeks.length}${isStale(weeks) ? ", STALE" : ""}${isWide(weeks) ? ", WIDE" : ""}`;
  };

  /** Weeks the player played (stat row, or PFR offensive snaps > 0 when snaps are joined), newest first. */
  /** Week → team for every game the player played (stat row, or PFR offensive snaps > 0 when snaps are joined). */
  function gamesPlayed(id: string): Map<number, string | null> {
    const out = new Map<number, string | null>();
    for (const p of byPlayer.get(id) ?? []) out.set(p.week, p.team);
    const pfr = pfrByGsis.get(id);
    if (snapsCoverSeason && pfr) {
      for (const s of snapsByPfr.get(pfr) ?? []) {
        if (num(s.offense_snaps) > 0 && !out.has(num(s.week))) out.set(num(s.week), canonicalNflCode(s.team));
      }
    }
    return out;
  }

  /**
   * Volume over the player's last LAST_N games played FOR THIS TEAM (byes,
   * missed games and games for a former team are skipped). mixedTeams lists
   * the other teams in the player's last LAST_N games overall: non-empty means
   * a window counted across teams would have mixed them.
   */
  function lastNVolume(id: string, volume: string, team: string): { v: number; weeks: number[]; mixedTeams: string[] } {
    const games = [...gamesPlayed(id)].sort((a, b) => b[0] - a[0]);
    const weeks = games.filter(([, t]) => t === team).slice(0, LAST_N).map(([w]) => w);
    const mixedTeams = [...new Set(games.slice(0, LAST_N).map(([, t]) => t).filter((t): t is string => !!t && t !== team))];
    const rows = (byPlayer.get(id) ?? []).filter((p) => weeks.includes(p.week) && p.team === team);
    return { v: rows.reduce((a, p) => a + num(p.r[volume]), 0), weeks: weeks.slice().sort((a, b) => a - b), mixedTeams };
  }

  type Choice =
    | { player: { id: string; name: string; position: string }; how: DemoMatchupPlayer["chosenBy"]; why: string; window: string | null; candidates?: MatchupCandidate[] }
    | { empty: string; code: MatchupEmptyCode; tie?: string[]; candidates?: MatchupCandidate[]; starters?: MatchupCandidate[]; leader?: MatchupCandidate | null };

  function choose(team: string, slot: DemoMatchupSlot): Choice {
    const ov = inp.overrides.find((o) => canonicalNflCode(o.team) === team && o.slot === slot);
    if (ov) {
      usedOverrides.add(ov);
      const want = ov.player.trim();
      const match = (p: PlayerRow) => (isGsis(want) ? p.id === want : nameKey(p.name) === nameKey(want));
      const rows = players.filter((p) => match(p));
      const onTeam = rows.filter((p) => p.team === team);
      const pick = (onTeam.length ? onTeam : rows).sort((a, b) => b.week - a.week)[0];
      if (!pick) return { code: "no_id_match", empty: `override names "${want}" but no nflverse stat row in weeks 1-${throughWeek} has that player` };
      const ids = new Set(rows.map((p) => p.id));
      if (!isGsis(want) && ids.size > 1) return { code: "no_id_match", empty: `override names "${want}", which matches ${ids.size} different players; give the gsis id instead` };
      return { player: { id: pick.id, name: pick.name, position: pick.position }, how: "override", why: `override file: ${slot} = ${pick.name}`, window: null };
    }

    const depth = depthByTeam.get(team);
    if (!depth) return { code: "not_in_depth_chart", empty: "no depth chart for this team on or before the demo clock" };
    // Starters: the top-listed player in each depth-chart slot for this position.
    // ESPN-format charts number pos_rank across all of a position's slots (WR
    // slots 1, 2 and 8 hold ranks 1, 2, 3 for the starters), so "rank 1" alone
    // is only the slot-1 WR. QB and RB have one slot, so this is QB1 / RB1.
    // Rows without a gsis id stay in: a starter we cannot identify is reported,
    // never replaced by the next player down.
    const bySlot = new Map<string, CsvRow>();
    for (const r of depth.rows) {
      if ((r.pos_abb ?? "").toUpperCase() !== slot) continue;
      const key = r.pos_slot ?? "";
      const cur = bySlot.get(key);
      if (!cur || num(r.pos_rank) < num(cur.pos_rank)) bySlot.set(key, r);
    }
    const starters = [...bySlot.values()].sort((a, b) => num(a.pos_rank) - num(b.pos_rank));
    const label = slot === "WR" ? "starting WRs" : `${slot}1`;
    if (!starters.length) return { code: "not_in_depth_chart", empty: `depth chart (${depth.dt}) lists no ${slot}` };
    const starterNames = starters.map((r) => r.player_name ?? "(no name)").join(" / ");
    const head = `depth chart (${depth.dt}) ${label} = ${starterNames}`;
    const unidentified = starters.filter((r) => !r.gsis_id);
    if (unidentified.length === starters.length) return { code: "no_id_match", empty: `${head}; no gsis id on the depth chart row, so it cannot be matched to stats` };

    // Candidates: players whose latest game (weeks 1..throughWeek) was for this team at this position.
    const volume = SLOT_VOLUME[slot];
    const latestRow = new Map<string, PlayerRow>();
    for (const p of players) {
      const cur = latestRow.get(p.id);
      if (!cur || p.week > cur.week) latestRow.set(p.id, p);
    }
    const ranked = [...latestRow.values()]
      .filter((p) => p.team === team && p.position === slot)
      .map((p) => ({ id: p.id, name: p.name, ...lastNVolume(p.id, volume, team) }))
      .filter((x) => x.v > 0)
      .sort((a, b) => b.v - a.v);
    const cand = (x: { name: string; v: number; weeks: number[]; mixedTeams: string[] }): MatchupCandidate =>
      ({ name: x.name, volume: x.v, weeks: x.weeks, stale: isStale(x.weeks), wide: isWide(x.weeks), mixedTeams: x.mixedTeams });
    const win = (x: { weeks: number[] }) => windowText(x.weeks);
    const cands = ranked.map(cand);
    const counts = review.staleByPosition[slot];
    counts.candidates += ranked.length;
    counts.stale += ranked.filter((x) => isStale(x.weeks)).length;

    // Each identified starter's own window (a starter may have no games at all).
    const identified = starters.filter((r) => r.gsis_id);
    const starterWins = identified.map((r) => {
      const w = lastNVolume(r.gsis_id!, volume, team);
      return { id: r.gsis_id!, name: r.player_name ?? r.gsis_id!, v: w.v, weeks: w.weeks, mixedTeams: w.mixedTeams };
    });
    const starterCands = starterWins.map(cand);
    const current = ranked.filter((x) => !isStale(x.weeks));
    if (ranked.some((x) => isStale(x.weeks) && x.v >= (current[0]?.v ?? 0))) counts.staleTopExcluded++;
    const empty = (code: MatchupEmptyCode, why: string, leader: typeof ranked[number] | null, tie?: string[]): Choice =>
      ({ code, empty: `${head}; ${why}`, candidates: cands, starters: starterCands, leader: leader ? cand(leader) : null, tie });

    if (!ranked.length) return empty("no_games", `no ${slot} on this team recorded ${volume} in weeks 1-${throughWeek}`, null);
    const starterCurrent = starterWins.filter((s) => s.weeks.length > 0 && !isStale(s.weeks));
    if (!starterCurrent.length) {
      if (unidentified.length) return empty("no_id_match", `${unidentified.length} starter row(s) have no gsis id and no identified starter has a current window`, current[0] ?? null);
      if (starterWins.every((s) => s.weeks.length === 0)) return empty("no_games", `starter has no games for ${team} in weeks 1-${throughWeek}`, current[0] ?? null);
      return empty("no_current_window", `no starter has a game in Week ${staleBefore} or later`, current[0] ?? null);
    }
    if (!current.length) return empty("no_current_window", `no ${slot} on this team has a current window (a starter's current games are not for this team at ${slot})`, null);

    // Depth-chart order of every listed player at this position (lowest pos_rank first).
    const depthRank = new Map<string, number>();
    for (const r of depth.rows) {
      if ((r.pos_abb ?? "").toUpperCase() !== slot || !r.gsis_id) continue;
      const k = num(r.pos_rank);
      if (!depthRank.has(r.gsis_id) || k < depthRank.get(r.gsis_id)!) depthRank.set(r.gsis_id, k);
    }

    // Stale windows cannot lead: the leader is the most volume among current windows.
    let leader = current[0];
    let tieNote = "";
    if (current[1] && current[1].v === current[0].v) {
      const tied = current.filter((x) => x.v === current[0].v);
      const eligible = tied.filter((x) => depthRank.has(x.id)).sort((a, b) => depthRank.get(a.id)! - depthRank.get(b.id)!);
      if (!eligible.length || (eligible[1] && depthRank.get(eligible[1].id) === depthRank.get(eligible[0].id))) {
        return empty("tie", `last-${LAST_N} ${volume} tied at ${current[0].v}: ${tied.map((x) => `${x.name} (${win(x)})`).join(" and ")}; no tied player is listed on the depth chart`, current[0], tied.map((x) => x.name));
      }
      leader = eligible[0];
      tieNote = `; tied at ${leader.v} with ${tied.filter((x) => x !== leader).map((x) => `${x.name} (${win(x)})`).join(" and ")}, broken by depth-chart order`;
    }
    const excluded = ranked.filter((x) => isStale(x.weeks) && x.v >= leader.v);
    const staleNote = excluded.length ? `; not eligible (stale): ${excluded.map((x) => `${x.name} (${x.v}; ${win(x)})`).join(", ")}` : "";
    if (!identified.some((r) => r.gsis_id === leader.id)) {
      const tail = `most ${volume} among current windows = ${leader.name} (${leader.v}; ${win(leader)})${tieNote}${staleNote}`;
      if (unidentified.length) return empty("no_id_match", `${unidentified.length} starter row(s) have no gsis id; ${tail}`, leader);
      return empty("disagree", tail, leader);
    }
    const other = current.find((x) => x !== leader && x.v !== leader.v);
    const next = !tieNote && other ? `; next ${other.name} (${other.v}; ${win(other)})` : "";
    const latest = latestRow.get(leader.id);
    return {
      player: { id: leader.id, name: leader.name, position: latest?.position ?? slot },
      how: "depth_chart_and_last3",
      why: `${slot === "WR" ? `depth chart (${depth.dt}) starting WR` : `depth chart (${depth.dt}) ${slot}1`} and most ${volume} among current windows: ${leader.v} (${win(leader)})${tieNote}${next}${staleNote}`,
      window: win(leader),
      candidates: cands,
    };
  }

  function injuryFor(name: string, team: string): DemoMatchupInjury | null {
    const items = inp.snapshotItems.filter((i) => canonicalNflCode(i.team) === team && Date.parse(i.spottedAt) <= clockMs);
    const latest = (list: MatchupSnapshotItem[]) => list.sort((a, b) => Date.parse(b.spottedAt) - Date.parse(a.spottedAt))[0];
    const exact = items.filter((i) => exactKey(i.player) === exactKey(name));
    let hit = exact.length ? latest(exact) : undefined;
    if (hit) review.injuryMatch.exact++;
    else {
      const loose = items.filter((i) => nameKey(i.player) === nameKey(name));
      hit = loose.length ? latest(loose) : undefined;
      if (hit) review.injuryMatch.nameWithoutSuffix++;
      else review.injuryMatch.none++;
    }
    return hit ? { status: hit.status, statusLabel: hit.statusLabel, itemId: hit.id, spottedAt: hit.spottedAt } : null;
  }

  function buildPlayer(team: string, slot: DemoMatchupSlot, c: Extract<Choice, { player: unknown }>): { player: DemoMatchupPlayer; snapOnly: number } {
    const pos = (["QB", "RB", "WR", "TE"].includes(c.player.position) ? c.player.position : slot) as DemoMatchupPlayer["position"];
    const filter = DEMO_MATCHUP_ROLE_FILTERS[pos];
    const rows = (byPlayer.get(c.player.id) ?? []).slice().sort((a, b) => a.week - b.week);
    const log: DemoMatchupLogRow[] = rows.map((p) => {
      const volume = num(p.r[filter.volume]);
      const counted = volume >= filter.min;
      return {
        week: p.week, team: p.team, opponent: p.opponent,
        yards: num(p.r[filter.stat]), volume, counted,
        note: counted ? null : `below role filter (${volume} ${filter.volume})`,
      };
    });
    const pfr = pfrByGsis.get(c.player.id) ?? null;
    const snapRows = pfr ? snapsByPfr.get(pfr) ?? [] : [];
    const useSnaps = snapsCoverSeason && snapRows.length > 0;
    let snapOnly = 0;
    if (useSnaps) {
      const statWeeks = new Set(log.map((l) => l.week));
      for (const s of snapRows) {
        if (num(s.offense_snaps) <= 0 || statWeeks.has(num(s.week))) continue;
        statWeeks.add(num(s.week));
        snapOnly++;
        log.push({
          week: num(s.week), team: canonicalNflCode(s.team), opponent: canonicalNflCode(s.opponent),
          yards: 0, volume: 0, counted: false,
          note: `played (${num(s.offense_snaps)} offensive snaps), no recorded stats; below role filter`,
        });
      }
      log.sort((a, b) => a.week - b.week);
    }
    const denominator = useSnaps ? "games_with_snaps" : "games_with_recorded_stats";
    review.denominators[denominator]++;
    return {
      snapOnly,
      player: {
        slot, name: c.player.name, position: pos, playerId: c.player.id, team, chosenBy: c.how,
        stat: filter.stat, roleFilter: filter, denominator, log,
        n: log.filter((l) => l.counted).length,
        injury: injuryFor(c.player.name, team),
      },
    };
  }

  function allowed(defense: string): DemoMatchupAllowed | null {
    const rows = teamRows.filter((r) => canonicalNflCode(r.opponent_team) === defense);
    if (!rows.length) return null;
    const n = rows.length;
    const gross = rows.reduce((a, r) => a + num(r.passing_yards), 0);
    const sackKnown = rows.some((r) => r.sack_yards_lost != null);
    const sack = rows.reduce((a, r) => a + Math.abs(num(r.sack_yards_lost)), 0);
    const grossPg = r1(gross / n);
    const netPg = sackKnown ? r1((gross - sack) / n) : null;
    const label = netPg !== null && netPg === grossPg ? "net" : "gross";
    if (netPg === null) review.opponentPassLabel.netUnknown++;
    else review.opponentPassLabel[label]++;
    return {
      team: defense, n,
      passYardsPerGameGross: grossPg,
      passYardsPerGameNet: netPg,
      passYardsLabel: label,
      rushYardsPerGame: r1(rows.reduce((a, r) => a + num(r.rushing_yards), 0) / n),
    };
  }

  const games: DemoMatchupGame[] = inp.games.map((g) => {
    const side = (team: string, opponent: string): DemoMatchupSide => {
      const out: DemoMatchupSide = { team, opponent, players: [], emptySlots: [], opponentAllowed: allowed(opponent) };
      const reviewSlots: MatchupReviewSlot[] = [];
      for (const slot of MATCHUP_SLOTS) {
        const c = choose(team, slot);
        if ("empty" in c) {
          out.emptySlots.push({ slot, code: c.code, reason: c.empty });
          review.emptySlots.push({ team, slot, code: c.code, reason: c.empty, tie: c.tie ?? null, starters: c.starters ?? [], leader: c.leader ?? null });
          reviewSlots.push({ slot, chosen: null, why: c.empty, n: null, denominator: null, snapOnlyRows: 0, code: c.code, tie: c.tie ?? null, window: null, candidates: c.candidates ?? [] });
          continue;
        }
        const { player, snapOnly } = buildPlayer(team, slot, c);
        out.players.push(player);
        reviewSlots.push({ slot, chosen: player.name, why: c.why, n: player.n, denominator: player.denominator, snapOnlyRows: snapOnly, code: null, tie: null, window: c.window, candidates: c.candidates ?? [] });
        const teamsPlayed = [...new Set(player.log.map((l) => l.team).filter((t): t is string => !!t))];
        if (teamsPlayed.length > 1) review.multiTeam.push({ name: player.name, team, teams: teamsPlayed });
      }
      review.teams.push({ team, gameId: g.id, slots: reviewSlots });
      return out;
    };
    const lr = inp.lines.get(g.id) ?? { line: null, missing: "no stored odds rows for this game", inPlayExcluded: 0 };
    review.inPlayRowsExcluded += lr.inPlayExcluded;
    if (lr.missing) review.lineMissing.push({ gameId: g.id, reason: lr.missing });
    for (const part of ["spread", "total"] as const) {
      const p = lr.line?.[part];
      if (p?.afterClock) review.linesAfterClock.push({ gameId: g.id, part, storedAt: p.storedAt });
    }
    return {
      gameId: g.id, home: g.home, away: g.away, kickoff: g.kickoff,
      line: lr.line, lineMissing: lr.missing,
      sides: [side(g.away, g.home), side(g.home, g.away)],
    };
  });

  review.overridesUnused = inp.overrides.filter((o) => !usedOverrides.has(o));
  const included = [...new Set(inp.games.flatMap((g) => [g.home, g.away]))].sort();
  review.coverage = {
    teamsIncluded: included,
    teamsOnBye: Object.keys(NFL_TEAM_NAMES).filter((t) => !included.includes(t)).sort(),
    slotsExpected: included.length * MATCHUP_SLOTS.length,
    slotsFilled: games.reduce((a, g) => a + g.sides.reduce((b, s) => b + s.players.length, 0), 0),
    slotsEmpty: review.emptySlots.length,
  };
  const win = inp.weekWindow ? { start: Date.parse(inp.weekWindow.start), end: Date.parse(inp.weekWindow.end) } : null;
  review.depthCharts = included.map((team) => {
    const d = depthByTeam.get(team);
    const ms = d ? dtMs(d.dt) : NaN;
    const g = inp.games.find((x) => x.home === team || x.away === team)!;
    const kickoff = inp.kickoffBounds?.get(g.id) ?? g.kickoff;
    return {
      team, dt: d?.dt ?? null, inWeekWindow: d && win ? ms >= win.start && ms < win.end : null,
      gameId: g.id, kickoff, afterKickoff: d ? ms > Date.parse(kickoff) : null,
      cutoff: new Date(teamCutoff.get(team) ?? clockMs).toISOString(),
    };
  });

  return {
    file: {
      version: DEMO_MATCHUP_VERSION, league: "NFL", season: inp.season, week: inp.week, throughWeek,
      clock: inp.clock, generatedAt: inp.generatedAt,
      roleFilters: DEMO_MATCHUP_ROLE_FILTERS, attribution: DEMO_MATCHUP_ATTRIBUTION, games,
    },
    review,
  };
}

/** Validates an overrides file's parsed JSON: an array of {team, slot, player}. */
export function parseOverrides(raw: unknown): { overrides: MatchupOverride[]; errors: string[] } {
  const errors: string[] = [];
  const overrides: MatchupOverride[] = [];
  if (!Array.isArray(raw)) return { overrides, errors: ["overrides file must be a JSON array of {team, slot, player}"] };
  raw.forEach((o: any, i) => {
    const team = canonicalNflCode(o?.team);
    const slot = typeof o?.slot === "string" ? o.slot.toUpperCase() : "";
    if (!team) errors.push(`entry ${i}: unknown team ${JSON.stringify(o?.team)}`);
    else if (!MATCHUP_SLOTS.includes(slot as DemoMatchupSlot)) errors.push(`entry ${i}: slot must be QB, RB or WR`);
    else if (typeof o?.player !== "string" || !o.player.trim()) errors.push(`entry ${i}: player missing`);
    else if (overrides.some((x) => x.team === team && x.slot === slot)) errors.push(`entry ${i}: second override for ${team} ${slot}`);
    else overrides.push({ team, slot: slot as DemoMatchupSlot, player: o.player.trim() });
  });
  return { overrides, errors };
}
