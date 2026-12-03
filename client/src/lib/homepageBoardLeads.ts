/**
 * Each league board's lead, as the homepage can see it, and the homepage hero:
 * the best of those four leads.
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
 *   - the board's fresh-pool preference: once anything under 24h is left,
 *     nothing older can lead
 *   - ranked with the boards' comparator (compareLeadRank: confidence, then
 *     newest)
 *
 * Not repeated here: the board's cooling exclusion (lane / lifecycle exist only
 * on BoardSituation), its canonical-situation merge and MLB's extra quality
 * filter. On a busy board the story named here can differ from the one the
 * board shows first. The link goes to the board either way.
 *
 * The lead's text is the board's own: the title its lead card prints
 * (featuredCopy), built by the board's own adapters from the same live_signals
 * row (boardLeadTitle).
 */
import type { GamesTableRow, IntelligenceSituation } from "./intelligenceSituationsApi";
import { compareLeadRank, FEATURED_MAX_AGE_HOURS, toBoardSignalSituation, type BoardGameInput, type BoardSignalInput } from "./boardSituations";
import { liveSignalQualifiesToLead } from "./leadEligibility";
import { HOMEPAGE_LEAD_FRESH_HOURS, HOMEPAGE_LEAD_MAX_AGE_HOURS, homepageLeadAgeHours, homepageLeadPool } from "./leadRanker";
import { ageHoursFrom } from "./storyAge";
import { headlineBreaksRuleOne, leadStoryGameStartMs, ruleOneHeadline } from "./leadCardSlots";
import { adaptToCFBSignal, adaptToNFLSignal, adaptToV2Signal } from "./signalsApi";
import { featuredCopy } from "@/components/board/boardAdapters";

export const BOARD_LEAD_LEAGUES = ["NFL", "NBA", "MLB", "CFB"] as const;
export type BoardLeadLeague = typeof BOARD_LEAD_LEAGUES[number];

const BLOCKED_SIGNAL_TYPES = new Set(["roster_move", "transaction", "depth_chart_update"]);

/** The board's fresh-pool line (selectFeaturedSituation): under this, older stories cannot lead the board. */
const BOARD_FRESH_POOL_HOURS = 24;

export type BoardLead = {
  id: string;
  /** The board lead card's own title (featuredCopy). */
  headline: string;
  age: string;
  situation: IntelligenceSituation;
};

export type BoardLeadLink = {
  league: BoardLeadLeague;
  href: string;
  lead: BoardLead | null;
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
    const fresh = base.filter((situation) => {
      const age = boardAgeHours(situation, now);
      return age !== null && age <= BOARD_FRESH_POOL_HOURS;
    });
    const top = [...(fresh.length > 0 ? fresh : base)].sort((a, b) =>
      compareLeadRank(a.confidence.current, firstSeenMs(a), b.confidence.current, firstSeenMs(b)),
    )[0];
    return {
      league,
      href: `/${league.toLowerCase()}`,
      lead: top
        ? { id: top.id, headline: boardLeadTitle(top, gamesTable), age: ageText(boardAgeHours(top, now)), situation: top }
        : null,
    };
  });
}

// ─── Homepage hero: the best of the four board leads ────────────────────────

/**
 * PRODUCT CALL, not a measured value: how much each league's board lead counts
 * toward the homepage hero. Edit here; nothing else encodes a league
 * preference. With the 48h freshness half-life below, a weight w is worth
 * 48·log2(w) hours of age: NFL 1.2 ≈ 12.6h, CFB 1.1 ≈ 6.6h, MLB 0.8 ≈ −15.5h.
 */
export const HOMEPAGE_LEAGUE_WEIGHT: Readonly<Record<BoardLeadLeague, number>> = {
  NFL: 1.2,
  CFB: 1.1,
  NBA: 1.0,
  MLB: 0.8,
};

/** A lead whose game starts within this many hours gets HOMEPAGE_GAME_SOON_BOOST. */
export const HOMEPAGE_GAME_SOON_HOURS = 6;
/** ×1.25 is worth ~15.5h of age at the 48h half-life. */
export const HOMEPAGE_GAME_SOON_BOOST = 1.25;
/** Freshness halves every this many hours of age (homepage age clock). */
export const HOMEPAGE_FRESHNESS_HALF_LIFE_HOURS = 48;

export type HomepageHero = {
  league: BoardLeadLeague;
  situation: IntelligenceSituation;
  /** The board lead card's own title. */
  headline: string;
  ageHours: number;
  gameSoon: boolean;
  score: number;
};

/**
 * The homepage hero: one of the four board leads, or null (the hero then lists
 * the four as links).
 *
 * A board lead is a candidate only inside the homepage's own age window
 * (homepageLeadAgeHours < 24h, the clock the card's age chip prints). Any
 * candidate under 6h wins outright over every older one, whatever its league.
 * Among the rest, or among several fresh ones, the highest of
 *
 *   0.5^(age / 48h) × (game starts within 6h ? 1.25 : 1) × HOMEPAGE_LEAGUE_WEIGHT
 *
 * leads; ties go to the newer story. The evidence gate is the boards' (applied
 * in selectBoardLeadLinks), so an odds-only story never leads.
 */
export function selectHomepageHero(
  links: readonly BoardLeadLink[],
  gamesTable: readonly GamesTableRow[],
  now: number = Date.now(),
): HomepageHero | null {
  const candidates: HomepageHero[] = [];
  for (const link of links) {
    if (!link.lead) continue;
    const situation = link.lead.situation;
    const ageHours = homepageLeadAgeHours(situation, now);
    if (!(ageHours < HOMEPAGE_LEAD_MAX_AGE_HOURS)) continue;
    const start = leadStoryGameStartMs(situation, gamesTable);
    const gameSoon = start !== null && start >= now && start - now <= HOMEPAGE_GAME_SOON_HOURS * 3_600_000;
    const score = Math.pow(0.5, Math.max(0, ageHours) / HOMEPAGE_FRESHNESS_HALF_LIFE_HOURS)
      * (gameSoon ? HOMEPAGE_GAME_SOON_BOOST : 1)
      * HOMEPAGE_LEAGUE_WEIGHT[link.league];
    candidates.push({ league: link.league, situation, headline: link.lead.headline, ageHours, gameSoon, score });
  }
  const fresh = candidates.filter((candidate) => candidate.ageHours < HOMEPAGE_LEAD_FRESH_HOURS);
  const pool = fresh.length > 0 ? fresh : candidates;
  return [...pool].sort((a, b) => b.score - a.score || a.ageHours - b.ageHours)[0] ?? null;
}

/**
 * The title the story's league board prints on its lead card: featuredCopy over
 * the row the board's own adapters build from this live_signals row.
 *
 * Headline rule 1 still holds: a board title with a certainty word and no
 * official-source flag is not printed, and neither is an empty one; the rule-1
 * headline is printed instead.
 */
export function boardLeadTitle(situation: IntelligenceSituation, gamesTable: readonly GamesTableRow[] = []): string {
  try {
    const league = situation.league as BoardLeadLeague;
    const raw = situation.raw;
    const signal: BoardSignalInput = league === "NFL" ? adaptToNFLSignal(raw)
      : league === "CFB" ? adaptToCFBSignal(raw)
      : adaptToV2Signal(raw, league === "MLB" ? "MLB" : "NBA");
    const own = raw.game_id
      ? gamesTable.find((row) => String(row.id) === String(raw.game_id) && String(row.league ?? "").toUpperCase() === league)
      : undefined;
    const title = featuredCopy(toBoardSignalSituation(signal, league, own as BoardGameInput | undefined, Boolean(own)), league).title;
    if (title && title.trim() && !headlineBreaksRuleOne(situation, title)) return title;
  } catch {
    // The board's adapters throw on a row they cannot build (e.g. no
    // breakdown); such a row is not on the board either. Rule 1 below.
  }
  return ruleOneHeadline(situation, situation.headline);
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
