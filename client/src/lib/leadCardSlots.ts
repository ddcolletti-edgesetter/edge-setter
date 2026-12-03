/**
 * The homepage lead card's content, slot by slot, per the approved build spec
 * ("EdgeSetter lead story card: build spec", Slots and Facts sections).
 *
 * The card has exactly these parts and nothing else:
 *
 *   Kicker   league tag, ONE state chip, age
 *   Matchup  crest and name per team, then game time
 *   Headline from the headline template
 *   Sentence never shown (stored subtitles restate the line move)
 *   Facts    up to 3, fixed order: Status, Line or Total, Reports
 *   Button   "Open story"
 *
 * Everything here is built from stored fields. Nothing is filled with a
 * generic sentence: a fact with no data is dropped, never padded.
 */
import type { GamesTableRow, IntelligenceSituation } from "./intelligenceSituationsApi";
import { opponentFromMatchup } from "./signalsApi";
import { indexStoryGames, resolveStoryGame, type StoryGameRow } from "./boardStoryGame";
import type { BoardSituation } from "./boardSituations";
import { HOMEPAGE_LEAD_FRESH_HOURS, homepageLeadAgeHours } from "./leadRanker";
import { badgeableInjuryDesignation, designationAttribution } from "./injuryDesignation";
import { designationSourceBacksVerified, isOfficialInjuryDesignationSource } from "@shared/injury-designation-source";
import { evidenceVerificationLabel, liveSignalDistinctSources } from "./reportCount";

/** At or over this, the card is in the stale state: gray "Reported" chip plus an "N hours old" age chip. */
export const LEAD_STALE_AFTER_HOURS = HOMEPAGE_LEAD_FRESH_HOURS;

/**
 * Rule 1's official-source flag: true only when the story's designation was
 * stored from an official league feed's structured field
 * (live_signals.injury_designation_source, #114, checked against the shared
 * allowlist: ESPN NFL, ESPN NBA, balldontlie NBA, MLB StatsAPI). Every other
 * story, including ESPN CFB, a text story and any row written before the
 * column existed (NULL), stays false: certainty words banned, "Report:" prefix.
 *
 * VISIBLE COPY CHANGE: with this true, an official story's lead headline is
 * printed as stored and may say "out", "confirmed" or "ruled out". From ESPN
 * or balldontlie it is printed as the feed's ("ESPN: ..."), because neither
 * backs "Verified" (designationAttribution, 2026-12-03).
 */
export function officialSourceFlag(situation: IntelligenceSituation): boolean {
  return isOfficialInjuryDesignationSource(situation.raw.injury_designation_source);
}

/**
 * Whether the story's designation source may back "Verified" by itself. Not the
 * same as {@link officialSourceFlag}: ESPN's designation is structured (so the
 * badge and headline rule 1 still trust it) but is not an official source for
 * the word "Verified" (DECIDED 2026-12-03, designationSourceBacksVerified).
 */
export function verifiedOfficialSourceFlag(situation: IntelligenceSituation): boolean {
  return designationSourceBacksVerified(situation.raw.injury_designation_source);
}

const CERTAINTY_WORDS = /\b(confirmed|out|will miss|ruled out)\b/i;

/**
 * Headline rule 1: "confirmed", "out", "will miss" or "ruled out" (whole
 * words, any case) only when the official-source flag is true. Otherwise those
 * words are banned and the headline is prefixed "Report:". A line we observed
 * ourselves takes no prefix. Player stories use the spec's unofficial-report
 * template: "Report: {player}'s availability is in question".
 */
export function ruleOneHeadline(situation: IntelligenceSituation, headline: string): string {
  if (situation.raw.signal_type === "line_move") return headline;
  if (officialSourceFlag(situation)) {
    // ESPN / balldontlie: the "out" stays, said as the feed's (2026-12-03).
    const by = designationAttribution(situation.raw.injury_designation_source);
    return by && !headline.startsWith(`${by}:`) ? `${by}: ${headline}` : headline;
  }
  const player = String(situation.raw.player ?? situation.subject?.player ?? "").trim();
  if (player) return `Report: ${possessive(player)} availability is in question`;
  const body = headline.replace(/^report:\s*/i, "");
  if (!CERTAINTY_WORDS.test(body)) return `Report: ${body}`;
  const team = String(situation.raw.team ?? "").trim();
  return team ? `Report: ${team} availability is in question` : "Report: availability is in question";
}

/**
 * True when printing this headline as-is would break rule 1: a certainty word
 * ("confirmed", "out", "will miss", "ruled out") without the official-source
 * flag. A line move is exempt, as in ruleOneHeadline.
 */
export function headlineBreaksRuleOne(situation: IntelligenceSituation, headline: string): boolean {
  if (situation.raw.signal_type === "line_move") return false;
  return !officialSourceFlag(situation) && CERTAINTY_WORDS.test(headline);
}

function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

const KICKOFF_TIME_LEAGUES = new Set(["NFL", "NBA"]);

export type LeadCardTeam = { abbr: string; name: string };

export type LeadCardFact = { label: "Status" | "Line" | "Total" | "Reports" | "Books"; value: string; sub?: string };

export type LeadCardSlots = {
  kicker: {
    league: string;
    /**
     * The evidence state (Verified / Reported, see evidenceVerificationLabel).
     * Always "Reported" when stale: a 6–24h story leads only when nothing
     * fresher is eligible, and its status may have moved since.
     */
    chip: string;
    stale: boolean;
    /** "12m ago" when fresh; "N hours old" when stale (rendered as a gray chip). */
    age: string | null;
  };
  matchup: { teams: LeadCardTeam[]; time: string | null } | null;
  headline: string;
  facts: LeadCardFact[];
  button: { label: "Open story"; href: string };
  /**
   * Said only when it is true: an availability story whose card has no Status
   * fact, because its designation did not come from an official injury feed.
   * Null otherwise. (Replaces an "Interim display" line that printed on every
   * lead, including under a Status: OUT, with a ticket number in it.)
   */
  note: string | null;
};

export const LEAD_NO_OFFICIAL_STATUS_NOTE = "Status not shown: no official injury report yet.";

/**
 * @param options.boardTitle The story's title as its league board prints it on
 *   its own lead card (homepageBoardLeads.boardLeadTitle). The homepage hero is
 *   a board lead, so it prints the board's words; headline rule 1 applies only
 *   when no board title is given.
 */
export function buildLeadCardSlots(
  situation: IntelligenceSituation,
  headline: string,
  gamesTable: readonly GamesTableRow[],
  now: number = Date.now(),
  options: { boardTitle?: string } = {},
): LeadCardSlots {
  const raw = situation.raw;
  const ageHours = homepageLeadAgeHours(situation, now);
  const stale = !Number.isFinite(ageHours) || ageHours >= LEAD_STALE_AFTER_HOURS;
  const game = resolveGame(situation, gamesTable);

  const facts = factsFor(situation, game);
  const isAvailability = raw.signal_type !== "line_move"
    && (raw.signal_type === "injury_update" || Boolean(String(raw.injury_designation ?? "").trim()));
  return {
    kicker: {
      league: situation.league,
      // The evidence state, not the board's escalation tier: a one-report NFL
      // injury led the homepage under "Breaking" (prod, 2026-12-02). Same
      // derivation as the board lead's Verification state (#151 item 3).
      chip: stale ? "Reported" : evidenceVerificationLabel(liveSignalDistinctSources(raw), verifiedOfficialSourceFlag(situation)),
      stale,
      age: stale ? staleAgeLabel(ageHours) : ageLabel(ageHours),
    },
    matchup: matchupFor(situation, game),
    headline: options.boardTitle || ruleOneHeadline(situation, headline),
    facts,
    button: { label: "Open story", href: `/${situation.league.toLowerCase()}` },
    note: isAvailability && !facts.some((fact) => fact.label === "Status") ? LEAD_NO_OFFICIAL_STATUS_NOTE : null,
  };
}

function staleAgeLabel(ageHours: number): string {
  if (!Number.isFinite(ageHours)) return "Age unknown";
  const h = Math.floor(ageHours);
  return `${h} ${h === 1 ? "hour" : "hours"} old`;
}

function ageLabel(ageHours: number): string {
  const minutes = Math.max(0, Math.round(ageHours * 60));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

/**
 * When the story's game starts (ms), by the same placement the card's Matchup
 * slot uses; null when no game is placed or its time does not parse.
 */
export function leadStoryGameStartMs(situation: IntelligenceSituation, gamesTable: readonly GamesTableRow[]): number | null {
  const game = resolveGame(situation, gamesTable) as GameRow | null;
  const value = game?.game_time ?? game?.gameDate;
  if (!value) return null;
  const ms = (value instanceof Date ? value : new Date(value)).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function resolveGame(situation: IntelligenceSituation, gamesTable: readonly GamesTableRow[]): StoryGameRow | null {
  const raw = situation.raw;
  const league = situation.league;
  const table = gamesTable.filter((row) => String(row.league ?? "").toUpperCase() === league) as StoryGameRow[];
  const probe = {
    id: situation.id,
    kind: "signal",
    league,
    title: situation.headline,
    team: raw.team ?? undefined,
    opponent: opponentFromMatchup(raw.matchup, raw.team),
    signal: { gameId: raw.game_id ?? undefined, isoTimestamp: raw.signal_time ?? raw.created_at },
  } as BoardSituation;
  return resolveStoryGame(probe, indexStoryGames(table))?.game ?? null;
}

type GameRow = StoryGameRow & {
  away_team_name?: string | null;
  home_team_name?: string | null;
  spread_line?: number | null;
  spread_team?: string | null;
  total_line?: number | null;
};

function matchupFor(situation: IntelligenceSituation, game: StoryGameRow | null): LeadCardSlots["matchup"] {
  if (game) {
    const g = game as GameRow;
    const teams = [
      team(g.away_team ?? g.awayTeam, g.away_team_name ?? g.awayTeamName),
      team(g.home_team ?? g.homeTeam, g.home_team_name ?? g.homeTeamName),
    ].filter((t): t is LeadCardTeam => Boolean(t));
    return teams.length ? { teams, time: gameTime(situation.league, g.game_time ?? g.gameDate) } : null;
  }
  // No game placed (e.g. a CFB story naming one team): show the one team, no "vs".
  const lone = team(situation.raw.team, null);
  return lone ? { teams: [lone], time: null } : null;
}

function team(abbr?: string | null, name?: string | null): LeadCardTeam | null {
  const code = String(abbr ?? "").trim();
  if (!code || code === "—" || code.toUpperCase() === "TBD") return null;
  return { abbr: code, name: String(name ?? "").trim() || code };
}

/** NFL/NBA: kickoff in the viewer's zone with its abbreviation. Others: date only. */
function gameTime(league: string, value?: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  if (KICKOFF_TIME_LEAGUES.has(league)) {
    return date.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  }
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function factsFor(situation: IntelligenceSituation, game: StoryGameRow | null): LeadCardFact[] {
  const raw = situation.raw;
  const facts: LeadCardFact[] = [];
  const isLineMove = raw.signal_type === "line_move";

  // Status: only a structured status from an official injury report (spec:
  // Status source), i.e. when the official-source flag is true. Otherwise
  // Status is dropped and the unofficial-report row of the spec's story-type
  // table shows Line and Reports only. The badge gate also applies the prose
  // contradiction check.
  const status = isLineMove || !officialSourceFlag(situation) ? undefined : badgeableInjuryDesignation(
    raw.injury_designation,
    `${situation.headline} ${situation.currentRead ?? ""} ${raw.body ?? ""}`,
    raw.injury_designation_source,
  );
  if (status) facts.push({ label: "Status", value: status, sub: designationAttribution(raw.injury_designation_source) ?? "Injury report" });

  // Line: the game's current spread. Dropped on a line move, whose headline
  // already prints the numbers (spec: a fact appears once). No sub-line: the
  // verified-opener flag is not available to the homepage.
  if (!isLineMove && game) {
    const g = game as GameRow;
    if (typeof g.spread_line === "number" && g.spread_team) {
      facts.push({ label: "Line", value: `${g.spread_team} ${signedLine(g.spread_line)}` });
    }
  }

  // Reports: count and source names. Sportsbooks are "Books": a line move
  // keeps source_count, the books quoted, labelled as books. Anything else
  // prints the story's distinct sources, the same count as the rest of the card.
  const count = isLineMove ? Number(raw.source_count ?? 0) : liveSignalDistinctSources(raw);
  if (count > 0) {
    const names = (raw.sources ?? []).map((s) => s.name).filter(Boolean);
    const sub = names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ");
    const books = isLineMove;
    const noun = books ? (count === 1 ? "book" : "books") : (count === 1 ? "report" : "reports");
    facts.push({ label: books ? "Books" : "Reports", value: `${count} ${noun}`, ...(sub ? { sub } : {}) });
  }

  return facts.slice(0, 3);
}

function signedLine(value: number): string {
  if (value === 0) return "PK";
  return value > 0 ? `+${value}` : `−${Math.abs(value)}`;
}
