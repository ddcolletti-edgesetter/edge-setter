/**
 * What makes two source entries the same source — the client copy of the
 * server's rule (server/pipeline/processor.ts sourceIdentityKey, PR #147), so
 * a card's distinct-source count and the server's evidence merge agree.
 *
 * 1. An explicit `key` wins. The odds feed sets one, because its display name
 *    is whichever bookmaker it quoted that poll.
 * 2. A `sportsbook` entry is the odds feed — only the-odds-api writes that type
 *    — so it is the single key "the_odds_api", whatever bookmaker it names.
 *    This also covers rows written before the server set a key.
 * 3. Otherwise the name, falling back to id, lowercased and trimmed.
 *
 * The processor's fallback for an odds event without sources is named
 * "the_odds_api", so it lands on the same key by rule 3.
 */
export const ODDS_FEED_SOURCE_KEY = "the_odds_api";

export function sourceIdentityKey(source: { key?: string | null; id?: string | null; name?: string | null; type?: string | null }): string {
  if (source.key) return String(source.key).trim().toLowerCase();
  if (String(source.type ?? "").trim().toLowerCase() === "sportsbook") return ODDS_FEED_SOURCE_KEY;
  return String(source.name ?? source.id ?? "").trim().toLowerCase();
}

/**
 * The identity keys of one adapted signal's sources: its `sourceKeys` when the
 * adapter set them, else built from the parallel `sourceLabels` / `sourceTypes`
 * arrays with the same rule.
 */
export function signalSourceKeys(signal: {
  sourceKeys?: Array<string | null> | null;
  sourceLabels?: Array<string | null> | null;
  sourceTypes?: Array<string | null> | null;
}): string[] {
  const explicit = (signal.sourceKeys ?? []).map((key) => String(key ?? "").trim().toLowerCase()).filter(Boolean);
  if (explicit.length) return explicit;
  const labels = signal.sourceLabels ?? [];
  const types = signal.sourceTypes ?? [];
  return labels
    .map((name, i) => sourceIdentityKey({ name, type: types[i] ?? null }))
    .filter(Boolean);
}
