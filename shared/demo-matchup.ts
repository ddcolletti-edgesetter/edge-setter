/**
 * Replay demo "Matchup" data: one file per week, precomputed by
 * server/scripts/export-demo-matchup.ts and written to the persistent disk
 * (/var/data/demo/nfl-demo-matchup-weekN.json). Never committed: it holds
 * third-party stats (nflverse, CC BY 4.0) and stored odds rows.
 *
 * Facts only. Every number is a count or a sum of past games (through
 * throughWeek); nothing in this file looks forward.
 */

export const DEMO_MATCHUP_VERSION = 1 as const;

export type DemoMatchupSlot = "QB" | "RB" | "WR";

/** The stat each slot's game log carries. */
export type DemoMatchupStat = "passing_yards" | "rushing_yards" | "receiving_yards";

/** The volume a game needs before it counts in n. */
export type DemoMatchupVolume = "attempts" | "carries" | "targets";

export interface DemoMatchupRoleFilter {
  stat: DemoMatchupStat;
  /** "Passing yards" */
  statLabel: string;
  volume: DemoMatchupVolume;
  /** A game counts only with volume >= min. */
  min: number;
  /** Printed on the card: "Games with at least 10 pass attempts". */
  label: string;
}

/**
 * Keyed by the player's own position (QB, RB, WR, TE), not the slot: an
 * override can put a TE in the WR slot and the TE filter then applies.
 */
export type DemoMatchupRoleFilters = Record<"QB" | "RB" | "WR" | "TE", DemoMatchupRoleFilter>;

export interface DemoMatchupLogRow {
  week: number;
  /** Team the player played for that week (canonical code). null when only a snap row exists and it names no team. */
  team: string | null;
  opponent: string | null;
  /** The slot's stat (yards). 0 for a game with snaps and no recorded stat row. */
  yards: number;
  /** The role filter's volume (attempts / carries / targets). */
  volume: number;
  /** true = counts in n (role filter met). */
  counted: boolean;
  /** Why a row is not counted, or where it came from. */
  note: string | null;
}

/**
 * games_with_snaps: Pro Football Reference snap counts were joined, so games
 * the player played with no recorded stat are in the log (never counted: zero
 * volume cannot meet the role filter).
 * games_with_recorded_stats: no snap join for this player; the log holds only
 * games with a stat row, and the card says "games with recorded stats".
 */
export type DemoMatchupDenominator = "games_with_snaps" | "games_with_recorded_stats";

export interface DemoMatchupInjury {
  /** Fan-facing status from the Week snapshot ("Questionable"). */
  statusLabel: string;
  status: string;
  /** Snapshot item the status comes from. */
  itemId: string;
  spottedAt: string;
}

export interface DemoMatchupPlayer {
  slot: DemoMatchupSlot;
  name: string;
  /** Position used for the role filter (QB/RB/WR/TE). */
  position: "QB" | "RB" | "WR" | "TE";
  /** nflverse gsis id. */
  playerId: string;
  team: string;
  /** "depth_chart": the team's depth-chart starter (QB1, RB1, WR1). "override": the overrides file. */
  chosenBy: "depth_chart" | "override";
  stat: DemoMatchupStat;
  roleFilter: DemoMatchupRoleFilter;
  denominator: DemoMatchupDenominator;
  /** Weeks 1..throughWeek, oldest first; every game found, counted or not. */
  log: DemoMatchupLogRow[];
  /** Counted games. */
  n: number;
  /** null = none on record in the Week snapshot as of its clock. */
  injury: DemoMatchupInjury | null;
}

export interface DemoMatchupEmptySlot {
  slot: DemoMatchupSlot;
  /** not_in_depth_chart | no_id_match (see build-matchup.ts). */
  code: string;
  reason: string;
}

export interface DemoMatchupAllowed {
  /** Team whose defense these numbers describe. */
  team: string;
  /** Games through throughWeek. */
  n: number;
  /** Opponents' passing yards per game, gross (sack yards not taken off). */
  passYardsPerGameGross: number | null;
  /** Gross minus opponents' sack yards lost; ESPN's net figure. null when sack yards were not in the file. */
  passYardsPerGameNet: number | null;
  /** "gross" when gross and net differ (or net is unknown); "net" when equal. */
  passYardsLabel: "gross" | "net";
  rushYardsPerGame: number | null;
}

export interface DemoMatchupSide {
  team: string;
  opponent: string;
  players: DemoMatchupPlayer[];
  emptySlots: DemoMatchupEmptySlot[];
  /** The opponent's defense: what it allowed through throughWeek. */
  opponentAllowed: DemoMatchupAllowed | null;
}

export interface DemoMatchupLinePart {
  /** Spread: from the home team's side as stored (home -4.5 = home gives 4.5). Total: the number. */
  line: number;
  /** odds_snapshots.sportsbook */
  sportsbook: string;
  /** odds_snapshots.market_source */
  marketSource: string;
  /** odds_snapshots.snapshot_at: the stored time. */
  storedAt: string;
  /** true = stored after the demo clock (still before kickoff). */
  afterClock: boolean;
}

export interface DemoMatchupLine {
  /** Home team code the spread is stored against. */
  spreadTeam: string | null;
  spread: DemoMatchupLinePart | null;
  total: DemoMatchupLinePart | null;
  /** The kickoff every stored time was compared against (earliest of the stored and nflverse kickoffs). */
  kickoffBound: string;
}

export interface DemoMatchupGame {
  /** Same id as the Week snapshot's game. */
  gameId: string;
  home: string;
  away: string;
  kickoff: string;
  /** null = no stored spread or total before kickoff; see lineMissing. */
  line: DemoMatchupLine | null;
  lineMissing: string | null;
  sides: [DemoMatchupSide, DemoMatchupSide];
}

export interface DemoMatchupFile {
  version: typeof DEMO_MATCHUP_VERSION;
  league: "NFL";
  season: number;
  week: number;
  /** Only games in weeks 1..throughWeek are used. */
  throughWeek: number;
  /** The Week snapshot's clock (injury flags as of this time). */
  clock: string;
  generatedAt: string;
  roleFilters: DemoMatchupRoleFilters;
  attribution: string;
  games: DemoMatchupGame[];
}

export const DEMO_MATCHUP_ATTRIBUTION = "Stats: nflverse (CC BY 4.0). Snap counts: Pro Football Reference.";

export const DEMO_MATCHUP_ROLE_FILTERS: DemoMatchupRoleFilters = {
  QB: { stat: "passing_yards", statLabel: "Passing yards", volume: "attempts", min: 10, label: "Games with at least 10 pass attempts" },
  RB: { stat: "rushing_yards", statLabel: "Rushing yards", volume: "carries", min: 5, label: "Games with at least 5 carries" },
  WR: { stat: "receiving_yards", statLabel: "Receiving yards", volume: "targets", min: 3, label: "Games with at least 3 targets" },
  TE: { stat: "receiving_yards", statLabel: "Receiving yards", volume: "targets", min: 3, label: "Games with at least 3 targets" },
};
