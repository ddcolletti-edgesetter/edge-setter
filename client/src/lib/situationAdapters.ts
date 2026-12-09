import type { SituationEscalationState } from "@/components/board/SituationRow";
import type { Sport } from "./leagueModifiers";
import { dropGameSituationsCoveredByStories, type BoardSituation } from "./boardSituations";
import { collapseMarketTwins } from "./boardStoryGame";
import type { BoardEscalation, SituationLane } from "./boardEscalation";
import type { OperationalLifecycle, SignalLifecycle } from "./signalBoardUx";
import {
  canonicalLifecycleLabel,
  canonicalOperationalState,
  isCoolingCanonicalSituation,
  normalizeSituationType,
  rankCanonicalSituations,
  type CanonicalSituation,
} from "./situationsApi";
import { parsePipelineMoveSummary, resolveMarketMove, type MarketMove } from "./marketMove";
import { publicConfidenceLabel } from "./storyLanguage";
import { printedReportCount, reportCountText } from "./reportCount";
import { isStalePost, postedAgeLabel, type SourceTimingFields } from "./sourceTiming";
import { plainStoryTitle } from "./plainTitle";
import { withoutOddsOnlyLeadStories } from "./leadEligibility";

export function canonicalSituationsToBoardSituations(
  situations: readonly CanonicalSituation[],
  league: Sport,
): BoardSituation[] {
  return rankCanonicalSituations(situations.filter((situation) => situation.league === league))
    .map((situation) => canonicalSituationToBoardSituation(situation));
}

export function canonicalSituationToBoardSituation(situation: CanonicalSituation): BoardSituation {
  const escalation = boardEscalationForCanonicalSituation(situation);
  const lane = boardLaneForCanonicalSituation(situation, escalation);
  const subject = situation.players[0] ?? situation.teams.join(" / ") ?? situation.league;
  const cooling = isCoolingCanonicalSituation(situation);
  const convergence = sourceConvergenceLabel(situation);
  const marketMove = canonicalMarketMove(situation);
  // A story whose NEWEST post is over 48h old (isStalePost) is not a developing
  // story, and our ingest time is not its age. See STALE_POST_LABEL.
  const stale = isStalePost(situation);

  return {
    id: `canonical-${situation.id}`,
    kind: "canonical",
    league: situation.league,
    lane,
    escalation,
    title: plainStoryTitle(situation.title || `${subject} ${normalizeSituationType(situation.situationType)}`.trim(), situation.summary),
    detail: situation.summary,
    team: situation.teams[0],
    opponent: situation.teams[1],
    player: situation.players[0],
    signalType: situation.situationType,
    statusLabel: stale ? STALE_POST_LABEL : canonicalLifecycleLabel(situation.lifecycleState),
    timeLabel: stale ? postedAgeLabel(situation) : relativeTime(situation.lastUpdatedAt),
    movementLabel: situation.latestEvidence.find((event) => event.marketImpact)?.marketImpact ?? undefined,
    score: situation.operationalVisibilityScore,
    confidence: (situation.lifecycleState === "confirmed" || situation.lifecycleState === "official") ? 100 : situation.confidence,
    sourceCount: situation.sourceCount,
    distinctRealSources: situation.distinctRealSources,
    trustLabel: situation.confidenceLabel,
    lifecycle: signalLifecycleForCanonicalSituation(situation),
    lifecycleStage: operationalLifecycleForCanonicalSituation(situation),
    // No engine rationale. This used to read "Confidence building +7: Reliable
    // source quality is a meaningful contributor. / Independent confirmation
    // is still limited." — the engine describing its own score, under an
    // "Evidence strength" label. See lib/engineRationale.
    confidenceNote: undefined,
    confidenceJourney: computeConfidenceJourney(situation),
    sourceSummary: convergence,
    timingAdvantage: stale
      ? STALE_POST_LABEL
      : cooling ? quietTimingCopy(situation.lifecycleState) : timingPressureCopy(situation.timingPressure),
    sourceTiming: pickSourceTiming(situation),
    // The resolved move when we have one: it names the market AND both numbers,
    // where `marketImpact` alone reads "total moved 3 up" — true, but it leaves
    // the reader to find the numbers in copy that calls them a team's spread.
    // A market fact or nothing. The uncertainty fallback printed "Independent
    // confirmation is still limited." as a Market note, and the latest
    // evidence summary is this story's own headline restated.
    marketReaction: marketMove?.text
      ?? situation.latestEvidence.find((event) => event.marketImpact)?.marketImpact
      ?? undefined,
    marketMove,
    replayChain: [
      "Spotted",
      canonicalLifecycleLabel(situation.lifecycleState),
      situation.replayHash ? "Replay-safe" : null,
    ].filter(Boolean) as string[],
    isLive: situation.timingPressure === "high" || situation.timingPressure === "critical",
    isActionable: !cooling && situation.operationalVisibilityScore >= 55,
    relatedSignalIds: [],
    signal: canonicalSituationToDrawerSignal(situation),
    canonicalSituation: situation,
  };
}

/**
 * Assemble a board's situation list from its two lineages.
 *
 * Two different kinds of duplicate are removed here, and this is the only
 * function that can remove either, because it is the only one that sees both
 * lineages at once: `buildBoardSituations` never meets a canonical situation,
 * and by the time a board page has the merged list it has already started
 * filtering it.
 *
 * 1. A signal row the canonical pipeline has already told the same story about
 *    (same league, type, player and team) — the pre-existing `storyKey` pass.
 * 2. A game row whose matchup already has a story on it, from either lineage —
 *    see dropGameSituationsCoveredByStories. A game row used to be exempt from
 *    (1) outright, on the reasoning that it carries a fixture rather than a
 *    story; what that missed is that a fixture nobody is telling a story about
 *    is the only fixture worth a card of its own.
 * 3. Two or more rows about the same game's same market — see
 *    collapseMarketTwins. storyKey cannot see these: a line move's canonical
 *    situation and its signal carry different types and, often, a different
 *    first team.
 */
export function mergeCanonicalWithBoardSituations(
  canonical: readonly BoardSituation[],
  fallback: readonly BoardSituation[],
): BoardSituation[] {
  if (!canonical.length) return arrangeLanes(dropGameSituationsCoveredByStories(collapseMarketTwins(fallback)));

  const canonicalKeys = new Set(canonical.map(storyKey));
  const canonicalEvents = new Set(canonical.flatMap(canonicalEventIdentities));
  const remainingFallback = fallback.filter((situation) => {
    if (situation.kind === "game") return true;
    if (canonicalKeys.has(storyKey(situation))) return false;
    const identity = signalEventIdentity(situation);
    return !identity || !canonicalEvents.has(identity);
  });

  // After the storyKey pass, not before: a signal row dropped as a duplicate of
  // a canonical row must not leave behind a matchup it alone was covering.
  return arrangeLanes(dropGameSituationsCoveredByStories(collapseMarketTwins([...canonical, ...remainingFallback])));
}

/**
 * Lane moves made from evidence, after every duplicate is gone:
 * - odds-only stories out of the lead lane (withoutOddsOnlyLeadStories);
 * - a roster move with no game into the status-report lane. 22 MLB DFAs sat
 *   in "Watch Before Lock: pregame windows where lineup-card, pitcher, weather,
 *   or market reaction controls timing" (prod, 2026-12-02), and none was tied
 *   to a game.
 */
function arrangeLanes(situations: BoardSituation[]): BoardSituation[] {
  return withoutOddsOnlyLeadStories(situations).map((situation) => {
    // A stale post leaves every lead lane for the background lane: still on
    // the board and under its filters, never in "Stories to Watch".
    if (isStaleBoardSituation(situation)) return situation.lane === "background" ? situation : { ...situation, lane: "background" as SituationLane };
    return isGamelessRosterMove(situation) && situation.lane !== "confirmed" && situation.lane !== "background"
      ? { ...situation, lane: "confirmed" as SituationLane }
      : situation;
  });
}

/** What a stale post's status and timing slots print instead of "Developing". */
export const STALE_POST_LABEL = "Older post";

/**
 * A board row whose newest post (latest_published_at) is over 48h old
 * (sourceTiming.isStalePost). Canonical rows only: signal rows carry no
 * publish time.
 */
export function isStaleBoardSituation(situation: BoardSituation, now: number = Date.now()): boolean {
  const canonical = situation.canonicalSituation as CanonicalSituation | undefined;
  return Boolean(canonical) && isStalePost(canonical, now);
}

const ROSTER_TYPES = new Set(["roster", "transaction", "roster_move"]);

export function isGamelessRosterMove(situation: BoardSituation): boolean {
  const canonical = situation.canonicalSituation as CanonicalSituation | undefined;
  const type = String(canonical?.situationType ?? situation.signalType ?? "").toLowerCase();
  if (!ROSTER_TYPES.has(type)) return false;
  return !situation.game && !situation.gameId && !(situation.awayTeam && situation.homeTeam);
}

/**
 * One event's identity: league, headline, and the instant it happened. The
 * canonical lane and the signal lane both carry the event the pipeline
 * ingested — the evidence `summary` and `timestamp` there, the signal's
 * `headline` and `signal_time` here — so the same DFA is the same key on both
 * sides however the two lanes typed it ("roster" vs "transaction"), which is
 * why storyKey kept Rolddy Muñoz twice.
 */
function eventIdentity(league: string | undefined, headline: string | null | undefined, at: string | null | undefined): string | undefined {
  const text = normalizeStoryToken(headline);
  const ms = at ? Date.parse(at) : Number.NaN;
  if (!text || !Number.isFinite(ms)) return undefined;
  return `${league ?? ""}|${text}|${ms}`;
}

function canonicalEventIdentities(situation: BoardSituation): string[] {
  const canonical = situation.canonicalSituation as CanonicalSituation | undefined;
  if (!canonical) return [];
  return (canonical.latestEvidence ?? [])
    .filter((event) => event.eventType !== "snapshot_created")
    .map((event) => eventIdentity(canonical.league, event.summary, event.timestamp))
    .filter((key): key is string => Boolean(key));
}

function signalEventIdentity(situation: BoardSituation): string | undefined {
  const signal = situation.signal as { headline?: string | null; isoTimestamp?: string | null; signal_time?: string | null } | undefined;
  return eventIdentity(situation.league, signal?.headline ?? situation.title, signal?.isoTimestamp ?? signal?.signal_time);
}

/**
 * The market move behind a canonical situation, when it is one.
 *
 * This lane is the inverse of the signal lane. It KNOWS which market moved —
 * `marketImpact` is built from `market_context`, the one place the odds
 * adapter's own `market: "spread" | "total"` survives — but it carries no
 * `line_movement` object, so the two numbers have to come back out of the
 * pipeline summary. See parsePipelineMoveSummary.
 *
 * It also carries no game id, only `teams`, so there is no games row to read
 * `open_spread` / `open_total` from and the "from the opener" claim cannot be
 * checked here the way it is on a signal row. That is why no openers are
 * passed: an unchecked claim keeps the arrow, because a missing games row is
 * not evidence against the move's own record of its open. A canonical row and
 * a signal row for the same total can therefore disagree about the arrow — the
 * signal row is the one with the evidence.
 */
function canonicalMarketMove(situation: CanonicalSituation): MarketMove | undefined {
  const evidence = situation.latestEvidence.find((event) => event.marketImpact);
  if (!evidence?.marketImpact) return undefined;
  const parsed = parsePipelineMoveSummary(evidence.summary) ?? parsePipelineMoveSummary(situation.summary);
  if (!parsed) return undefined;
  return resolveMarketMove({
    open: parsed.open,
    current: parsed.current,
    team: parsed.team,
    league: situation.league,
    marketImpact: situation.latestEvidence.map((event) => event.marketImpact),
  });
}

export function canonicalBoardEscalationState(situation: CanonicalSituation): SituationEscalationState {
  const state = canonicalOperationalState(situation.lifecycleState);
  if (state === "cooling") return "monitoring";
  return state;
}

function boardEscalationForCanonicalSituation(situation: CanonicalSituation): BoardEscalation {
  if (["resolved", "archived", "invalidated"].includes(situation.lifecycleState)) return "Quiet";
  if (situation.lifecycleState === "cooling") return "Watch";
  if (situation.severity === "critical" && situation.lifecycleState === "escalating") return "Urgent";
  if (situation.escalationScore >= 82 && situation.timingPressure !== "inactive") return "Urgent";
  if (situation.escalationScore >= 65 || situation.lifecycleState === "escalating") return "Elevated";
  if (situation.confidence >= 55 || situation.lifecycleState === "developing" || situation.lifecycleState === "emerging") return "Watch";
  return "Quiet";
}

function boardLaneForCanonicalSituation(situation: CanonicalSituation, escalation: BoardEscalation): SituationLane {
  if (situation.lifecycleState === "escalating" && (escalation === "Urgent" || escalation === "Elevated")) return "escalating";
  if (situation.timingPressure === "high" || situation.timingPressure === "critical") return "live";
  if (situation.lifecycleState === "confirmed" || situation.lifecycleState === "official") return "confirmed";
  if (situation.lifecycleState === "cooling" || situation.lifecycleState === "resolved" || situation.lifecycleState === "archived" || situation.lifecycleState === "invalidated") return "background";
  if (escalation === "Elevated" || escalation === "Watch") return "decision";
  return "background";
}

function signalLifecycleForCanonicalSituation(situation: CanonicalSituation): SignalLifecycle {
  if (situation.lifecycleState === "watching" || situation.lifecycleState === "emerging") return "New";
  if (situation.lifecycleState === "developing" || situation.lifecycleState === "escalating") return "Developing";
  if (situation.lifecycleState === "confirmed" || situation.lifecycleState === "official") return "Confirmed";
  if (situation.lifecycleState === "cooling") return "Expiring";
  return "Stale";
}

function operationalLifecycleForCanonicalSituation(situation: CanonicalSituation): OperationalLifecycle {
  if (situation.lifecycleState === "watching" || situation.lifecycleState === "emerging") return "Detected";
  if (situation.lifecycleState === "developing") return "Developing";
  if (situation.lifecycleState === "escalating") return "Escalating";
  if (situation.lifecycleState === "confirmed" || situation.lifecycleState === "official") return "Verified";
  return "Resolved / Stale";
}

function timingPressureCopy(pressure: CanonicalSituation["timingPressure"]) {
  if (pressure === "critical") return "new signal; verify latest evidence before treating it as durable";
  if (pressure === "high") return "developing edge with active evidence";
  if (pressure === "medium") return "partially priced; confirmation still forming";
  if (pressure === "low") return "books holding; monitoring only";
  return "no remaining edge";
}

function quietTimingCopy(state: CanonicalSituation["lifecycleState"]) {
  if (state === "cooling") return "fully priced; timing advantage is fading";
  if (state === "resolved" || state === "archived" || state === "invalidated") return "no remaining edge; background context only";
  return "monitoring only";
}

/**
 * The count printed here is the card's one report count (see
 * printedReportCount): the server's distinctRealSources, never `sourceCount`,
 * which counts the engine's own snapshots and read "2 reports" for one feed.
 */
function sourceConvergenceLabel(situation: CanonicalSituation) {
  const count = printedReportCount({ kind: "canonical", distinctRealSources: situation.distinctRealSources });
  const reports = reportCountText(count, "Source check pending");
  if (situation.lifecycleState === "cooling" || situation.lifecycleState === "resolved") {
    return `${reports} / pressure receding`;
  }
  // No validator agreement: "Validator agreement is partial" is the engine's
  // score, not a fact about the sources. See lib/engineRationale.
  if ((count ?? 0) >= 3) return `${reports} / convergence forming`;
  if ((count ?? 0) >= 2) return `${reports} / corroborating`;
  return `${reports} / verification still thin`;
}

function storyKey(situation: BoardSituation) {
  const canonical = situation.canonicalSituation as CanonicalSituation | undefined;
  const type = normalizeSituationType(canonical?.situationType ?? situation.signalType);
  const player = normalizeStoryToken(canonical?.players?.[0] ?? situation.player);
  const team = normalizeStoryToken(canonical?.teams?.[0] ?? situation.team ?? situation.awayTeam);
  return [situation.league, type, player, team].filter(Boolean).join(":");
}

function normalizeStoryToken(value?: string | null) {
  return (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "").trim();
}

function relativeTime(iso: string) {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return iso;
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function canonicalSituationToDrawerSignal(situation: CanonicalSituation) {
  const marketImpact = situation.latestEvidence.find((event) => event.marketImpact)?.marketImpact ?? null;
  return {
    id: `canonical-${situation.id}`,
    headline: situation.title,
    title: situation.title,
    detail: situation.summary,
    summary: undefined,
    player: situation.players[0] ?? null,
    team: situation.teams[0] ?? null,
    type: situation.situationType,
    confidence: (situation.lifecycleState === "confirmed" || situation.lifecycleState === "official") ? 100 : situation.confidence,
    verdict: situation.confidenceLabel,
    status_tag: canonicalLifecycleLabel(situation.lifecycleState),
    // Engine rationale and lifecycle explanations are not story copy: see
    // lib/engineRationale. The drawer omits a field it has nothing for.
    action_takeaway: undefined,
    isoTimestamp: situation.firstSeenAt,
    updated_at: situation.lastUpdatedAt,
    source_count: situation.sourceCount,
    // Source names from the trail. Evidence sourceType ("scrape", "rss") and
    // eventType ("snapshot_created") are internal terms, not source names.
    sourceLabels: (situation.sourceTrail ?? []).map((entry) => entry.source_name).filter(Boolean),
    confirmationStrength: sourceConvergenceLabel(situation),
    why_it_matters: undefined,
    lineMovement: marketImpact ? { note: marketImpact } : null,
    historicalPatternLabel: situation.historicalPatternLabel,
    historicalPatternConfidence: situation.historicalPatternConfidence,
    historicalPatternBasis: situation.historicalPatternBasis,
    comparableStoryType: situation.comparableStoryType,
    sourceTimingProfile: situation.sourceTimingProfile,
    sourceReliabilityBasis: situation.sourceReliabilityBasis,
    marketReactionWindow: situation.marketReactionWindow,
    confirmationSignals: situation.confirmationSignals,
    weakeningSignals: situation.weakeningSignals,
    calibrationSummary: situation.calibrationSummary,
    calibrationLimitations: situation.calibrationLimitations,
    sourceTiming: pickSourceTiming(situation),
  };
}

/**
 * Past this, a duration stops describing the story and starts describing how
 * long a situation has been open. "Strong support within 312h" is true of the
 * timestamps and says nothing a reader can use: it is a week-old situation that
 * drifted up. It is omitted rather than rounded, on every situation type.
 */
const CONFIDENCE_JOURNEY_MAX_HOURS = 72;

function computeConfidenceJourney(situation: CanonicalSituation): string | undefined {
  const history = situation.confidenceHistoryPreview;
  if (!history.length || !situation.firstSeenAt) return undefined;
  // "Strong support at first signal" over one DFA wire, "Strong support within
  // 9h 44m" over one odds feed (prod /mlb, /nba, 2026-12-02). The peak is the
  // engine's prior for that one source, and support needs a second source to
  // have happened. With fewer than two distinct sources (or no count from an
  // older server) there is no journey; the card prints its evidence stage.
  const distinct = printedReportCount({ kind: "canonical", distinctRealSources: situation.distinctRealSources });
  if ((distinct ?? 0) < 2) return undefined;

  // Find peak confidence across all history entries
  const peak = Math.max(...history.map((e) => e.newConfidence));
  if (peak < 60) return undefined;

  // History is newest-first; reverse to find the earliest entry that hit peak
  const peakEntry = [...history].reverse().find((e) => e.newConfidence >= peak);
  if (!peakEntry) return undefined;

  const firstMs = new Date(situation.firstSeenAt).getTime();
  const peakMs = new Date(peakEntry.timestamp).getTime();
  const gapMinutes = Math.round((peakMs - firstMs) / 60_000);
  if (gapMinutes > CONFIDENCE_JOURNEY_MAX_HOURS * 60) return undefined;

  const peakLabel = publicConfidenceLabel(peak, { sourceCount: distinct });
  // "Still forming within 69h 27m" (prod /nba, 2026-12-02) names no level the
  // story reached. It says it hadn't got anywhere, with a stopwatch on it.
  // The journey prints only when the peak is a level ("Strong ...").
  if (!/^strong/i.test(peakLabel)) return undefined;
  if (gapMinutes < 3) return `${peakLabel} at the opening report`;
  return `${peakLabel} within ${journeyDuration(gapMinutes)}`;
}

/**
 * A clean duration that is still an upper bound, which is what "within"
 * promises: minutes under an hour, hours (with minutes) under a day, then
 * whole days, rounded up. 69h 27m reads "3d", not "69h 27m".
 */
function journeyDuration(gapMinutes: number): string {
  if (gapMinutes < 60) return `${gapMinutes} min`;
  if (gapMinutes < 24 * 60) {
    const h = Math.floor(gapMinutes / 60);
    const m = gapMinutes % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${Math.ceil(gapMinutes / (24 * 60))}d`;
}

/**
 * The API's timing fields, passed through untouched. The card formats them at
 * render time (lib/sourceTiming) so times print in the viewer's own zone.
 * There is no lead-time figure: the two times are shown, never subtracted.
 */
export function pickSourceTiming(situation: CanonicalSituation): SourceTimingFields | undefined {
  if (!situation.spotted_at) return undefined;
  return {
    source_published_at: situation.source_published_at ?? null,
    source_published_by: situation.source_published_by ?? null,
    source_published_name: situation.source_published_name ?? null,
    spotted_at: situation.spotted_at,
    latest_published_at: situation.latest_published_at ?? null,
    older_post: situation.older_post === true,
  };
}
