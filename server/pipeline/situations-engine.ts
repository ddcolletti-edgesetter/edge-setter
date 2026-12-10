import { computeCanonicalHash } from "./canonical-hash";
import {
  computeSituationConfidence,
  type SituationConfidenceInput,
} from "./situations-confidence";
import type {
  NormalizedEvent,
  Situation,
  SituationConfidenceHistory,
  SituationEvent,
  SituationSnapshot,
  SituationStateHistory,
} from "./situations-contract";
import { canonicalSituationFingerprint, generateCanonicalSituationId, generateEpisodeSituationId } from "./situations-hash";
import { chooseEpisodeTarget, episodeGapMsForType, episodeTimeMs } from "./situation-episode";
import { matchSituation, type SituationMatchResult } from "./situations-matching";
import { createSituationSnapshot } from "./situations-snapshot";
import { buildSituationEvidenceLineage } from "./situations-lineage";
import {
  appendSituationConfidenceHistory,
  appendSituationEvent,
  appendSituationSnapshot,
  appendSituationStateHistory,
  buildSituationEvent,
  createHistoryId,
  getLatestSituationSnapshot,
  insertSituation,
  listSituationFamilyEvidence,
  listSituationsForMatching,
  summarizeSituationEvidence,
} from "./situations-store";
import { transitionSituationLifecycle, type SituationLifecycleTrigger } from "./situations-lifecycle";

export interface CanonicalSituationEvolutionInput {
  readonly event: NormalizedEvent;
  readonly confidence_input: SituationConfidenceInput;
  readonly lifecycle_trigger?: SituationLifecycleTrigger;
  /**
   * ESPN athlete id passenger for a newly-founded situation's primary player.
   * Used only when building a fresh Situation (a matched situation keeps its own
   * founding id). Never embedded in the hashed NormalizedEvent, so replay hashes
   * are unaffected.
   */
  readonly player_espn_id?: string | null;
  /**
   * Jersey number passenger for a newly-founded situation's primary player,
   * carried parallel to {@link player_espn_id}. Same rules: build-only, and
   * never embedded in the hashed NormalizedEvent.
   */
  readonly player_jersey?: string | null;
}

export interface CanonicalSituationEvolutionResult {
  readonly situation: Situation;
  readonly matched: boolean;
  readonly match: SituationMatchResult;
  readonly event: SituationEvent;
  readonly confidence_history: SituationConfidenceHistory;
  readonly state_history: SituationStateHistory;
  readonly snapshot: SituationSnapshot;
}

export function evolveCanonicalSituation(input: CanonicalSituationEvolutionInput): CanonicalSituationEvolutionResult {
  const candidates = listSituationsForMatching({
    league: input.event.league,
    situation_type: input.event.situation_type,
    limit: 150,
  });
  const match = matchSituation(input.event, candidates);
  const matched = Boolean(match.matched_situation);
  let situation: Situation;
  if (match.matched_situation) {
    situation = match.matched_situation;
  } else {
    const built = buildSituationFromNormalizedEvent(input.event, input.player_espn_id ?? null, input.player_jersey ?? null);
    const resolved = resolveMissSituationId(input.event, built);
    situation = resolved.situation_id === built.situation_id ? built : { ...built, situation_id: resolved.situation_id };
    insertSituation(situation);
    if (resolved.minted) {
      console.log(
        `[situations] episode_minted league=${input.event.league} type=${input.event.situation_type}` +
        ` family=${built.canonical_hash.slice(0, 8)} prev=${resolved.minted.prev_id}` +
        ` gap_h=${Math.round(resolved.minted.distance_ms / 360_000) / 10}`,
      );
    }
  }

  const previousSnapshot = getLatestSituationSnapshot(situation.situation_id);

  // situation_created is a founding event: exactly one per situation_id, ever.
  // A situation we matched into already exists, and so does one that somehow
  // already has a snapshot, so both record evidence as situation_matched.
  // public-confirmation.ts reads the single situation_created event to decide
  // whether a situation was broken by a wire source, so a second one on an
  // existing situation would both bloat the log and corrupt that lookup.
  const situationAlreadyExisted = matched || previousSnapshot != null;

  const evidenceLineage = buildSituationEvidenceLineage(input.event);
  const evidenceEvent = appendSituationEvent(buildSituationEvent({
    situation_id: situation.situation_id,
    kind: situationAlreadyExisted ? "situation_matched" : "situation_created",
    raw_event_id: input.event.raw_event_id,
    normalized_event_id: input.event.normalized_event_id,
    source_id: input.event.source_id,
    observed_at: input.event.occurred_at,
    recorded_at: input.event.received_at,
    payload: {
      normalized_event: input.event,
      evidence_lineage: evidenceLineage,
      match_confidence: match.match_confidence,
      match_reasoning: match.reasoning_breakdown,
    },
  }));

  const confidence = computeSituationConfidence(input.confidence_input);
  const confidenceHistory = appendSituationConfidenceHistory(buildConfidenceHistory({
    situation_id: situation.situation_id,
    previous_confidence: previousSnapshot?.confidence.score ?? null,
    confidence,
    event_id: evidenceEvent.event_id,
  }));

  // Evidence depth is measured AFTER the current evidence event is appended
  // (above), so this reflects it. evidence_count is distinct observations and
  // distinct_source_count is independent sources — both deduped, so repeated
  // re-polls of the same report no longer inflate the lifecycle inputs.
  const evidence = summarizeSituationEvidence(situation.situation_id);

  const lifecycle = transitionSituationLifecycle({
    current_state: previousSnapshot?.lifecycle_state ?? null,
    trigger: (input.lifecycle_trigger === "official_confirmation" && !matched)
      ? defaultLifecycleTrigger(input.event)
      : (input.lifecycle_trigger ?? defaultLifecycleTrigger(input.event)),
    confidence: confidence.score,
    evidence_count: evidence.evidenceCount,
    distinct_source_count: evidence.distinctSourceCount,
    hours_since_latest_evidence: hoursBetween(input.event.occurred_at, input.event.received_at),
    official: input.event.event_type === "official_resolution",
    contradiction_count: confidence.factors.contradiction_penalty > 0 ? 1 : 0,
  });

  const stateHistory = appendSituationStateHistory(buildStateHistory({
    situation_id: situation.situation_id,
    previous_state: previousSnapshot?.lifecycle_state ?? null,
    new_state: lifecycle.new_state,
    transition_reason: lifecycle.transition_reason,
    trigger_event_id: evidenceEvent.event_id,
    metadata: lifecycle.metadata,
    created_at: input.event.received_at,
  }));

  // A snapshot is the situation's published state. When an event moves none of
  // the four fields that state is made of, the snapshot it would write is the
  // same story told twice: it carries a different hash only because a new
  // evidence id got appended to the list. Those near-identical rows (plus a
  // snapshot_created event each) are what grew situation_events to ~1.1GB and
  // crash-looped /api/v2/situations, so we don't write them. The evidence,
  // confidence and state trails above are still recorded in full, which is
  // what matching, lifecycle and the audit log actually read.
  //
  // Only a matched situation can land here: a freshly founded one has no
  // previous snapshot, so its first snapshot is always written.
  const escalationScore = Math.round(deriveEscalationScore(confidence.score, lifecycle.new_state));
  const snapshotUnchanged = previousSnapshot != null
    && previousSnapshot.lifecycle_state === lifecycle.new_state
    && previousSnapshot.confidence.score === confidence.score
    && previousSnapshot.summary === input.event.summary
    && previousSnapshot.escalation_score === escalationScore;

  // Carry the still-current snapshot forward so callers always see the
  // situation's live state, whether or not this event minted a new one.
  let snapshot: SituationSnapshot;

  if (snapshotUnchanged) {
    snapshot = previousSnapshot!;
  } else {
    snapshot = appendSituationSnapshot(createSituationSnapshot({
      situation_id: situation.situation_id,
      lifecycle_state: lifecycle.new_state,
      confidence,
      summary: input.event.summary,
      escalation_score: escalationScore,
      timing_pressure: deriveTimingPressure(input.event, confidence.score),
      evidence_event_ids: [...(previousSnapshot?.evidence_event_ids ?? []), evidenceEvent.event_id],
      previous_snapshot_hash: previousSnapshot?.replay_hash ?? null,
      created_at: input.event.received_at,
    }));

    appendSituationEvent(buildSituationEvent({
      situation_id: situation.situation_id,
      kind: "snapshot_created",
      raw_event_id: input.event.raw_event_id,
      normalized_event_id: input.event.normalized_event_id,
      source_id: "canonical_situation_engine",
      observed_at: input.event.received_at,
      recorded_at: input.event.received_at,
      payload: {
        snapshot_id: snapshot.snapshot_id,
        snapshot_replay_hash: snapshot.replay_hash,
        evidence_lineage: evidenceLineage,
        confidence_history_id: confidenceHistory.history_id,
        state_history_id: stateHistory.history_id,
      },
    }));
  }

  return {
    situation,
    matched,
    match,
    event: evidenceEvent,
    confidence_history: confidenceHistory,
    state_history: stateHistory,
    snapshot,
  };
}

/** Env kill switch: SITUATION_EPISODE_IDS=off restores the time-free base id on every miss. Read per call. */
export function situationEpisodeIdsEnabled(): boolean {
  return String(process.env.SITUATION_EPISODE_IDS ?? "").trim().toLowerCase() !== "off";
}

const EPISODE_RESOLVER_WARN_MS = 250;

/**
 * Miss path only (matchSituation found nothing): which situation id a new
 * event's row goes under.
 *
 * The base id has no time in it, so before this a missed event with a known
 * identity folded into that identity's row however old it was (INSERT OR
 * IGNORE). Now:
 *   - no family row (no row with this canonical_hash): the base id, unchanged;
 *   - else the family row whose evidence is nearest the event's time
 *     (occurred_at, else received_at) is reused when within the type's episode
 *     gap (exactly the gap still joins), otherwise a new episode id is minted
 *     from the base fingerprint and this event's normalized_event_id.
 *
 * `minted` is set only when the returned id has no row yet, i.e. this event
 * founds it. A replay of a founding event finds its own evidence at distance 0
 * and reuses the row, so it never logs. The match path is untouched: a score
 * >= 0.62 still joins whatever row it matched, however old.
 */
export function resolveMissSituationId(
  event: NormalizedEvent,
  base: Situation,
): { situation_id: string; minted: { prev_id: string; distance_ms: number } | null } {
  const baseResult = { situation_id: base.situation_id, minted: null };
  if (!situationEpisodeIdsEnabled()) return baseResult;

  const startedAt = performance.now();
  const family = listSituationFamilyEvidence(base.canonical_hash);
  if (family.length === 0) return baseResult;

  const eventMs = episodeTimeMs({ observed_at: event.occurred_at, recorded_at: event.received_at });
  const evidenceRows = family.reduce((n, row) => n + row.evidence.length, 0);
  const choice = eventMs == null ? null : chooseEpisodeTarget(
    family.map((row) => ({
      situation_id: row.situation_id,
      created_at: row.created_at,
      evidence_ms: row.evidence.map(episodeTimeMs).filter((t): t is number => t != null),
    })),
    eventMs,
    episodeGapMsForType(event.situation_type),
  );

  const elapsed = performance.now() - startedAt;
  if (elapsed > EPISODE_RESOLVER_WARN_MS) {
    console.warn(
      `[situations] episode_resolver_slow ms=${Math.round(elapsed)} league=${event.league} type=${event.situation_type}` +
      ` family=${base.canonical_hash.slice(0, 8)} family_rows=${family.length} evidence_rows=${evidenceRows}`,
    );
  }

  // An event with no usable time, or a family none of whose rows can be
  // placed in time, keeps the old behaviour rather than guessing.
  if (choice == null || choice.nearest_id == null || choice.distance_ms == null) return baseResult;
  if (choice.reuse_id != null) return { situation_id: choice.reuse_id, minted: null };

  const episodeId = generateEpisodeSituationId(base, event.normalized_event_id);
  const exists = family.some((row) => row.situation_id === episodeId);
  return {
    situation_id: episodeId,
    minted: exists ? null : { prev_id: choice.nearest_id, distance_ms: choice.distance_ms },
  };
}

export function buildSituationFromNormalizedEvent(event: NormalizedEvent, playerEspnId: string | null = null, playerJersey: string | null = null): Situation {
  const identity = {
    sport: event.sport,
    league: event.league,
    teams: event.teams,
    players: event.players,
    situation_type: event.situation_type,
    semantic_fingerprint: event.semantic_fingerprint,
  };

  return {
    situation_id: generateCanonicalSituationId(identity),
    canonical_hash: canonicalSituationFingerprint(identity),
    sport: event.sport,
    league: event.league,
    game_id: event.game_id,
    teams: [...event.teams].sort(),
    players: [...event.players].sort(),
    // Display passengers only — intentionally excluded from `identity` above so the
    // canonical hash / situation id are unchanged by them.
    player_espn_id: playerEspnId,
    player_jersey: playerJersey,
    situation_type: event.situation_type,
    semantic_fingerprint: event.semantic_fingerprint,
    created_from_event_id: event.normalized_event_id,
    created_at: event.received_at,
  };
}

function buildConfidenceHistory(input: {
  readonly situation_id: string;
  readonly previous_confidence: number | null;
  readonly confidence: ReturnType<typeof computeSituationConfidence>;
  readonly event_id: string;
}): SituationConfidenceHistory {
  const payload = {
    situation_id: input.situation_id,
    previous_confidence: input.previous_confidence,
    new_confidence: input.confidence.score,
    factor_breakdown: input.confidence.factors,
    reasoning: input.confidence.reasoning,
    event_id: input.event_id,
    created_at: input.confidence.computed_at,
  };

  return {
    ...payload,
    history_id: createHistoryId("sch", payload),
    replay_hash: computeCanonicalHash(payload),
  };
}

function buildStateHistory(input: Omit<SituationStateHistory, "history_id" | "replay_hash">): SituationStateHistory {
  return {
    ...input,
    history_id: createHistoryId("ssh", input),
    replay_hash: computeCanonicalHash(input),
  };
}

function defaultLifecycleTrigger(event: NormalizedEvent): SituationLifecycleTrigger {
  if (event.event_type === "official_resolution") return "official_confirmation";
  if (event.event_type === "market_reaction" || event.situation_type === "market") return "market_reaction";
  if (event.event_type === "validator_update") return "validator_confirmation";
  return "evidence_added";
}

function hoursBetween(leftIso: string, rightIso: string): number {
  const left = Date.parse(leftIso);
  const right = Date.parse(rightIso);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return 0;
  return Math.max(0, Math.round(Math.abs(right - left) / 36e5));
}

function deriveEscalationScore(confidence: number, state: string): number {
  const stateBonus: Record<string, number> = {
    watching: 0,
    emerging: 8,
    developing: 16,
    escalating: 28,
    confirmed: 22,
    official: 12,
    cooling: -12,
    resolved: -20,
    archived: -35,
    invalidated: -45,
  };
  return Math.max(0, Math.min(100, confidence + (stateBonus[state] ?? 0)));
}

function deriveTimingPressure(event: NormalizedEvent, confidence: number): SituationSnapshot["timing_pressure"] {
  if (event.market_context?.delta && Math.abs(event.market_context.delta) >= 2 && confidence >= 75) return "critical";
  if (event.market_context?.delta && Math.abs(event.market_context.delta) >= 1) return "high";
  if (event.game_id && confidence >= 65) return "medium";
  if (confidence >= 40) return "low";
  return "inactive";
}
