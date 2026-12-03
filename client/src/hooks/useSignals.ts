/**
 * Edge Setter — useSignals hook  (Sprint 8)
 *
 * Fetches live signals for a given league (or all leagues) from
 * /api/v2/signals and adapts them to the board signal shape.
 *
 * Falls back to mock data if:
 *   - VITE_USE_MOCK_DATA=true (dev flag)
 *   - API returns 0 results
 *   - Network error / 5xx
 *
 * Refreshes every 60 seconds automatically.
 */

import { useState, useEffect, useRef, useCallback } from "react";
import { fetchSignals, adaptToV2Signal, adaptToNFLSignal, adaptToCFBSignal } from "../lib/signalsApi";
import type { LiveSignal } from "../lib/signalsApi";
import type { V2Signal } from "../data/v2MockData";
import type { NFLSignal } from "../data/nflMockData";
import type { CFBSignal } from "../data/cfbMockData";
import type { SignalScore } from "../lib/signalScorer";
import { firstLoadRetryDelay } from "../lib/firstLoadRetry";

const REFRESH_MS = 60_000;

type SportAdapted<S extends "NBA" | "MLB"> = V2Signal & { _score: SignalScore; _live: true };

/* ── NBA / MLB ─────────────────────────────────────────────── */
export function useNBASignals(mockFallback: V2Signal[]) {
  return useLeagueSignals("NBA", mockFallback, (ls) => adaptToV2Signal(ls, "NBA"), { poll: false });
}
export function useMLBSignals(mockFallback: V2Signal[]) {
  return useLeagueSignals("MLB", mockFallback, (ls) => adaptToV2Signal(ls, "MLB"), { poll: false });
}
export function useNFLSignals(mockFallback: NFLSignal[]) {
  return useLeagueSignals("NFL", mockFallback as any[], (ls) => adaptToNFLSignal(ls));
}
export function useCFBSignals(mockFallback: CFBSignal[]) {
  return useLeagueSignals("CFB", mockFallback as any[], (ls) => adaptToCFBSignal(ls));
}

/* ── Combined home feed ────────────────────────────────────── */
export function useAllSignals(nbaMock: V2Signal[], mlbMock: V2Signal[]) {
  const [signals, setSignals] = useState<(V2Signal & { _score: SignalScore; _live?: true })[]>([]);
  const [loading, setLoading] = useState(true);
  const [isLive, setIsLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const live = await fetchSignals();
      if (live.length > 0) {
        const adapted = live.map(ls => {
          if (ls.league === "NBA") return adaptToV2Signal(ls, "NBA");
          if (ls.league === "MLB") return adaptToV2Signal(ls, "MLB");
          // NFL/CFB adapted as V2Signal-like (same base shape)
          return adaptToV2Signal({ ...ls, league: ls.league as "NBA" }, "NBA");
        });
        setSignals(adapted);
        setIsLive(true);
        setError(null);
      } else {
        useMocks();
      }
    } catch (e: any) {
      setError("Live data unavailable — showing last known state");
      useMocks();
    } finally {
      setLoading(false);
    }
  }, []);

  function useMocks() {
    setIsLive(false);
    setSignals([]); // Show empty state — do not display stub data to users
  }

  useEffect(() => {
    load();
    timerRef.current = setInterval(load, REFRESH_MS);
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [load]);

  return { signals, loading, isLive, error };
}

/* ── Generic per-league ───────────────────────────────────── */
function useLeagueSignals<T>(
  league: string,
  mockFallback: T[],
  adapter: (ls: LiveSignal) => T,
  options: { poll?: boolean } = {},
): {
  signals: T[];
  loading: boolean;
  isLive: boolean;
  error: string | null;
  refresh: () => void;
  pendingCount: number;
  flushPending: () => void;
} {
  const [signals, setSignals] = useState<T[]>(mockFallback);
  const [pending, setPending] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [isLive, setIsLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const shouldPoll = options.poll ?? true;
  const isFirstLoad = useRef(true);
  const displayedIds = useRef<Set<string>>(new Set());

  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttempt = useRef(0);
  // Bumped on every mount and unmount. A request that resolves under an older
  // generation belongs to an unmounted (or StrictMode-remounted) hook: it sets
  // no state and schedules no retry.
  const generation = useRef(0);

  const load = useCallback(async () => {
    if (retryRef.current) { clearTimeout(retryRef.current); retryRef.current = null; }
    const gen = generation.current;
    let shown = !isFirstLoad.current;
    let live: LiveSignal[] | null = null;
    try {
      live = await fetchSignals(league);
    } catch {
      live = null;
    }
    if (gen !== generation.current) return;
    if (live && live.length > 0) {
      const adapted = dedupeLiveSignals(live).map(adapter);
      if (isFirstLoad.current) {
        // Nothing live is on screen yet: show immediately.
        setSignals(adapted);
        displayedIds.current = new Set(adapted.map((s: any) => String(s.id)));
        isFirstLoad.current = false;
        shown = true;
      } else {
        // Subsequent polls: queue truly new signals, never auto-replace
        const fresh = adapted.filter((s: any) => !displayedIds.current.has(String(s.id)));
        if (fresh.length > 0) {
          setPending(prev => {
            const pendingIds = new Set(prev.map((s: any) => String(s.id)));
            const novel = fresh.filter((s: any) => !pendingIds.has(String(s.id)));
            return novel.length ? [...novel, ...prev] : prev;
          });
        }
      }
      setIsLive(true);
      setError(null);
    } else {
      // An empty or failed answer is not a first load. Keep isFirstLoad set so
      // the next answer with signals in it is shown, not queued as "pending"
      // (NFL and CFB never render pending: that left the board at "0 updates"
      // for the rest of the visit, Refresh included).
      if (!live) setError("Live data unavailable — showing last known state");
      if (isFirstLoad.current) setSignals(mockFallback);
      setIsLive(false);
    }
    // `loading` means "no settled answer yet", which is what boards use to
    // choose between a loading state and their empty copy ("0 updates", "no
    // active signals"). An answer settles it, empty included. A failure does
    // not, because a failed request says nothing about whether the league is
    // empty. It settles only once the retries below run out.
    const delay = shown ? null : firstLoadRetryDelay(retryAttempt.current);
    if (live || delay === null) setLoading(false);
    // Until live signals are on screen, retry on the firstLoadRetry schedule,
    // whether or not the board polls: NBA/MLB don't, so a failed first load
    // used to wait for a manual Refresh. Capped, because a league can be
    // legitimately empty.
    if (shown) {
      retryAttempt.current = 0;
      return;
    }
    if (delay === null) return;
    retryAttempt.current += 1;
    retryRef.current = setTimeout(() => {
      retryRef.current = null;
      if (gen === generation.current) void loadRef.current();
    }, delay);
  }, [league]);
  const loadRef = useRef(load);
  loadRef.current = load;

  // Merge pending into the visible list and update tracked IDs
  const flushPending = useCallback(() => {
    setPending(prev => {
      if (prev.length) {
        prev.forEach((s: any) => displayedIds.current.add(String(s.id)));
        setSignals(curr => [...prev, ...curr]);
      }
      return [];
    });
  }, []);

  useEffect(() => {
    generation.current += 1;
    load();
    if (shouldPoll) timerRef.current = setInterval(load, REFRESH_MS);
    return () => {
      generation.current += 1;
      if (timerRef.current) clearInterval(timerRef.current);
      if (retryRef.current) { clearTimeout(retryRef.current); retryRef.current = null; }
    };
  }, [load, shouldPoll]);

  return { signals, loading, isLive, error, refresh: load, pendingCount: pending.length, flushPending };
}

function dedupeLiveSignals(signals: LiveSignal[]) {
  const byKey = new Map<string, LiveSignal>();
  for (const signal of signals) {
    const key = [
      signal.league,
      signal.game_id,
      signal.team,
      signal.player,
      signal.matchup,
      signal.signal_type,
      normalizeSignalKey(signal.headline).slice(0, 64),
    ].filter(Boolean).join(":") || signal.id;
    const current = byKey.get(key);
    if (!current || liveSignalRank(signal) > liveSignalRank(current)) byKey.set(key, signal);
  }
  return Array.from(byKey.values());
}

function normalizeSignalKey(value?: string | null) {
  return (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\b(the|a|an|to|from|for|with|and)\b/g, "").trim();
}

function liveSignalRank(signal: LiveSignal) {
  const official = /official/i.test(`${signal.verdict} ${signal.confirmation_strength}`) ? 1000 : 0;
  const market = signal.line_movement ? 120 : 0;
  return official + signal.score + signal.confidence + Math.min(signal.source_count, 12) * 12 + market;
}
