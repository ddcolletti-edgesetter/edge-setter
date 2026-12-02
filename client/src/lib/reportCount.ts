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
