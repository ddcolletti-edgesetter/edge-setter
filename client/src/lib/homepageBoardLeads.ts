/**
 * The homepage hero's fallback: when no story qualifies to lead the homepage,
 * the hero lists each league board's current lead as a link, never an empty
 * box.
 *
 * The boards pick their lead with selectFeaturedSituation over BoardSituation
 * rows built from their own feeds, which the homepage does not load. This
 * applies the same rules to the stories the homepage already has, per league:
 *
 *   - evidence gate: one non-odds source or 2+ distinct (lib/leadEligibility)
 *   - finished games dropped (homepageLeadPool → dropStoriesNoLongerLive)
 *   - the board's 48h age cap, measured from the last update
 *     (FEATURED_MAX_AGE_HOURS, featuredAgeHours)
 *   - roster moves, transactions and depth-chart notes only when nothing else
 *     is left (FEATURED_BLOCKED_SIGNAL_TYPES)
 *   - ranked with the boards' comparator (compareLeadRank: confidence, then
 *     newest)
 *
 * The board's canonical-situation merge and MLB's extra quality filter are not
 * repeated here, so on a busy board the story named here can differ from the
 * one the board shows first. The link goes to the board either way.
 */
import type { GamesTableRow, IntelligenceSituation } from "./intelligenceSituationsApi";
import { compareLeadRank, FEATURED_MAX_AGE_HOURS } from "./boardSituations";
import { liveSignalQualifiesToLead } from "./leadEligibility";
import { homepageLeadPool } from "./leadRanker";
import { ageHoursFrom } from "./storyAge";
import { ruleOneHeadline } from "./leadCardSlots";

export const BOARD_LEAD_LEAGUES = ["NFL", "NBA", "MLB", "CFB"] as const;
export type BoardLeadLeague = typeof BOARD_LEAD_LEAGUES[number];

const BLOCKED_SIGNAL_TYPES = new Set(["roster_move", "transaction", "depth_chart_update"]);

export type BoardLeadLink = {
  league: BoardLeadLeague;
  href: string;
  lead: { id: string; headline: string; age: string } | null;
};

export function selectBoardLeadLinks(
  situations: readonly IntelligenceSituation[],
  gamesTable: readonly GamesTableRow[],
  now: number = Date.now(),
): BoardLeadLink[] {
  const pool = homepageLeadPool(situations.filter((situation) => liveSignalQualifiesToLead(situation.raw)), gamesTable, now);
  return BOARD_LEAD_LEAGUES.map((league) => {
    const withinAge = pool.filter((situation) => {
      if (situation.league !== league) return false;
      const age = boardAgeHours(situation, now);
      return age === null || age <= FEATURED_MAX_AGE_HOURS;
    });
    const preferred = withinAge.filter((situation) => !BLOCKED_SIGNAL_TYPES.has(String(situation.raw.signal_type ?? "")));
    const base = preferred.length > 0 ? preferred : withinAge;
    const top = [...base].sort((a, b) =>
      compareLeadRank(a.confidence.current, firstSeenMs(a), b.confidence.current, firstSeenMs(b)),
    )[0];
    return {
      league,
      href: `/${league.toLowerCase()}`,
      lead: top ? { id: top.id, headline: ruleOneHeadline(top, top.headline), age: ageText(boardAgeHours(top, now)) } : null,
    };
  });
}

/** Same as the board: from the last update, else first seen; null when neither parses. */
function boardAgeHours(situation: IntelligenceSituation, now: number): number | null {
  const iso = situation.timing.updatedAt || situation.timing.firstSeen;
  if (!iso) return null;
  const hours = ageHoursFrom(iso, now);
  return Number.isFinite(hours) ? hours : null;
}

function firstSeenMs(situation: IntelligenceSituation): number {
  const ms = new Date(situation.timing.firstSeen).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function ageText(hours: number | null): string {
  if (hours === null) return "";
  const minutes = Math.max(0, Math.round(hours * 60));
  if (minutes < 60) return minutes < 1 ? "just now" : `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}
