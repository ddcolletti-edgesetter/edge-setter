import type { BoardSituation } from "./boardSituations";
import type { SituationLane } from "./boardEscalation";
import type { CanonicalSituation } from "./situationsApi";
import { printedReportCount } from "./reportCount";
import { isStalePost } from "./sourceTiming";
import { ODDS_FEED_SOURCE_KEY, signalSourceKeys, sourceIdentityKey } from "./sourceIdentity";

/**
 * Who may lead: a story with at least one source that is not the odds feed,
 * or with two or more distinct sources.
 *
 * On prod (2026-12-02) NBA's top story and its first six Lead Stories were each
 * one odds-feed line move while 22 injury reports sat lower on the board; the
 * NFL and CFB leads were odds-only too. A line move is a number the feed
 * printed. It stays on the board as a row; it does not lead, feature or top a
 * board, and when nothing qualifies the board shows its quiet lead rather than
 * a weak one.
 *
 * "Distinct" is the server's source identity rule (lib/sourceIdentity): the odds
 * feed is the one key "the_odds_api" whatever bookmaker it quoted.
 */

/** Evidence event types the odds feed writes. */
const ODDS_EVENT_TYPES = new Set(["line_move", "odds_open", "odds_snapshot", "market_move", "odds_update"]);

/** Signal types the odds feed writes, for rows that name no sources. */
const ODDS_SIGNAL_TYPES = new Set(["line_move", "odds_open", "market", "market_move", "sharp_money", "steam"]);

/** The rule itself, on the source identity keys a story carries. */
export function sourceKeysQualifyToLead(keys: readonly string[]): boolean {
  const distinct = new Set(keys.map((key) => key.trim().toLowerCase()).filter(Boolean));
  if (distinct.size >= 2) return true;
  return [...distinct].some((key) => key !== ODDS_FEED_SOURCE_KEY);
}

/**
 * Whether a canonical situation's only evidence is the odds feed. The engine
 * returns a count of distinct sources, not their keys, so with one source this
 * reads the evidence it does return: a market situation, or one whose every
 * non-snapshot event is an odds event.
 */
export function canonicalIsOddsOnly(situation: CanonicalSituation): boolean {
  const events = (situation.latestEvidence ?? []).filter((event) => event.eventType !== "snapshot_created");
  if (situation.situationType === "market") return true;
  return events.length > 0 && events.every((event) => ODDS_EVENT_TYPES.has(String(event.eventType)));
}

/** A board row (signal, canonical or game) may lead. */
export function boardSituationQualifiesToLead(situation: BoardSituation): boolean {
  // A fixture is not a story. Its count is the sum of the stories attached to
  // it, and those stories can lead on their own.
  if (situation.kind === "game") return false;
  const canonical = situation.canonicalSituation as CanonicalSituation | undefined;
  if (canonical) {
    // A story whose newest post is over 48h old never leads (see isStalePost).
    if (isStalePost(canonical)) return false;
    const distinct = printedReportCount({ kind: "canonical", distinctRealSources: canonical.distinctRealSources ?? situation.distinctRealSources }) ?? 0;
    if (distinct >= 2) return true;
    if (distinct < 1) return false;
    return !canonicalIsOddsOnly(canonical);
  }
  const signal = situation.signal as {
    sourceKeys?: Array<string | null> | null;
    sourceLabels?: Array<string | null> | null;
    sourceTypes?: Array<string | null> | null;
    type?: string | null;
    signal_type?: string | null;
  } | undefined;
  const keys = signal ? signalSourceKeys(signal) : [];
  if (keys.length) return sourceKeysQualifyToLead(keys);
  // No named sources: the row's count, and the odds feed by its signal type.
  const count = printedReportCount(situation) ?? 0;
  if (count >= 2) return true;
  const type = String(signal?.type ?? signal?.signal_type ?? situation.signalType ?? "").toLowerCase();
  return count === 1 && !ODDS_SIGNAL_TYPES.has(type) && !situation.movementLabel;
}

/** A homepage live signal may lead or feature. */
export function liveSignalQualifiesToLead(signal: {
  sources?: ReadonlyArray<{ key?: string | null; id?: string | null; name?: string | null; type?: string | null }> | null;
  source_count?: number | null;
  signal_type?: string | null;
}): boolean {
  const keys = (signal.sources ?? []).map((source) => sourceIdentityKey(source)).filter(Boolean);
  if (keys.length) return sourceKeysQualifyToLead(keys);
  const count = Math.max(0, Number(signal.source_count ?? 0) || 0);
  if (count >= 2) return true;
  return count === 1 && !ODDS_SIGNAL_TYPES.has(String(signal.signal_type ?? "").toLowerCase());
}

/** Where an odds-only story sits instead of the lead lane. */
const ODDS_ONLY_LANE: SituationLane = "decision";

/**
 * Odds-only stories out of the lead lane ("Lead Stories" / "Stories to
 * Watch") and into the pre-game window lane ("Watch Before Lock" / "Watch
 * Next"), whose copy is about market timing. Nothing is dropped; order is kept.
 */
export function withoutOddsOnlyLeadStories(situations: readonly BoardSituation[]): BoardSituation[] {
  return situations.map((situation) =>
    situation.lane === "escalating" && !boardSituationQualifiesToLead(situation)
      ? { ...situation, lane: ODDS_ONLY_LANE }
      : situation,
  );
}
