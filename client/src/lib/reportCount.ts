import { sourceIdentityKey } from "./sourceIdentity";

/**
 * The ONE number a card prints when it says how many reports stand behind a
 * story: its distinct sources, counted by the server's source identity rule
 * (lib/sourceIdentity, #146/#147).
 *
 * - Signal and game rows carry it as `distinctRealSources`
 *   (distinctSignalSources over the signals they hold).
 * - Canonical rows carry the server's own `distinctRealSources`.
 *
 * Two numbers sit next to it on every row and must never print as "reports":
 * - `evidenceCount`, the number of evidence events. The odds feed writes one
 *   per poll, so one feed read "12 reports" on prod (PHI@ATL, 2026-12-02).
 * - a canonical row's `sourceCount`, which counts the engine's own snapshots
 *   as a source: one feed plus the engine reads 2.
 *
 * A canonical row without `distinctRealSources` (an older server) has no
 * printable count and gets undefined. Printers fall back to their
 * "pending" copy, never to `sourceCount`. Signal and game rows build
 * `sourceCount` from the same distinct rule, so they may fall back to it.
 */
export function printedReportCount(row: {
  kind?: string | null;
  distinctRealSources?: number | null;
  sourceCount?: number | null;
} | null | undefined): number | undefined {
  if (!row) return undefined;
  if (typeof row.distinctRealSources === "number") return Math.max(0, row.distinctRealSources);
  if (row.kind === "canonical") return undefined;
  return typeof row.sourceCount === "number" ? Math.max(0, row.sourceCount) : undefined;
}

export const SINGLE_REPORT_LABEL = "Single report";

/** "Single report" / "N reports", or `pending` when there is no count. */
export function reportCountText(count: number | null | undefined, pending = "Source check pending"): string {
  if (!count || count < 1) return pending;
  return count === 1 ? SINGLE_REPORT_LABEL : `${count} reports`;
}

/**
 * Distinct sources on one live_signals row (the homepage lineage): its
 * `sources` entries by identity key, so the odds feed counts once whichever
 * bookmakers it names. With no named sources, the row's own `source_count`.
 */
export function liveSignalDistinctSources(signal: {
  sources?: ReadonlyArray<{ key?: string | null; id?: string | null; name?: string | null; type?: string | null }> | null;
  source_count?: number | null;
}): number {
  const keys = new Set((signal.sources ?? []).map((source) => sourceIdentityKey(source)).filter(Boolean));
  if (keys.size) return keys.size;
  return Math.max(0, Number(signal.source_count ?? 0) || 0);
}

/**
 * The evidence stage a pill prints in place of a confidence tier: "Single
 * source" / "N sources", read off distinct sources. The tier's top band was
 * "Strong pattern match", and no historical matching exists anywhere in the
 * system. Same words as the Signal Feed rail (#148).
 */
export function evidenceStageLabel(count: number | null | undefined): string {
  if (count && count >= 2) return `${count} sources`;
  if (count === 1) return "Single source";
  return "Detected";
}

/** What a surface prints where an unbacked "Verified" used to be. */
export const UNBACKED_VERIFIED_LABEL = "Reported";

/**
 * Whether the word "Verified" is earned: two or more distinct sources, or an
 * official-source flag. Same rule as storyLanguage.verifiedClaimIsBacked, for
 * callers that hold a bare count and flag.
 */
export function verifiedWordIsBacked(distinctSources: number | null | undefined, officialSource: boolean | null | undefined): boolean {
  return Boolean(officialSource) || (distinctSources ?? 0) >= 2;
}

/** The canonical lineage: distinct sources, or the engine's own "official" state. */
export function canonicalVerifiedIsBacked(situation: { distinctRealSources?: number | null; lifecycleState?: string | null }): boolean {
  return verifiedWordIsBacked(printedReportCount({ ...situation, kind: "canonical" }), situation.lifecycleState === "official");
}

/**
 * The verification state, derived from evidence only: distinct sources and
 * the official flag. Nothing else may raise it.
 *
 * Before this, the "Verification state" slot printed the engine's escalation
 * word title-cased: an NBA lead with one odds feed read "Breaking", an MLB
 * quiet-board DFA with one wire read "Escalating" (prod, 2026-12-02). Those
 * words describe the score's trajectory, not how much stands behind the story.
 *
 * - official source, or 2+ distinct sources: "Verified" (the #150 rule)
 * - one source: "Reported"
 * - no count: "Source check pending"
 */
export function evidenceVerificationLabel(distinctSources: number | null | undefined, officialSource: boolean | null | undefined): string {
  if (verifiedWordIsBacked(distinctSources, officialSource)) return "Verified";
  if ((distinctSources ?? 0) >= 1) return UNBACKED_VERIFIED_LABEL;
  return "Source check pending";
}
