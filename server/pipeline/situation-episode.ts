/**
 * A situation's current episode: the latest run of its evidence with no gap
 * longer than EPISODE_GAP_MS between consecutive events.
 *
 * Why: a situation id is a hash with no time in it (situations-hash.ts), so an
 * event that fails matching can land on the id of a months-old situation, and
 * INSERT OR IGNORE folds it in. One "DEN operator_note" bucket then holds
 * insiders from different weeks, and every count over the whole span reads
 * them as corroborating each other. Nothing is rewritten: this view is applied
 * where the counts are read (situations-api.ts, summarizeSituationEvidence,
 * public-confirmation.ts). Evidence from earlier episodes stays available as
 * "earlier reports" and is never counted toward the headline.
 *
 * An event's time is observed_at (the normalized event's occurred_at: the
 * source's own time when the adapter has one, else our ingest time), falling
 * back to recorded_at. The same clock the engine's evidence summary reads.
 *
 * Evidence = the founding/joining rows (situation_created, situation_matched),
 * one per raw event. Engine rows (snapshots, state/confidence changes) do not
 * open or extend an episode.
 */

/** One constant today. A per-type map can replace it later. */
export const EPISODE_GAP_MS = 72 * 60 * 60_000;

/**
 * The episode gap for a situation type. Every type uses EPISODE_GAP_MS today;
 * this is the seam a per-type map would replace. Read by the engine's miss-path
 * episode resolver only; the read-time split above keeps EPISODE_GAP_MS.
 */
export function episodeGapMsForType(_situationType: string): number {
  return EPISODE_GAP_MS;
}

export interface EpisodeFamilyRow {
  readonly situation_id: string;
  readonly created_at: string;
  /** Evidence times on the episode clock (episodeTimeMs), any order. */
  readonly evidence_ms: readonly number[];
}

export interface EpisodeTargetChoice {
  /** The family row to reuse, or null to mint a new episode id. */
  readonly reuse_id: string | null;
  /** The family row nearest the event, whether reused or not. */
  readonly nearest_id: string | null;
  /** |event - nearest evidence| in ms, or null with no family/timed evidence. */
  readonly distance_ms: number | null;
}

/**
 * Which existing family row, if any, a missed event belongs to. Pure.
 *
 * Nearest, not latest: the family row with evidence nearest in absolute time
 * to the event. Re-processing an old event finds its own evidence at distance
 * 0 and lands where it landed the first time; a late or out-of-order event
 * joins the episode it falls inside instead of founding a spurious one.
 *
 * A distance of exactly gapMs reuses the row: the same comparator as
 * currentEpisodeStartMs, which breaks only on a gap strictly over gapMs.
 * Ties on distance: older created_at, then the lexicographically smaller id.
 *
 * A family row with no timed evidence is placed at its created_at (the
 * founding event's received_at), so a row we cannot read is never skipped.
 */
export function chooseEpisodeTarget(
  family: readonly EpisodeFamilyRow[],
  eventMs: number,
  gapMs: number,
): EpisodeTargetChoice {
  let best: { id: string; createdAt: string; distance: number } | null = null;
  for (const row of family) {
    let times = row.evidence_ms.filter((t) => Number.isFinite(t));
    if (times.length === 0) {
      const created = toMs(row.created_at);
      times = created == null ? [] : [created];
    }
    if (times.length === 0) continue;
    let distance = Infinity;
    for (const t of times) distance = Math.min(distance, Math.abs(eventMs - t));
    if (
      best == null
      || distance < best.distance
      || (distance === best.distance && (
        row.created_at < best.createdAt
        || (row.created_at === best.createdAt && row.situation_id < best.id)
      ))
    ) {
      best = { id: row.situation_id, createdAt: row.created_at, distance };
    }
  }
  if (best == null) return { reuse_id: null, nearest_id: null, distance_ms: null };
  return { reuse_id: best.distance <= gapMs ? best.id : null, nearest_id: best.id, distance_ms: best.distance };
}

export const EVIDENCE_KINDS: ReadonlySet<string> = new Set(["situation_created", "situation_matched"]);

export interface EpisodeEvent {
  readonly kind: string;
  readonly raw_event_id: string | null;
  readonly observed_at: string | null;
  readonly recorded_at: string;
}

function toMs(value: string | null | undefined): number | null {
  if (typeof value !== "string" || !value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/** An event's time on the episode clock: observed_at, else recorded_at. */
export function episodeTimeMs(event: Pick<EpisodeEvent, "observed_at" | "recorded_at">): number | null {
  return toMs(event.observed_at) ?? toMs(event.recorded_at);
}

/**
 * Start of the current episode in ms over a list of evidence times, or null
 * when there are none. Walks back from the newest time until a gap exceeds
 * gapMs.
 */
export function currentEpisodeStartMs(times: readonly (number | null)[], gapMs = EPISODE_GAP_MS): number | null {
  const sorted = times.filter((t): t is number => t != null).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  let start = sorted[sorted.length - 1];
  for (let i = sorted.length - 2; i >= 0; i--) {
    if (start - sorted[i] > gapMs) break;
    start = sorted[i];
  }
  return start;
}

export interface SituationEpisodeSplit<E extends EpisodeEvent> {
  /** Every event that belongs to the current episode, engine rows included. */
  readonly current: E[];
  /** Raw-backed evidence (and its engine rows) from earlier episodes. */
  readonly earlier: E[];
  /** ISO start of the current episode, or null when the situation has no timed evidence. */
  readonly startedAt: string | null;
  /** The first evidence event of the current episode (its founding event). */
  readonly founding: E | null;
}

/**
 * Split a situation's events into the current episode and earlier ones.
 *
 * Evidence rows are placed by their own time. Every other row that carries a
 * raw_event_id goes with the evidence row of the same raw event. A row with no
 * raw event (snapshots and other engine bookkeeping) is current when it was
 * recorded at or after the first current evidence row was recorded. With no
 * timed evidence at all, everything is current (nothing to split on).
 */
export function splitSituationEpisode<E extends EpisodeEvent>(events: readonly E[], gapMs = EPISODE_GAP_MS): SituationEpisodeSplit<E> {
  const evidence = events.filter((event) => EVIDENCE_KINDS.has(event.kind));
  const startMs = currentEpisodeStartMs(evidence.map(episodeTimeMs), gapMs);
  if (startMs == null) return { current: [...events], earlier: [], startedAt: null, founding: null };

  const currentEvidence = evidence.filter((event) => (episodeTimeMs(event) ?? -Infinity) >= startMs);
  const currentRaw = new Set(currentEvidence.map((event) => event.raw_event_id).filter((id): id is string => Boolean(id)));
  const evidenceRaw = new Set(evidence.map((event) => event.raw_event_id).filter((id): id is string => Boolean(id)));
  const firstRecorded = Math.min(...currentEvidence.map((event) => toMs(event.recorded_at) ?? Infinity));

  const current: E[] = [];
  const earlier: E[] = [];
  for (const event of events) {
    let isCurrent: boolean;
    if (EVIDENCE_KINDS.has(event.kind)) {
      isCurrent = (episodeTimeMs(event) ?? -Infinity) >= startMs;
    } else if (event.raw_event_id && evidenceRaw.has(event.raw_event_id)) {
      isCurrent = currentRaw.has(event.raw_event_id);
    } else {
      const at = toMs(event.recorded_at);
      isCurrent = at == null || !Number.isFinite(firstRecorded) || at >= firstRecorded;
    }
    (isCurrent ? current : earlier).push(event);
  }

  const founding = [...currentEvidence].sort((a, b) =>
    (episodeTimeMs(a) ?? 0) - (episodeTimeMs(b) ?? 0)
    || (a.kind === "situation_created" ? -1 : 0) - (b.kind === "situation_created" ? -1 : 0)
    || a.recorded_at.localeCompare(b.recorded_at))[0] ?? null;

  return { current, earlier, startedAt: new Date(startMs).toISOString(), founding };
}
