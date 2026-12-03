/**
 * Retry schedule for a board feed whose first load failed or came back empty
 * (see useLeagueSignals, useCanonicalSituations): 5s, 10s, 20s, 40s, then every
 * 60s, at most FIRST_LOAD_MAX_RETRIES times (about 7 minutes in all). After
 * that the hook stops: a league with nothing in it (an offseason, a quiet day)
 * is a legitimate empty answer, not an outage to hammer. A polling board keeps
 * its own 60s poll; Refresh always loads again.
 */
export const FIRST_LOAD_RETRY_BASE_MS = 5_000;
export const FIRST_LOAD_RETRY_MAX_MS = 60_000;
export const FIRST_LOAD_MAX_RETRIES = 10;

/** Delay before retry number `attempt` (0-based), or null once the cap is reached. */
export function firstLoadRetryDelay(attempt: number): number | null {
  if (attempt >= FIRST_LOAD_MAX_RETRIES) return null;
  return Math.min(FIRST_LOAD_RETRY_BASE_MS * 2 ** attempt, FIRST_LOAD_RETRY_MAX_MS);
}
