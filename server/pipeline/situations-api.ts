import type {
  ComparableSituationCorpusRecord,
  SituationConfidenceFactorBreakdown,
  SituationConfidenceHistory,
  SituationEvent,
  SituationHistoricalCalibrationFields,
  SituationLifecycleState,
  SituationSnapshot,
  SituationStateHistory,
} from "./situations-contract";
import { isOfficialSourceEntry } from "./situations-adapter";
import { splitSituationEpisode } from "./situation-episode";
import { deriveSituationHistoricalCalibration } from "./situations-calibration";
import {
  buildConfidenceBaselines,
  capCorruptedConfidence,
  confidenceBaselineKey,
  countFoundingRows,
  resolveHeadlineConfidence,
} from "./situations-confidence-guard";
import {
  buildComparableSituationCorpus,
  buildComparableSituationCorpusRecord,
  matchComparableSituations,
  prefetchOutcomesForEventGroups,
  type OutcomeRow,
} from "./situations-comparable-corpus";
import {
  type CanonicalSituationRecord,
  getSituationFoundingAudit,
  getSituationFoundingAuditForIds,
  getSituationPublicConfirmation,
  getSituationPublicConfirmationsForIds,
  getCanonicalSituationRecord,
  listCanonicalSituations,
  listSituationConfidenceHistory,
  listSituationConfidenceHistoryForIds,
  listSituationEvents,
  listSituationEventsForIds,
  listSituationStateHistory,
  listSituationStateHistoryForIds,
  type SituationFoundingAudit,
} from "./situations-store";
import type { SituationPublicConfirmation } from "./situations-contract";
import { getPipelineDb } from "./store";
import { withholdUnreadableCfbMarketSituations } from "./cfb-unreadable-codes";
import {
  deriveSourceTiming,
  deriveSourceTrail,
  getRawEventTimingRows,
  type SourceTimingRawRow,
  type SourceTrailEntry,
} from "./source-timing";

const ACTIVE_LIFECYCLE_STATES = new Set<SituationLifecycleState>([
  "watching",
  "emerging",
  "developing",
  "escalating",
  "confirmed",
  "official",
  "cooling",
]);

export type CanonicalSituationOrderBy =
  | "operational_visibility_score"
  | "escalation_score"
  | "confidence"
  | "updated_at";

export interface CanonicalSituationApiQuery {
  readonly league?: string;
  readonly sport?: string;
  readonly situationType?: string;
  readonly lifecycleState?: string;
  readonly activeOnly?: boolean;
  readonly limit?: number;
  readonly orderBy?: CanonicalSituationOrderBy;
  /**
   * One situation by id (GET /api/v2/situations/:id). When set, every other
   * field is ignored: the answer is that situation, whatever its league, age or
   * game state, or nothing. See getCanonicalSituationRecord.
   */
  readonly situationId?: string;
}

export interface CanonicalSituationApiResponse {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly sport: string;
  readonly league: string;
  readonly teams: readonly string[];
  readonly players: readonly string[];
  /** ESPN athlete id for the primary player, when a roster match resolved one.
   *  Drives the story-card headshot; undefined when no roster-backed id exists. */
  readonly playerEspnId?: string;
  /** Jersey number for the primary player, carried parallel to {@link playerEspnId}.
   *  Drives the jersey-number story-card treatment; undefined when none resolved. */
  readonly playerJersey?: string;
  readonly situationType: string;
  readonly lifecycleState: SituationLifecycleState;
  readonly lifecycleExplanation: string;
  readonly confidence: number;
  readonly confidenceLabel: string;
  readonly confidenceFactors: CanonicalSituationConfidenceFactors;
  readonly severity: "low" | "medium" | "high" | "critical";
  readonly escalationScore: number;
  readonly timingPressure: SituationSnapshot["timing_pressure"];
  readonly operationalVisibilityScore: number;
  readonly lastUpdatedAt: string;
  readonly firstSeenAt: string;
  readonly publicConfirmation?: string;
  readonly publicConfirmationSource?: string;
  /**
   * Source publish time and our own sighting time (see source-timing.ts).
   * Shown side by side and never subtracted: no lead-time number is served.
   * The stored detection_lead_minutes stays internal (admin delta-minutes).
   */
  readonly source_published_at: string | null;
  readonly source_published_by: string | null;
  readonly source_published_name: string | null;
  readonly spotted_at: string | null;
  /** Newest valid reporter publish time (null if none); the stale-post rule reads this. */
  readonly latest_published_at: string | null;
  readonly older_post: boolean;
  readonly evidenceCount: number;
  readonly sourceCount: number;
  /**
   * Distinct real sources: the length of {@link sourceTrail}, i.e. distinct
   * source_ids over raw-backed evidence, engine rows (snapshot_created and any
   * event with no raw_event_id) left out. `sourceCount` counts engine rows too,
   * so one feed plus the engine reads 2. Every printed report count reads this,
   * so the story page's count equals the trail lines it shows.
   */
  readonly distinctRealSources: number;
  /** One line per real source, with its Posted and Spotted-by-ES times. Current episode only. */
  readonly sourceTrail: readonly SourceTrailEntry[];
  /**
   * Start of the current episode (situation-episode.ts): the first evidence of
   * the latest run with no gap over 72h. Every count above reads only from it.
   * Null when the situation has no timed evidence.
   */
  readonly episodeStartedAt: string | null;
  /**
   * Sources from earlier episodes of this situation id (one may also be in the
   * current trail), for the story page's "Earlier reports". Never counted
   * toward the headline.
   */
  readonly earlierSourceTrail: readonly SourceTrailEntry[];
  readonly latestEvidence: readonly CanonicalSituationEvidencePreview[];
  readonly stateHistoryPreview: readonly CanonicalSituationStateHistoryPreview[];
  readonly confidenceHistoryPreview: readonly CanonicalSituationConfidenceHistoryPreview[];
  readonly replayHash: string;
  readonly historicalPatternLabel?: SituationHistoricalCalibrationFields["historicalPatternLabel"];
  readonly historicalPatternConfidence?: SituationHistoricalCalibrationFields["historicalPatternConfidence"];
  readonly historicalPatternBasis?: SituationHistoricalCalibrationFields["historicalPatternBasis"];
  readonly comparableStoryType?: SituationHistoricalCalibrationFields["comparableStoryType"];
  readonly sourceTimingProfile?: SituationHistoricalCalibrationFields["sourceTimingProfile"];
  readonly sourceReliabilityBasis?: SituationHistoricalCalibrationFields["sourceReliabilityBasis"];
  readonly marketReactionWindow?: SituationHistoricalCalibrationFields["marketReactionWindow"];
  readonly confirmationSignals?: SituationHistoricalCalibrationFields["confirmationSignals"];
  readonly weakeningSignals?: SituationHistoricalCalibrationFields["weakeningSignals"];
  readonly calibrationSummary?: SituationHistoricalCalibrationFields["calibrationSummary"];
  readonly calibrationLimitations?: SituationHistoricalCalibrationFields["calibrationLimitations"];
}

export interface CanonicalSituationConfidenceFactors {
  readonly scores: SituationConfidenceFactorBreakdown;
  readonly whyConfidenceIncreased: readonly string[];
  readonly whyConfidenceDecreased: readonly string[];
  readonly evidenceThatMattersMost: readonly string[];
  readonly whatRemainsUncertain: readonly string[];
}

export interface CanonicalSituationEvidencePreview {
  readonly eventType: string;
  readonly sourceType: string | null;
  readonly timestamp: string;
  readonly confidenceDelta: number | null;
  readonly marketImpact: string | null;
  readonly validatorAgreement: string | null;
  readonly summary: string;
  readonly replayHash: string;
}

export interface CanonicalSituationStateHistoryPreview {
  readonly previousState: SituationLifecycleState | null;
  readonly newState: SituationLifecycleState;
  readonly reason: string;
  readonly timestamp: string;
  readonly replayHash: string;
}

export interface CanonicalSituationConfidenceHistoryPreview {
  readonly previousConfidence: number | null;
  readonly newConfidence: number;
  readonly delta: number | null;
  readonly reasons: readonly string[];
  readonly timestamp: string;
  readonly replayHash: string;
}

/**
 * (B) buildComparableSituationCorpus and buildConfidenceBaselines each scan the
 * whole situations dataset. Rebuilding them on every /api/v2/situations request
 * was a primary contributor to the endpoint OOM-killing the process at prod
 * volume (~3,700 situations). Cache both behind a short TTL AND a cheap O(1)
 * data signature (MAX(rowid) of the append-only situation_snapshots table) so
 * they build at most once per window and rebuild immediately after any new
 * snapshot.
 */
const BUILD_CACHE_TTL_MS = 45_000;
const CANDIDATE_POOL_SIZE = 100;
let corpusCache: { sig: number; at: number; value: readonly ComparableSituationCorpusRecord[] } | null = null;
let baselinesCache: { sig: number; at: number; value: Map<string, number> } | null = null;

function situationsDataSignature(): number {
  try {
    const row = getPipelineDb()
      .prepare("SELECT MAX(rowid) AS m FROM situation_snapshots")
      .get() as { m: number | null } | undefined;
    return row?.m ?? 0;
  } catch {
    return -1; // schema not ready / query failed → force a rebuild, never cache
  }
}

function cachedComparableCorpus(sig: number): readonly ComparableSituationCorpusRecord[] {
  const now = Date.now();
  if (sig >= 0 && corpusCache && corpusCache.sig === sig && now - corpusCache.at < BUILD_CACHE_TTL_MS) {
    return corpusCache.value;
  }
  const value = buildComparableSituationCorpus();
  if (sig >= 0) corpusCache = { sig, at: now, value };
  return value;
}

function cachedConfidenceBaselines(sig: number): Map<string, number> {
  const now = Date.now();
  if (sig >= 0 && baselinesCache && baselinesCache.sig === sig && now - baselinesCache.at < BUILD_CACHE_TTL_MS) {
    return baselinesCache.value;
  }
  const value = buildConfidenceBaselines();
  if (sig >= 0) baselinesCache = { sig, at: now, value };
  return value;
}

/** Test/ops hook: drop the corpus + baselines caches so the next call rebuilds. */
export function resetSituationsApiBuildCaches(): void {
  corpusCache = null;
  baselinesCache = null;
}

export function listCanonicalSituationApiResponses(query: CanonicalSituationApiQuery = {}): CanonicalSituationApiResponse[] {
  if (query.situationId !== undefined) return getCanonicalSituationApiResponse(query.situationId);
  // (A-minimal) operational_visibility_score is computed in JS (below, in
  // mapCanonicalSituationToApiResponse), so it cannot be ordered/limited in SQL.
  // Previously this fetched 1000 rows and ranked them in JS — and the per-record
  // N+1 event/history fetch over 1000 rows OOM-killed the process at prod volume.
  // Instead, fetch a bounded candidate pool ordered by escalation_score (a
  // SQL-orderable proxy that dominates the visibility score), rank THAT small set
  // by operationalVisibilityScore in JS, then slice to the requested limit.
  const isVisibilityOrder = query.orderBy === "operational_visibility_score";
  const requestedLimit = sanitizeLimit(query.limit);
  const candidateRecords = listCanonicalSituations({
    league: normalizeUpper(query.league),
    sport: query.sport?.toLowerCase(),
    situation_type: query.situationType,
    state: query.lifecycleState,
    active_only: query.activeOnly,
    order_by: isVisibilityOrder ? "escalation_score" : query.orderBy,
    limit: isVisibilityOrder ? Math.max(requestedLimit, CANDIDATE_POOL_SIZE) : query.limit,
  });

  // Stopgap (cfb-unreadable-codes.ts): CFB market rows whose team codes a reader
  // cannot read (legacy mascot slices, FCS slices like BIS) are not delivered on
  // the list. The by-id route above is untouched.
  const records = withholdUnreadableCfbMarketSituations(candidateRecords);
  if (records.length === 0) return [];

  const sig = situationsDataSignature();
  const comparableCorpus = cachedComparableCorpus(sig);
  const confidenceBaselines = cachedConfidenceBaselines(sig);
  const prefetched = prefetchSituationApiReads(records.map((record) => record.situation_id));
  const mapped = records.map((record) =>
    mapCanonicalSituationToApiResponse(record, comparableCorpus, confidenceBaselines, prefetched));
  const sorted = sortCanonicalSituationApiResponses(mapped, query.orderBy ?? "updated_at");
  return sorted.slice(0, requestedLimit);
}

/**
 * The story page's situation, read by id: [response] or [] when no situation
 * has that id. A list so it rides the same worker payload as the list route.
 * Same corpus, baselines and batched reads as a list build, so a situation
 * maps byte-for-byte the same here as it does on a board.
 */
export function getCanonicalSituationApiResponse(situationId: string): CanonicalSituationApiResponse[] {
  const record = getCanonicalSituationRecord(situationId);
  if (!record) return [];
  const sig = situationsDataSignature();
  return [mapCanonicalSituationToApiResponse(
    record,
    cachedComparableCorpus(sig),
    cachedConfidenceBaselines(sig),
    prefetchSituationApiReads([record.situation_id]),
  )];
}

/**
 * Everything mapCanonicalSituationToApiResponse reads per situation, fetched
 * for the whole result set in five statements instead of five per record.
 *
 * Each field is the batched equivalent of one single-id store call, and the
 * accessors below read through the same `?? []` / `?? null` the single-id
 * functions returned for a situation with no rows — so a prefetched map and a
 * per-id read are interchangeable, which is what
 * request-path-query-plans.test.ts asserts response-for-response.
 */
export interface PrefetchedSituationApiReads {
  readonly events: Map<string, SituationEvent[]>;
  readonly stateHistory: Map<string, SituationStateHistory[]>;
  readonly confidenceHistory: Map<string, SituationConfidenceHistory[]>;
  readonly foundingAudit: Map<string, SituationFoundingAudit>;
  readonly publicConfirmation: Map<string, SituationPublicConfirmation>;
  /**
   * Outcome rows for every signal id the delivered situations reference.
   * comparableSummaryFor builds a corpus record per delivered situation to
   * score comparables against, and that record resolves its own outcome
   * linkage — a second per-signal fan-out (800 statements for a 100-situation
   * response) sitting on top of the corpus build's own.
   */
  readonly outcomesBySignal: Map<string, OutcomeRow[]>;
  /** raw_events rows behind every delivered situation's evidence, by raw id. */
  readonly rawTimingRows: Map<string, SourceTimingRawRow>;
}

export function prefetchSituationApiReads(situationIds: readonly string[]): PrefetchedSituationApiReads {
  const events = listSituationEventsForIds(situationIds);
  return {
    events,
    stateHistory: listSituationStateHistoryForIds(situationIds),
    confidenceHistory: listSituationConfidenceHistoryForIds(situationIds),
    foundingAudit: getSituationFoundingAuditForIds(situationIds),
    publicConfirmation: getSituationPublicConfirmationsForIds(situationIds),
    outcomesBySignal: prefetchOutcomesForEventGroups(
      situationIds.map((id) => events.get(id) ?? []),
    ),
    rawTimingRows: getRawEventTimingRows(
      [...events.values()].flatMap((list) => list.map((event) => event.raw_event_id)),
      getPipelineDb(),
    ),
  };
}

export function mapCanonicalSituationToApiResponse(
  record: CanonicalSituationRecord,
  comparableCorpus: readonly ComparableSituationCorpusRecord[] = buildComparableSituationCorpus(),
  confidenceBaselines: Map<string, number> = buildConfidenceBaselines(),
  /**
   * Batched reads for the surrounding result set. Omitted for the single-record
   * callers (GET /api/v2/situations/:id, tests), which fall back to the per-id
   * store reads — five statements for one situation is correct; five hundred
   * for a hundred situations was not.
   */
  prefetched?: PrefetchedSituationApiReads,
): CanonicalSituationApiResponse {
  const snapshot = record.latest_snapshot;
  const events = prefetched
    ? prefetched.events.get(record.situation_id) ?? []
    : listSituationEvents(record.situation_id);
  const stateHistory = prefetched
    ? prefetched.stateHistory.get(record.situation_id) ?? []
    : listSituationStateHistory(record.situation_id);
  const confidenceHistory = prefetched
    ? prefetched.confidenceHistory.get(record.situation_id) ?? []
    : listSituationConfidenceHistory(record.situation_id);
  // Guard: a situation re-founded past its single legitimate founding carries
  // duplicate founding evidence that inflates its headline confidence. Cap the
  // presented score down to the clean single-founding cohort's baseline for the
  // same league + situation_type. `corrupted` then gates the official-confirmation
  // override below so a mis-founded situation is never lifted to 100.
  //
  // The founding-row count is the HIGHER of the live count and the audited
  // historical count, because the two disagree in opposite directions:
  //   • before the retroactive churn cleanup there is no audit row, so the live
  //     count is the only signal (max(0, live) = live — today's behaviour,
  //     unchanged);
  //   • after it, the duplicate `situation_created` rows are gone and the live
  //     count reads 1, which would quietly un-flag a situation that is still
  //     corrupted and hand its inflated headline straight back to customers.
  //     The audit row holds the pre-cleanup count and wins.
  //   • if a situation is somehow re-founded after being audited, the live count
  //     is higher and wins.
  // max() is the safe direction either way: it can only keep the guard firing,
  // never silence it.
  const foundingAudit = prefetched
    ? prefetched.foundingAudit.get(record.situation_id) ?? null
    : getSituationFoundingAudit(record.situation_id);
  const cap = capCorruptedConfidence({
    rawConfidence: snapshot?.confidence.score ?? 0,
    foundingRowCount: Math.max(foundingAudit?.founding_row_count ?? 0, countFoundingRows(events)),
    baseline: confidenceBaselines.get(confidenceBaselineKey(record.league, record.situation_type)),
  });
  const rawConfidence = cap.confidence;
  const lifecycleState = snapshot?.lifecycle_state ?? "watching";
  const hasOfficialConfirmation = (snapshot?.confidence.factors?.official_confirmation ?? 0) > 0;
  const hasContradiction = (snapshot?.confidence.factors?.contradiction_penalty ?? 0) < 0;
  const confidence = resolveHeadlineConfidence({
    rawConfidence,
    corrupted: cap.corrupted,
    lifecycleState,
    hasOfficialConfirmation,
    hasContradiction,
  });
  const escalationScore = snapshot?.escalation_score ?? 0;
  // Every count, time and check below reads the CURRENT EPISODE only: the
  // latest run of evidence with no gap over 72h (situation-episode.ts). The id
  // hash has no time in it, so one situation can hold reports from different
  // weeks; counted together they would read as corroboration. Earlier evidence
  // is returned as earlierSourceTrail and is not counted. Nothing is rewritten.
  const episode = splitSituationEpisode(events);
  const currentEvents = episode.current;
  const latestEvidence = mapLatestEvidence(currentEvents, confidenceHistory);
  const sourceCount = new Set(currentEvents.map((event) => event.source_id).filter(Boolean)).size;
  const rawTimingRows = prefetched
    ? prefetched.rawTimingRows
    : getRawEventTimingRows(events.map((event) => event.raw_event_id), getPipelineDb());
  const sourceTrail = deriveSourceTrail(currentEvents, rawTimingRows);
  const earlierSourceTrail = deriveSourceTrail(episode.earlier, rawTimingRows);
  const distinctRealSources = sourceTrail.length;
  const calibrationSourceCount = new Set(currentEvents
    .filter((event) => event.payload.normalized_event)
    .map((event) => event.source_id)
    .filter(Boolean)).size;
  const lastUpdatedAt = snapshot?.created_at ?? record.created_at;
  const storedPublicConfirmation = prefetched
    ? prefetched.publicConfirmation.get(record.situation_id) ?? null
    : getSituationPublicConfirmation(record.situation_id);
  // A confirmation recorded in an earlier episode confirmed an earlier story.
  const publicConfirmation = storedPublicConfirmation && episode.startedAt
    && storedPublicConfirmation.confirmed_at < episode.startedAt
    ? null
    : storedPublicConfirmation;
  const sourceTiming = deriveSourceTiming(currentEvents, rawTimingRows);
  const historicalCalibration = deriveSituationHistoricalCalibration({
    record,
    snapshot,
    events: currentEvents,
    confidenceHistory,
    sourceCount: calibrationSourceCount,
    comparableSummary: comparableSummaryFor(
      record, events, stateHistory, comparableCorpus, prefetched?.outcomesBySignal),
  });
  const operationalVisibilityScore = computeOperationalVisibilityScore({
    confidence,
    escalationScore,
    lifecycleState,
    evidenceCount: currentEvents.length,
    sourceCount,
    timingPressure: snapshot?.timing_pressure ?? "inactive",
  });

  return {
    id: record.situation_id,
    title: buildSituationTitle(record, currentEvents),
    summary: snapshot?.summary ?? record.semantic_fingerprint,
    sport: record.sport,
    league: record.league,
    teams: [...record.teams],
    players: [...record.players],
    playerEspnId: record.player_espn_id ?? undefined,
    playerJersey: record.player_jersey ?? undefined,
    situationType: record.situation_type,
    lifecycleState,
    lifecycleExplanation: explainLifecycleState(lifecycleState),
    confidence,
    confidenceLabel: confidenceLabel(confidence),
    confidenceFactors: explainConfidenceFactors(snapshot?.confidence.factors ?? emptyFactors(), confidenceHistory, {
      officialSourceInEvidence: sourceTrail.some((entry) => isOfficialSourceEntry(entry.source_id, entry.source_name)),
    }),
    severity: severityLabel(escalationScore),
    escalationScore,
    timingPressure: snapshot?.timing_pressure ?? "inactive",
    operationalVisibilityScore,
    lastUpdatedAt,
    firstSeenAt: record.created_at,
    publicConfirmation: publicConfirmation?.confirmed_at,
    publicConfirmationSource: publicConfirmation?.source_name,
    ...sourceTiming,
    evidenceCount: currentEvents.length,
    sourceCount,
    distinctRealSources,
    sourceTrail,
    episodeStartedAt: episode.startedAt,
    earlierSourceTrail,
    latestEvidence,
    stateHistoryPreview: [...stateHistory]
      .sort((left, right) => compareDesc(left.created_at, right.created_at, left.history_id, right.history_id))
      .slice(0, 5)
      .map(mapStateHistoryPreview),
    confidenceHistoryPreview: [...confidenceHistory]
      .sort((left, right) => compareDesc(left.created_at, right.created_at, left.history_id, right.history_id))
      .slice(0, 5)
      .map(mapConfidenceHistoryPreview),
    replayHash: snapshot?.replay_hash ?? record.canonical_hash,
    ...historicalCalibration,
  };
}

export function explainConfidenceFactors(
  factors: SituationConfidenceFactorBreakdown,
  history: readonly SituationConfidenceHistory[] = [],
  // Rows scored before official_confirmation required an official source still carry the factor (every
  // transaction got it). The sentence is printed only when the story's sources include an official one.
  context: { officialSourceInEvidence?: boolean } = {},
): CanonicalSituationConfidenceFactors {
  const latest = [...history].sort((left, right) => compareDesc(left.created_at, right.created_at, left.history_id, right.history_id))[0];
  const delta = latest && latest.previous_confidence != null
    ? latest.new_confidence - latest.previous_confidence
    : null;
  const increased: string[] = [];
  const decreased: string[] = [];
  const matters: string[] = [];
  const uncertain: string[] = [];

  if (delta != null && delta > 0) increased.push(`Confidence increased by ${Math.round(delta)} points as newer evidence strengthened the read.`);
  if (factors.official_confirmation > 0 && context.officialSourceInEvidence) increased.push("Official confirmation is now part of the evidence set.");
  if (factors.independent_confirmations >= 10) increased.push("Independent confirmations support the same situation.");
  if (factors.market_alignment >= 8) increased.push("Market movement aligns with the reported development.");
  if (factors.validator_agreement >= 8) increased.push("Validator agreement supports the current read.");

  if (delta != null && delta < 0) decreased.push(`Confidence decreased by ${Math.abs(Math.round(delta))} points after the latest evidence update.`);
  if (factors.contradiction_penalty > 0) decreased.push("Contradictory evidence is applying an explicit penalty.");
  if (factors.freshness < 4) decreased.push("Freshness is weak, so the confidence score is restrained.");

  if (factors.source_reliability >= 14) matters.push("Reliable source quality is a meaningful contributor.");
  if (factors.independent_confirmations >= 10) matters.push("Cross-source confirmation is materially supporting confidence.");
  if (factors.market_alignment >= 8) matters.push("Aligned market movement is relevant evidence.");
  if (matters.length === 0) matters.push("The current read depends on a limited evidence set.");

  if (factors.independent_confirmations < 10) uncertain.push("Independent confirmation is still limited.");
  if (factors.validator_agreement < 8) uncertain.push("Validator agreement is not yet strong enough to close the loop.");
  if (factors.contradiction_penalty > 0) uncertain.push("Contradictory evidence still needs resolution.");
  if (uncertain.length === 0) uncertain.push("Remaining uncertainty is low relative to the current evidence.");

  return {
    scores: factors,
    whyConfidenceIncreased: increased.length ? increased : ["No material positive confidence movement is present in the latest history."],
    whyConfidenceDecreased: decreased.length ? decreased : ["No material negative confidence movement is present in the latest history."],
    evidenceThatMattersMost: matters,
    whatRemainsUncertain: uncertain,
  };
}

export function explainLifecycleState(state: SituationLifecycleState): string {
  const explanations: Record<SituationLifecycleState, string> = {
    watching: "Monitor only; evidence is not strong enough to elevate.",
    emerging: "Evidence is forming and should be tracked for confirmation.",
    developing: "Multiple inputs are active, but the situation is still changing.",
    escalating: "Operational attention is warranted because evidence and timing pressure are rising.",
    confirmed: "The situation is supported strongly enough to treat as confirmed.",
    official: "An official source or resolution has closed the verification loop.",
    cooling: "The situation is losing immediacy but remains useful context.",
    resolved: "The situation reached an end state and should not drive new board urgency.",
    archived: "Historical record only; keep it available for replay and audit.",
    invalidated: "The situation was contradicted or failed validation and should not be surfaced as active.",
  };
  return explanations[state];
}

function mapLatestEvidence(
  events: readonly SituationEvent[],
  confidenceHistory: readonly SituationConfidenceHistory[],
): CanonicalSituationEvidencePreview[] {
  const confidenceByEvent = new Map(confidenceHistory.map((item) => [item.event_id, item]));
  return [...events]
    .sort((left, right) => compareDesc(left.recorded_at, right.recorded_at, left.event_id, right.event_id))
    .slice(0, 5)
    .map((event) => {
      const normalizedEvent = event.payload.normalized_event as Record<string, any> | undefined;
      const confidence = confidenceByEvent.get(event.event_id);
      const delta = confidence && confidence.previous_confidence != null
        ? confidence.new_confidence - confidence.previous_confidence
        : null;
      return {
        eventType: String(normalizedEvent?.event_type ?? event.kind),
        sourceType: normalizedEvent?.source_type ? String(normalizedEvent.source_type) : null,
        timestamp: event.recorded_at,
        confidenceDelta: delta,
        marketImpact: summarizeMarketImpact(normalizedEvent?.market_context),
        validatorAgreement: summarizeValidatorAgreement(normalizedEvent, confidence?.factor_breakdown.validator_agreement),
        summary: String(normalizedEvent?.summary ?? event.payload.summary ?? event.kind),
        replayHash: event.replay_hash,
      };
    });
}

function mapStateHistoryPreview(history: SituationStateHistory): CanonicalSituationStateHistoryPreview {
  return {
    previousState: history.previous_state,
    newState: history.new_state,
    reason: history.transition_reason,
    timestamp: history.created_at,
    replayHash: history.replay_hash,
  };
}

function mapConfidenceHistoryPreview(history: SituationConfidenceHistory): CanonicalSituationConfidenceHistoryPreview {
  return {
    previousConfidence: history.previous_confidence,
    newConfidence: history.new_confidence,
    delta: history.previous_confidence == null ? null : history.new_confidence - history.previous_confidence,
    reasons: [...history.reasoning],
    timestamp: history.created_at,
    replayHash: history.replay_hash,
  };
}

function comparableSummaryFor(
  record: CanonicalSituationRecord,
  events: readonly SituationEvent[],
  stateHistory: readonly SituationStateHistory[],
  comparableCorpus: readonly ComparableSituationCorpusRecord[],
  outcomesBySignal?: ReadonlyMap<string, readonly OutcomeRow[]>,
) {
  const target = buildComparableSituationCorpusRecord({ record, events, stateHistory, outcomesBySignal });
  return matchComparableSituations({ target, corpus: comparableCorpus });
}

function computeOperationalVisibilityScore(input: {
  readonly confidence: number;
  readonly escalationScore: number;
  readonly lifecycleState: SituationLifecycleState;
  readonly evidenceCount: number;
  readonly sourceCount: number;
  readonly timingPressure: SituationSnapshot["timing_pressure"];
}): number {
  const lifecycleWeight: Record<SituationLifecycleState, number> = {
    watching: 4,
    emerging: 10,
    developing: 16,
    escalating: 24,
    confirmed: 20,
    official: 16,
    cooling: 6,
    resolved: 0,
    archived: 0,
    invalidated: 0,
  };
  const timingWeight: Record<SituationSnapshot["timing_pressure"], number> = {
    inactive: 0,
    low: 3,
    medium: 7,
    high: 11,
    critical: 14,
  };
  const score =
    input.confidence * 0.34 +
    input.escalationScore * 0.34 +
    lifecycleWeight[input.lifecycleState] +
    timingWeight[input.timingPressure] +
    Math.min(8, input.evidenceCount * 1.5) +
    Math.min(6, input.sourceCount * 2);
  return Math.max(0, Math.min(100, Math.round(score)));
}

function sortCanonicalSituationApiResponses(
  situations: readonly CanonicalSituationApiResponse[],
  orderBy: CanonicalSituationOrderBy,
): CanonicalSituationApiResponse[] {
  return [...situations].sort((left, right) => {
    const primary =
      orderBy === "operational_visibility_score"
        ? right.operationalVisibilityScore - left.operationalVisibilityScore
        : orderBy === "escalation_score"
          ? right.escalationScore - left.escalationScore
          : orderBy === "confidence"
            ? right.confidence - left.confidence
            : compareDesc(left.lastUpdatedAt, right.lastUpdatedAt, left.id, right.id);
    return primary ||
      compareDesc(left.lastUpdatedAt, right.lastUpdatedAt, left.id, right.id) ||
      left.id.localeCompare(right.id);
  });
}

/** A situation type as a reader would say it. Never an internal term. */
export const PLAIN_SITUATION_TYPE: Record<string, string> = {
  injury: "injury",
  lineup: "lineup update",
  roster: "roster move",
  market: "line move",
  weather: "weather update",
  scheme: "scheme note",
  operator_note: "team news",
};

/** Placeholder subjects the processor writes when a feed names nobody. */
const PLACEHOLDER_SUBJECT = /^(player|team|unknown)$/i;

/**
 * The event a headline describes, without its subject: "coaching firing" out
 * of "LAC — coaching firing" or "Player (LAC) — coaching firing". Undefined
 * when the headline has no "<subject> — <event>" shape.
 */
export function plainEventFromHeadline(headline: unknown): string | undefined {
  if (typeof headline !== "string") return undefined;
  const m = headline.match(/^[^—–]{1,80}?\s[—–-]\s(.{3,80})$/);
  const event = m?.[1]?.trim().replace(/[.\s]+$/, "");
  return event || undefined;
}

/**
 * "Josh Allen injury" when a player resolved; otherwise "<TEAM>: <plain event>"
 * ("LAC: coaching firing"), the event read from the founding evidence's own
 * headline, else the plain type ("LAC: team news"). Never "<TEAM> operator
 * note", never a placeholder "Player".
 */
export function buildSituationTitle(
  record: Pick<CanonicalSituationRecord, "players" | "teams" | "league" | "situation_type">,
  events: readonly Pick<SituationEvent, "kind" | "payload">[] = [],
): string {
  const player = record.players.find((name) => name && !PLACEHOLDER_SUBJECT.test(name.trim()));
  const typeLabel = PLAIN_SITUATION_TYPE[record.situation_type] ?? record.situation_type.replace(/_/g, " ");
  const evidenceHeadline = events
    .filter((event) => event.kind !== "snapshot_created")
    .map((event) => (event.payload?.normalized_event as Record<string, unknown> | undefined)?.summary)
    .find((summary) => typeof summary === "string" && summary.trim());
  const event = record.situation_type === "operator_note"
    ? plainEventFromHeadline(evidenceHeadline) ?? typeLabel
    : typeLabel;
  if (player) return record.situation_type === "operator_note" ? `${player}: ${event}` : `${player} ${typeLabel}`;
  const team = record.teams.filter(Boolean).join(" / ") || record.league;
  return `${team}: ${event}`;
}

function summarizeMarketImpact(marketContext: any): string | null {
  if (!marketContext || typeof marketContext !== "object") return null;
  const market = marketContext.market ? String(marketContext.market) : "market";
  const delta = Number(marketContext.delta);
  if (!Number.isFinite(delta) || delta === 0) return `${market} context attached without material movement`;
  const direction = marketContext.direction ? String(marketContext.direction) : delta > 0 ? "up" : "down";
  return `${market} moved ${Math.abs(delta)} ${direction}`;
}

function summarizeValidatorAgreement(normalizedEvent: Record<string, any> | undefined, score: number | undefined): string | null {
  if (normalizedEvent?.source_type === "validator") return "Validator evidence attached";
  if (typeof score === "number" && score >= 8) return "Validator agreement supports the read";
  if (typeof score === "number" && score > 0) return "Validator agreement is partial";
  return null;
}

function confidenceLabel(score: number): string {
  if (score >= 85) return "very high";
  if (score >= 70) return "high";
  if (score >= 50) return "medium";
  if (score >= 30) return "low";
  return "watch";
}

function severityLabel(escalationScore: number): CanonicalSituationApiResponse["severity"] {
  if (escalationScore >= 85) return "critical";
  if (escalationScore >= 70) return "high";
  if (escalationScore >= 40) return "medium";
  return "low";
}

function emptyFactors(): SituationConfidenceFactorBreakdown {
  return {
    source_reliability: 0,
    independent_confirmations: 0,
    market_alignment: 0,
    validator_agreement: 0,
    official_confirmation: 0,
    freshness: 0,
    contradiction_penalty: 0,
  };
}

function compareDesc(leftTimestamp: string, rightTimestamp: string, leftId: string, rightId: string): number {
  return rightTimestamp.localeCompare(leftTimestamp) || leftId.localeCompare(rightId);
}

function normalizeUpper(value: string | undefined): string | undefined {
  return value ? value.toUpperCase() : undefined;
}

function sanitizeLimit(limit: number | undefined): number {
  if (limit == null) return 100;
  if (!Number.isFinite(limit)) return 100;
  return Math.max(0, Math.min(Math.floor(limit), 250));
}

export function isActiveLifecycleState(state: SituationLifecycleState | string | null | undefined): boolean {
  return ACTIVE_LIFECYCLE_STATES.has(state as SituationLifecycleState);
}
