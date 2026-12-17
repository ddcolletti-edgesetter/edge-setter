/**
 * Replay demo snapshot: one completed NFL week, frozen at a fixed clock.
 *
 * Written by server/scripts/export-demo-snapshot.ts to the persistent disk
 * (/var/data/demo/…), read by server/demo/routes.ts. Never committed: it is
 * built from third-party news. It holds NO third-party text — no tweet text,
 * no RSS headline or description. Every summary is our own short phrase built
 * from a status word and a body-part tag, plus a link out to the original.
 *
 * Timestamps are copied from stored rows unchanged:
 *   postedAt  = payload.published_at as the source stored it (X/RSS only)
 *   spottedAt = raw_events.received_at, when our ingest stored the row
 * ESPN injury-list rows have no publish time, so they carry spottedAt only and
 * print "Seen".
 */

import type { DemoStoryCard } from "./demo-story";

export const DEMO_SNAPSHOT_VERSION = 1 as const;

/**
 * Fan-facing source types. No reliability score exists yet.
 *
 * "wire" is the stored key for every national, not team-scoped source (it is
 * in snapshots already written). It is NOT printed as "Wire": only a real wire
 * service (AP, Reuters, AFP) is called that. Print with demoSourceTypeLabel.
 */
export type DemoSourceType = "team_official" | "wire" | "espn_structured" | "local";

export const DEMO_SOURCE_TYPE_LABEL: Record<DemoSourceType, string> = {
  team_official: "Team official",
  wire: "News site",
  espn_structured: "ESPN structured",
  local: "Local",
};

/** A real wire service, by name. */
const REAL_WIRE = /\b(?:AP|Associated Press|Reuters|AFP|Agence France-Presse)\b/i;

/**
 * The type label printed for a source. National "wire"-keyed sources: an X
 * account is a "National reporter", a site (RotoWire, ESPN's news feed …) a
 * "News site"; "Wire" only for AP, Reuters or AFP.
 */
export function demoSourceTypeLabel(source: { type: DemoSourceType; name: string; handle: string | null }): string {
  if (source.type !== "wire") return DEMO_SOURCE_TYPE_LABEL[source.type];
  if (REAL_WIRE.test(source.name)) return "Wire";
  return source.handle ? "National reporter" : "News site";
}

/**
 * Home feed tier, strongest first:
 *   0  a real posted time (X/RSS "Reported") or 2+ sources ("N sources")
 *   1  Official
 *   2  X/RSS with no posted time
 *   3  ESPN-only "Seen" rows (the separate "Also seen on ESPN's injury list" list)
 */
export function demoFeedTier(item: { lifecycle: DemoLifecycle | null; postedAt: string | null; kind: DemoItemKind }): 0 | 1 | 2 | 3 {
  if (item.lifecycle === "Official") return 1;
  if (item.lifecycle === "Sources") return 0;
  if (item.kind === "espn" || item.lifecycle == null) return 3;
  return item.postedAt ? 0 : 2;
}

/**
 * Chip on one status row.
 *   Official  the row's own source is a team/league official source (ESPN never)
 *   Sources   sources from two or more distinct organizations gave this player
 *             this status by the row's spotted time (demoOrgKey: same known
 *             organization = one; unknown organization = each source on its
 *             own). Printed as "N sources", NOT "Corroborated": nothing tests
 *             whether they are independent — a beat writer relaying an insider
 *             from another outlet still counts as two.
 *   Reported  one X or RSS source, or several all from one organization
 *   null      a lone ESPN injury-list row: it prints "Seen" only
 * "Verified", "Strong" and "Corroborated" are never produced.
 */
export type DemoLifecycle = "Reported" | "Sources" | "Official";

/** The chip's text. */
export function demoChipLabel(item: { lifecycle: DemoLifecycle | null; statusSourceCount: number }): string | null {
  if (item.lifecycle === "Sources") return `${item.statusSourceCount} sources`;
  return item.lifecycle;
}

const orgNorm = (v: string): string => v.trim().replace(/\s+/g, " ").toLowerCase();

/** Same organization: both known and equal (case and spacing ignored). Unknown never matches. */
export function demoSameOrg(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a?.trim() || !b?.trim()) return false;
  return orgNorm(a) === orgNorm(b);
}

/**
 * What "N sources" counts: the organization when we know it (a reporter's X
 * account and his employer's feed are one), else the source itself (unknown
 * organizations are never merged). ESPN's injury list has no organization, so
 * it always counts on its own.
 */
export function demoOrgKey(source: { id: string; org?: string | null }): string {
  return source.org?.trim() ? `org:${orgNorm(source.org)}` : `source:${source.id}`;
}

export type DemoItemKind = "espn" | "x" | "rss";

export interface DemoTeam {
  code: string;
  name: string;
}

export interface DemoGame {
  id: string;
  home: DemoTeam;
  away: DemoTeam;
  /** Stored game_time, unchanged. */
  kickoff: string;
  /** Status rows for either team at or before the clock. */
  statusChangeCount: number;
}

export interface DemoSource {
  id: string;
  name: string;
  /** X handle without "@", when the source is an X account. */
  handle: string | null;
  type: DemoSourceType;
  /**
   * The organization the source belongs to, when we know it: an X account's
   * outlet from our source list ("ESPN"), a feed's publisher ("ESPN" for ESPN's
   * news feed; none for its injury list). null or missing = unknown; two sources are
   * only ever treated as one organization when both are known and equal.
   * Missing in snapshots written before the review fixes.
   */
  org?: string | null;
  /** Status rows from this source in the snapshot. */
  storyCount: number;
}

export interface DemoItem {
  id: string;
  kind: DemoItemKind;
  playerId: string;
  player: string;
  team: string;
  /** Canonical status key, e.g. "out", "questionable". */
  status: string;
  /** Fan-facing status, e.g. "Questionable". */
  statusLabel: string;
  /** Our own short summary. Never source text. */
  summary: string;
  sourceId: string;
  /** Source publish time as stored. null for ESPN rows. */
  postedAt: string | null;
  /** When our ingest stored the row. */
  spottedAt: string;
  /** Link to the original post or article. null for ESPN rows. */
  link: string | null;
  /**
   * X handles (no "@") the stored post or headline credits in so many words:
   * "as @x reported", "per @x", "via @x", "h/t @x", "according to @x". Copied
   * verbatim, first appearance first. Never inferred from a name. Missing in
   * snapshots written before the review fixes; empty or missing = none.
   */
  credits?: string[];
  lifecycle: DemoLifecycle | null;
  /**
   * Distinct organizations (demoOrgKey: unknown organization = the source on its
   * own) that gave this player this status by spottedAt, this row included.
   */
  statusSourceCount: number;
  /** Distinct sources with any status row on this player by spottedAt. */
  playerSourceCount: number;
}

export interface DemoPlayer {
  id: string;
  name: string;
  team: string;
  latestItemId: string;
  itemCount: number;
}

export interface DemoSnapshot {
  version: typeof DEMO_SNAPSHOT_VERSION;
  league: "NFL";
  week: number;
  /** Replay week window [start, end). */
  windowStart: string;
  windowEnd: string;
  /** The demo's fixed "now". Nothing after it is in the file. */
  clock: string;
  generatedAt: string;
  teams: DemoTeam[];
  games: DemoGame[];
  sources: DemoSource[];
  players: DemoPlayer[];
  /** Newest spottedAt first. */
  items: DemoItem[];
}

/** A status row with its source attached, as the first screen prints it. */
export interface DemoHomeRow extends DemoItem {
  source: Omit<DemoSource, "storyCount">;
}

/** GET /api/demo/home */
export interface DemoHomeResponse {
  week: number;
  windowStart: string;
  windowEnd: string;
  clock: string;
  games: DemoGame[];
  /**
   * The larger lead story card: most distinct organizations, then the longest timeline
   * (pickLeadCard in shared/demo-story.ts). Never an ESPN-only card. null when
   * every player is ESPN-only.
   */
  lead: DemoStoryCard | null;
  /**
   * The other story cards, strongest first (storyStrength: tier, most sources,
   * newest), at most DEMO_CARD_LIMIT (server/demo/routes.ts). No ESPN-only cards.
   */
  cards: DemoStoryCard[];
  /**
   * Players seen only on ESPN's injury list: each one's newest row, newest
   * first, at most DEMO_LATEST_LIMIT.
   */
  espnSeen: DemoHomeRow[];
  /** Small index for the search box: every player and team in the snapshot. */
  search: {
    players: Array<{ id: string; name: string; team: string }>;
    teams: DemoTeam[];
  };
  /**
   * Codes of the teams with at least one row in the snapshot (the same rows the
   * team pages list). The picker labels every other team "no changes this week".
   */
  teamsWithChanges: string[];
}

/** Snapshot header every page needs for the banner. */
export interface DemoMeta {
  week: number;
  windowStart: string;
  windowEnd: string;
  clock: string;
}

/** One player's newest row plus how many rows they have. */
export interface DemoPlayerLine {
  playerId: string;
  player: string;
  team: string;
  latest: DemoHomeRow;
  changeCount: number;
}

/** GET /api/demo/players/:id */
export interface DemoPlayerView extends DemoMeta {
  player: { id: string; name: string; team: DemoTeam };
  /** The player's story card. Its timeline is oldest first. */
  card: DemoStoryCard;
  game: DemoGame | null;
  latest: DemoHomeRow;
  /** Newest first. */
  timeline: DemoHomeRow[];
  /**
   * Distinct organizations across every row on the player this week (demoOrgKey,
   * the chip's rule: same known organization = one, unknown = each source on its
   * own). "Every report this week (N rows, M sources)".
   */
  sourceCount: number;
}

/** GET /api/demo/games */
export interface DemoGamesIndex extends DemoMeta {
  games: DemoGame[];
}

/** GET /api/demo/games/:id */
export interface DemoGameView extends DemoMeta {
  game: DemoGame;
  /** Away team first, then home. cards: one per player, strongest first. */
  sides: Array<{ team: DemoTeam; players: DemoPlayerLine[]; rows: DemoHomeRow[]; cards: DemoStoryCard[] }>;
}

/** GET /api/demo/teams */
export interface DemoTeamsIndex extends DemoMeta {
  teams: Array<DemoTeam & { changeCount: number; gameId: string | null }>;
}

/** GET /api/demo/teams/:code */
export interface DemoTeamView extends DemoMeta {
  team: DemoTeam;
  game: DemoGame | null;
  players: DemoPlayerLine[];
  /** Newest first. */
  rows: DemoHomeRow[];
  /** One story card per player, strongest first, each with its full timeline. */
  cards: DemoStoryCard[];
}

/** GET /api/demo/sources */
export interface DemoSourcesIndex extends DemoMeta {
  sources: DemoSource[];
}

/** GET /api/demo/sources/:id */
export interface DemoSourceView extends DemoMeta {
  source: DemoSource;
  /** Newest first. */
  rows: DemoHomeRow[];
}

/** NFL team names by the codes games and ESPN rows use. */
export const NFL_TEAM_NAMES: Record<string, string> = {
  ARI: "Arizona Cardinals", ATL: "Atlanta Falcons", BAL: "Baltimore Ravens", BUF: "Buffalo Bills",
  CAR: "Carolina Panthers", CHI: "Chicago Bears", CIN: "Cincinnati Bengals", CLE: "Cleveland Browns",
  DAL: "Dallas Cowboys", DEN: "Denver Broncos", DET: "Detroit Lions", GB: "Green Bay Packers",
  HOU: "Houston Texans", IND: "Indianapolis Colts", JAX: "Jacksonville Jaguars", KC: "Kansas City Chiefs",
  LAC: "Los Angeles Chargers", LAR: "Los Angeles Rams", LV: "Las Vegas Raiders", MIA: "Miami Dolphins",
  MIN: "Minnesota Vikings", NE: "New England Patriots", NO: "New Orleans Saints", NYG: "New York Giants",
  NYJ: "New York Jets", PHI: "Philadelphia Eagles", PIT: "Pittsburgh Steelers", SEA: "Seattle Seahawks",
  SF: "San Francisco 49ers", TB: "Tampa Bay Buccaneers", TEN: "Tennessee Titans", WSH: "Washington Commanders",
};

/** Codes some feeds use for the same team. */
const NFL_CODE_ALIASES: Record<string, string> = { WAS: "WSH", JAC: "JAX", LA: "LAR", LVR: "LV", OAK: "LV", SD: "LAC", STL: "LAR" };

/** One code per NFL team, or null when the input is not an NFL team code. */
export function canonicalNflCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const c = code.trim().toUpperCase();
  const canon = NFL_CODE_ALIASES[c] ?? c;
  return NFL_TEAM_NAMES[canon] ? canon : null;
}

/** U+0300..U+036F, built from char codes so no editor turns the escape into literal marks. */
const COMBINING_MARKS = new RegExp(`[${String.fromCharCode(0x300)}-${String.fromCharCode(0x36f)}]`, "g");

/** URL-safe id for a player: name + team. */
export function demoPlayerId(name: string, team: string): string {
  const slug = name.toLowerCase().normalize("NFKD").replace(COMBINING_MARKS, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${slug}-${team.toLowerCase()}`;
}
