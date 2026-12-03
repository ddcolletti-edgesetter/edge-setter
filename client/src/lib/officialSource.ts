/**
 * Whether a signal's attached sources include an official one: a team or league
 * official account, an injury report, a depth chart, a transaction wire.
 *
 * Shared by the board (boardAdapters) and signalBoardUx, which used to repeat
 * the same joined-text test. Read per source now, and two kinds never count:
 *
 *   - ESPN, by name. DECIDED 2026-12-03: ESPN's injury designation is not an
 *     official source for "Verified" (see designationSourceBacksVerified). An
 *     "ESPN Injury Report" label would otherwise pass the "injury report" test.
 *   - Our own polling feeds (source type league_api / sports_api): that is our
 *     detection, the same type gate public-confirmation.ts applies.
 */
const OFFICIAL_TEXT = /official|injury report|depth chart|transaction wire/i;
const OWN_FEED_TYPES = /^(league_api|sports_api)$/i;
const NEVER_OFFICIAL_NAMES = /\bespn\b/i;

export function hasOfficialSourceEntry(
  labels: readonly (string | null | undefined)[] | null | undefined,
  types: readonly (string | null | undefined)[] | null | undefined,
): boolean {
  const names = labels ?? [];
  const kinds = types ?? [];
  const n = Math.max(names.length, kinds.length);
  for (let i = 0; i < n; i++) {
    const name = String(names[i] ?? "");
    const type = String(kinds[i] ?? "");
    if (NEVER_OFFICIAL_NAMES.test(name) || OWN_FEED_TYPES.test(type)) continue;
    if (OFFICIAL_TEXT.test(`${name} ${type}`)) return true;
  }
  return false;
}
