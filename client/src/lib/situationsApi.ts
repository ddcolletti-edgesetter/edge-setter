import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { apiRequest } from "./queryClient";
import { firstLoadRetryDelay } from "./firstLoadRetry";
import type { Sport } from "./leagueModifiers";

const REFRESH_MS = 60_000;

export type CanonicalSituationLifecycleState =
  | "watching"
  | "emerging"
  | "developing"
  | "escalating"
  | "confirmed"
  | "official"
  | "cooling"
  | "resolved"
  | "archived"
  | "invalidated";

export type CanonicalSituationOrderBy =
  | "operational_visibility_score"
  | "escalation_score"
  | "confidence"
  | "updated_at";

export interface CanonicalSituationConfidenceFactors {
  scores: {
    source_reliability: number;
    independent_confirmations: number;
    market_alignment: number;
    validator_agreement: number;
    official_confirmation: number;
    freshness: number;
    contradiction_penalty: number;
  };
  whyConfidenceIncreased: string[];
  whyConfidenceDecreased: string[];
  evidenceThatMattersMost: string[];
  whatRemainsUncertain: string[];
}

export interface CanonicalSituationEvidencePreview {
  eventType: string;
  sourceType: string | null;
  timestamp: string;
  confidenceDelta: number | null;
  marketImpact: string | null;
  validatorAgreement: string | null;
  summary: string;
  replayHash: string;
}

export interface CanonicalSituationStateHistoryPreview {
  previousState: CanonicalSituationLifecycleState | null;
  newState: CanonicalSituationLifecycleState;
  reason: string;
  timestamp: string;
  replayHash: string;
}

export interface CanonicalSituationConfidenceHistoryPreview {
  previousConfidence: number | null;
  newConfidence: number;
  delta: number | null;
  reasons: string[];
  timestamp: string;
  replayHash: string;
}

export interface CanonicalSituation {
  id: string;
  title: string;
  summary: string;
  sport: string;
  league: Sport;
  teams: string[];
  players: string[];
  playerEspnId?: string;
  playerJersey?: string;
  situationType: string;
  lifecycleState: CanonicalSituationLifecycleState;
  lifecycleExplanation: string;
  confidence: number;
  confidenceLabel: string;
  confidenceFactors: CanonicalSituationConfidenceFactors;
  severity: "low" | "medium" | "high" | "critical";
  escalationScore: number;
  timingPressure: "inactive" | "low" | "medium" | "high" | "critical";
  operationalVisibilityScore: number;
  lastUpdatedAt: string;
  firstSeenAt: string;
  publicConfirmation?: string;
  detectionLeadMinutes?: number;
  publicConfirmationSource?: string;
  evidenceCount: number;
  sourceCount: number;
  /**
   * Distinct source_ids excluding the engine's own snapshot events. Optional:
   * a payload from a server older than this field omits it, and the board then
   * treats the story as not yet multi-source (see consensusIsBacked).
   */
  distinctRealSources?: number;
  latestEvidence: CanonicalSituationEvidencePreview[];
  stateHistoryPreview: CanonicalSituationStateHistoryPreview[];
  confidenceHistoryPreview: CanonicalSituationConfidenceHistoryPreview[];
  replayHash: string;
  historicalPatternLabel?: string;
  historicalPatternConfidence?: string;
  historicalPatternBasis?: string[];
  comparableStoryType?: string;
  sourceTimingProfile?: string;
  sourceReliabilityBasis?: string;
  marketReactionWindow?: string;
  confirmationSignals?: string[];
  weakeningSignals?: string[];
  calibrationSummary?: string;
  calibrationLimitations?: string[];
}

export interface FetchCanonicalSituationsOptions {
  league?: Sport;
  sport?: string;
  situationType?: string;
  lifecycleState?: CanonicalSituationLifecycleState;
  activeOnly?: boolean;
  limit?: number;
  orderBy?: CanonicalSituationOrderBy;
  poll?: boolean;
}

interface CanonicalSituationsResponse {
  count: number;
  situations: CanonicalSituation[];
}

export async function fetchCanonicalSituations(
  options: FetchCanonicalSituationsOptions = {},
  signal?: AbortSignal,
): Promise<CanonicalSituation[]> {
  const params = new URLSearchParams();
  if (options.league) params.set("league", options.league);
  if (options.sport) params.set("sport", options.sport);
  if (options.situationType) params.set("situationType", options.situationType);
  if (options.lifecycleState) params.set("lifecycle_state", options.lifecycleState);
  if (options.activeOnly) params.set("activeOnly", "true");
  params.set("limit", String(options.limit ?? 100));
  params.set("orderBy", options.orderBy ?? "operational_visibility_score");

  const res = await apiRequest("GET", `/api/v2/situations?${params.toString()}`, undefined, undefined, { signal });
  const data = (await res.json()) as CanonicalSituationsResponse;
  return rankCanonicalSituations(data.situations ?? [], options.orderBy ?? "operational_visibility_score");
}

export function useCanonicalSituations(options: FetchCanonicalSituationsOptions = {}) {
  const [situations, setSituations] = useState<CanonicalSituation[]>([]);
  const [loading, setLoading] = useState(true);
  const [isLive, setIsLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttempt = useRef(0);
  // True once an answer with situations in it has arrived.
  const hasRows = useRef(false);
  // See useLeagueSignals: a request resolving under an older generation
  // belongs to an unmounted hook and must not set state or schedule a retry.
  const generation = useRef(0);
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  const refresh = useCallback(async () => {
    if (abortRef.current) abortRef.current.abort();
    if (retryRef.current) { clearTimeout(retryRef.current); retryRef.current = null; }
    const gen = generation.current;
    const controller = new AbortController();
    abortRef.current = controller;
    let failed = false;
    let empty = false;
    try {
      const next = await fetchCanonicalSituations(optionsRef.current, controller.signal);
      if (gen !== generation.current || controller.signal.aborted) return;
      setSituations(next);
      setIsLive(next.length > 0);
      setError(null);
      if (next.length > 0) hasRows.current = true;
      empty = next.length === 0;
    } catch {
      // Cancelled by unmount or by a newer refresh: nothing to report. Keyed
      // on our own controller, not err.name: fetchWithTimeout's 12s timeout
      // also throws an AbortError, and that one is a failure to retry.
      if (gen !== generation.current || controller.signal.aborted) return;
      failed = true;
      // Keep the last good answer: one failed refresh (a deploy restart, a
      // slow cold cache) must not wipe a board that already loaded.
      setIsLive(false);
      setError("Canonical situations unavailable; using existing signal feed.");
    }
    // No situations yet: retry on the firstLoadRetry schedule. A failure
    // retries on every board. An empty answer retries on boards that don't
    // poll (NFL/NBA/MLB pass poll: false): /api/v2/situations answers a cold
    // cache miss with 200 and an EMPTY payload once its 9s build wait runs out
    // (situations-cache.ts, state "timeout"). Polling boards get their 60s poll.
    const needsRetry = !hasRows.current && (failed || (empty && optionsRef.current.poll === false));
    const delay = needsRetry ? firstLoadRetryDelay(retryAttempt.current) : null;
    // `loading` means "no settled answer yet" (see useLeagueSignals). Any
    // answer settles it, an empty list included. A failure settles it only
    // once the retries run out.
    if (!failed || delay === null) setLoading(false);
    if (!needsRetry) {
      if (hasRows.current) retryAttempt.current = 0;
      return;
    }
    if (delay === null) return;
    retryAttempt.current += 1;
    retryRef.current = setTimeout(() => {
      retryRef.current = null;
      if (gen === generation.current) void refreshRef.current();
    }, delay);
  }, []);
  refreshRef.current = refresh;

  useEffect(() => {
    generation.current += 1;
    refresh();
    if (options.poll !== false) {
      timerRef.current = setInterval(refresh, REFRESH_MS);
    }
    return () => {
      generation.current += 1;
      if (timerRef.current) clearInterval(timerRef.current);
      if (retryRef.current) { clearTimeout(retryRef.current); retryRef.current = null; }
      if (abortRef.current) abortRef.current.abort();
    };
  }, [refresh]);

  return { situations, loading, isLive, error, refresh };
}

export function filterCanonicalSituations(
  situations: readonly CanonicalSituation[],
  filters: {
    league?: Sport;
    situationType?: string | null;
    lifecycleState?: CanonicalSituationLifecycleState | null;
    activeOnly?: boolean;
  },
): CanonicalSituation[] {
  return situations.filter((situation) =>
    (!filters.league || situation.league === filters.league) &&
    (!filters.situationType || normalizeSituationType(situation.situationType) === normalizeSituationType(filters.situationType)) &&
    (!filters.lifecycleState || situation.lifecycleState === filters.lifecycleState) &&
    (!filters.activeOnly || isActiveCanonicalSituation(situation)),
  );
}

export function rankCanonicalSituations(
  situations: readonly CanonicalSituation[],
  orderBy: CanonicalSituationOrderBy = "operational_visibility_score",
): CanonicalSituation[] {
  return [...situations].sort((left, right) => {
    const primary =
      orderBy === "confidence"
        ? right.confidence - left.confidence
        : orderBy === "escalation_score"
          ? right.escalationScore - left.escalationScore
          : orderBy === "updated_at"
            ? right.lastUpdatedAt.localeCompare(left.lastUpdatedAt)
            : right.operationalVisibilityScore - left.operationalVisibilityScore;
    return primary ||
      right.lastUpdatedAt.localeCompare(left.lastUpdatedAt) ||
      left.id.localeCompare(right.id);
  });
}

export function isActiveCanonicalSituation(situation: CanonicalSituation) {
  return !["resolved", "archived", "invalidated"].includes(situation.lifecycleState);
}

/**
 * Public "EdgeSetter Edge" showcase threshold, in minutes.
 *
 * A story earns the prominent EdgeSetter Edge badge only when we detected it at
 * least this many minutes before the public wire confirmed it. This is
 * DELIBERATELY the same value as the internal deltaMinutes SLO floor
 * (scripts/check-delta-minutes.mjs, .github/workflows/delta-minutes-slo.yml,
 * docs/delta-minutes-monitoring.md) — so the public claim never advertises a
 * lead we would not also hold ourselves to internally. Keep these in sync: if
 * you change the SLO floor, change this too. Leads under this threshold also sit
 * within the ~5-min ingestion-poll noise floor, so they are not showcased.
 */
export const EDGE_SHOWCASE_THRESHOLD_MINUTES = 10;

/**
 * Whether a story qualifies for the public EdgeSetter Edge badge.
 *
 * Eligibility requires all of:
 *   - it originated from our own early detection — `detectionLeadMinutes` is only
 *     set by the server when EdgeSetter saw the story before any wire/official
 *     source (see server/pipeline/public-confirmation.ts guards), so a present
 *     value already means "we were first";
 *   - the measured lead is >= EDGE_SHOWCASE_THRESHOLD_MINUTES;
 *   - it is backed by a real public-confirmation timestamp (never an estimate).
 *
 * ALL stories still publish regardless — this only decides whether the extra
 * badge is shown.
 */
export function isEdgeShowcaseEligible(
  situation: Pick<CanonicalSituation, "detectionLeadMinutes" | "publicConfirmation">,
): boolean {
  return (
    typeof situation.detectionLeadMinutes === "number" &&
    situation.detectionLeadMinutes >= EDGE_SHOWCASE_THRESHOLD_MINUTES &&
    !!situation.publicConfirmation
  );
}

export function isCoolingCanonicalSituation(situation: CanonicalSituation) {
  return ["cooling", "resolved", "archived", "invalidated"].includes(situation.lifecycleState);
}

export function canonicalLifecycleLabel(state: CanonicalSituationLifecycleState) {
  const labels: Record<CanonicalSituationLifecycleState, string> = {
    watching: "Watching",
    emerging: "Emerging",
    developing: "Developing",
    escalating: "Escalating",
    confirmed: "Confirmed",
    official: "Official",
    cooling: "Cooling",
    resolved: "Resolved",
    archived: "Archived",
    invalidated: "Invalidated",
  };
  return labels[state];
}

export function canonicalOperationalState(state: CanonicalSituationLifecycleState) {
  if (state === "watching" || state === "emerging") return "monitoring";
  if (state === "developing") return "developing";
  if (state === "escalating") return "escalated";
  if (state === "confirmed") return "verified";
  if (state === "official") return "official";
  return "cooling";
}

export function canonicalConfidenceSummary(situation: CanonicalSituation) {
  const support = situation.confidenceFactors.evidenceThatMattersMost[0];
  const uncertainty = situation.confidenceFactors.whatRemainsUncertain[0];
  return [support, uncertainty].filter(Boolean).join(" / ") || situation.lifecycleExplanation;
}

export function canonicalEvidenceSummary(situation: CanonicalSituation) {
  const latest = situation.latestEvidence.find((event) => event.summary) ?? situation.latestEvidence[0];
  if (!latest) return `${situation.evidenceCount} evidence events tracked`;
  return latest.summary;
}

export function canonicalUncertaintySummary(situation: CanonicalSituation) {
  return situation.confidenceFactors.whatRemainsUncertain[0] ?? "No major uncertainty called out.";
}

export function normalizeSituationType(value?: string | null) {
  return (value ?? "").toLowerCase().replace(/_/g, " ").trim();
}

export async function fetchCanonicalSituation(id: string): Promise<CanonicalSituation | null> {
  try {
    const res = await apiRequest("GET", `/api/v2/situations/${encodeURIComponent(id)}`);
    if (!res.ok) return null;
    return (await res.json()) as CanonicalSituation;
  } catch {
    return null;
  }
}

export function useCanonicalSituation(id: string) {
  const [situation, setSituation] = useState<CanonicalSituation | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest("GET", `/api/v2/situations/${encodeURIComponent(id)}`);
      if (res.status === 404) {
        setSituation(null);
        setNotFound(true);
        setError(null);
      } else if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      } else {
        const data = (await res.json()) as CanonicalSituation;
        setSituation(data);
        setNotFound(false);
        setError(null);
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") return;
      setSituation(null);
      setNotFound(false);
      setError("Story unavailable.");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { situation, loading, notFound, error, refresh };
}
