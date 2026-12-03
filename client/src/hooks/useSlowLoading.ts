import { useEffect, useState } from "react";

/** How long a board may say "Loading…" before it says it is slow. */
export const SLOW_LOADING_AFTER_MS = 20_000;
export const SLOW_LOADING_COPY = "Taking longer than usual…";

/**
 * True once `loading` has stayed true for `afterMs` without a break.
 *
 * The boards keep their loading state until a feed settles (#155), and a cold
 * situations build plus firstLoadRetry can hold that for a minute after a
 * deploy. "Loading…" for that long reads as stuck; after 20s the copy says it
 * is slow instead. Any settle resets it, so the next load starts at "Loading…".
 */
export function useSlowLoading(loading: boolean, afterMs: number = SLOW_LOADING_AFTER_MS): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), afterMs);
    return () => clearTimeout(timer);
  }, [loading, afterMs]);
  return slow;
}
