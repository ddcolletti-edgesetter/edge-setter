/**
 * First-load retry rules for the two board feeds (useLeagueSignals via
 * useNBASignals / useNFLSignals, and useCanonicalSituations). See
 * lib/firstLoadRetry and #153.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useNBASignals, useNFLSignals } from "@/hooks/useSignals";
import { useCanonicalSituations } from "@/lib/situationsApi";
import { fetchSignals } from "@/lib/signalsApi";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";
import { FIRST_LOAD_MAX_RETRIES, FIRST_LOAD_RETRY_MAX_MS, firstLoadRetryDelay } from "@/lib/firstLoadRetry";
import { prodInjury } from "../../__tests__/fixtures/prodBoardShape";

vi.mock("@/lib/signalsApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/signalsApi")>();
  return { ...actual, fetchSignals: vi.fn() };
});
vi.mock("@/lib/fetchWithTimeout", () => ({ fetchWithTimeout: vi.fn() }));

const mockFetchSignals = vi.mocked(fetchSignals);
const mockFetch = vi.mocked(fetchWithTimeout);

/** Long enough to run out every retry in the schedule. */
const WHOLE_SCHEDULE_MS = Array.from({ length: FIRST_LOAD_MAX_RETRIES }, (_, i) => firstLoadRetryDelay(i) ?? 0)
  .reduce((sum, ms) => sum + ms, 0) + FIRST_LOAD_RETRY_MAX_MS;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
/**
 * Pending timers the hook owns. React's scheduler leaves a short timer of its
 * own under fake timers; every hook timer (a retry, the 60s poll) is 5s or
 * longer, so let 100ms pass first and count what is left.
 */
const hookTimers = async () => {
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  return vi.getTimerCount();
};
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

const situationRow = (id: string) => ({ id, league: "NFL", situationType: "injury_watch", operationalVisibilityScore: 50, lastUpdatedAt: "2026-12-03T04:00:00.000Z" });
const situationsResponse = (situations: unknown[]) =>
  ({ ok: true, status: 200, json: async () => ({ situations }), text: async () => "" }) as unknown as Response;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("firstLoadRetryDelay", () => {
  it("backs off 5s, 10s, 20s, 40s, then 60s, and stops after the cap", () => {
    expect([0, 1, 2, 3, 4, 9].map(firstLoadRetryDelay)).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
    expect(firstLoadRetryDelay(FIRST_LOAD_MAX_RETRIES)).toBeNull();
  });
});

describe("useLeagueSignals first load", () => {
  it("schedules nothing when unmounted while a failing first request is in flight", async () => {
    const request = deferred<never>();
    mockFetchSignals.mockReturnValueOnce(request.promise);
    // NBA does not poll, so the only timer this hook could leave is a retry.
    const { unmount } = renderHook(() => useNBASignals([]));
    await flush();
    unmount();
    request.reject(new TypeError("Failed to fetch"));
    await flush();
    expect(await hookTimers()).toBe(0);
    await advance(WHOLE_SCHEDULE_MS);
    expect(mockFetchSignals).toHaveBeenCalledTimes(1);
  });

  it("schedules nothing when unmounted during a retry wait", async () => {
    mockFetchSignals.mockRejectedValue(new TypeError("Failed to fetch"));
    const { unmount } = renderHook(() => useNBASignals([]));
    await flush();
    expect(await hookTimers()).toBe(1); // the first retry
    unmount();
    expect(await hookTimers()).toBe(0);
  });

  it("stops after the retry cap when the league is legitimately empty", async () => {
    mockFetchSignals.mockResolvedValue([]);
    const { result } = renderHook(() => useNBASignals([]));
    await flush();
    await advance(WHOLE_SCHEDULE_MS);
    expect(mockFetchSignals).toHaveBeenCalledTimes(1 + FIRST_LOAD_MAX_RETRIES);
    expect(await hookTimers()).toBe(0);
    expect(result.current.signals).toEqual([]);
  });

  it("shows the first answer with signals in it after an empty one", async () => {
    mockFetchSignals.mockResolvedValueOnce([]).mockResolvedValue([prodInjury("NFL", 0) as any]);
    const { result } = renderHook(() => useNBASignals([]));
    await flush();
    expect(result.current.signals).toHaveLength(0);
    await advance(firstLoadRetryDelay(0)!);
    expect(result.current.signals).toHaveLength(1);
    expect(await hookTimers()).toBe(0);
  });

  it("on a polling board, unmounting clears the poll and any retry", async () => {
    mockFetchSignals.mockRejectedValue(new TypeError("Failed to fetch"));
    const { unmount } = renderHook(() => useNFLSignals([]));
    await flush();
    expect(await hookTimers()).toBe(2); // the 60s poll and the first retry
    unmount();
    expect(await hookTimers()).toBe(0);
  });
});

describe("useCanonicalSituations first load", () => {
  it("aborts the request and schedules nothing when unmounted while a failing first request is in flight", async () => {
    const request = deferred<Response>();
    let passedSignal: AbortSignal | undefined;
    mockFetch.mockImplementationOnce((_input, init) => {
      passedSignal = init?.signal ?? undefined;
      return request.promise;
    });
    const options = { league: "NFL" as const, poll: false };
    const { unmount } = renderHook(() => useCanonicalSituations(options));
    await flush();
    expect(passedSignal).toBeDefined();
    expect(passedSignal!.aborted).toBe(false);
    unmount();
    expect(passedSignal!.aborted).toBe(true);
    request.reject(new TypeError("Failed to fetch"));
    await flush();
    expect(await hookTimers()).toBe(0);
    await advance(WHOLE_SCHEDULE_MS);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("retries a failed first load on a board that does not poll", async () => {
    mockFetch.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue(situationsResponse([situationRow("a")]));
    const options = { league: "NFL" as const, poll: false };
    const { result } = renderHook(() => useCanonicalSituations(options));
    await flush();
    expect(result.current.situations).toHaveLength(0);
    await advance(firstLoadRetryDelay(0)!);
    expect(result.current.situations).toHaveLength(1);
    expect(await hookTimers()).toBe(0);
  });

  it("retries the fetch timeout (an AbortError it did not ask for)", async () => {
    mockFetch
      .mockRejectedValueOnce(new DOMException("The operation was aborted.", "AbortError"))
      .mockResolvedValue(situationsResponse([situationRow("a")]));
    const options = { league: "NFL" as const, poll: false };
    const { result } = renderHook(() => useCanonicalSituations(options));
    await flush();
    expect(result.current.error).not.toBeNull();
    await advance(firstLoadRetryDelay(0)!);
    expect(result.current.situations).toHaveLength(1);
  });

  it("retries an empty first answer (the cold-cache timeout payload) on a board that does not poll", async () => {
    mockFetch.mockResolvedValueOnce(situationsResponse([])).mockResolvedValue(situationsResponse([situationRow("a")]));
    const options = { league: "NFL" as const, poll: false };
    const { result } = renderHook(() => useCanonicalSituations(options));
    await flush();
    expect(result.current.situations).toHaveLength(0);
    await advance(firstLoadRetryDelay(0)!);
    expect(result.current.situations).toHaveLength(1);
    expect(await hookTimers()).toBe(0);
  });

  it("leaves an empty answer to the 60s poll on a polling board", async () => {
    mockFetch.mockResolvedValue(situationsResponse([]));
    const options = { league: "NFL" as const };
    const { unmount } = renderHook(() => useCanonicalSituations(options));
    await flush();
    expect(await hookTimers()).toBe(1); // the poll only
    unmount();
    expect(await hookTimers()).toBe(0);
  });

  it("stops after the retry cap when the league is legitimately empty", async () => {
    mockFetch.mockResolvedValue(situationsResponse([]));
    const options = { league: "NFL" as const, poll: false };
    renderHook(() => useCanonicalSituations(options));
    await flush();
    await advance(WHOLE_SCHEDULE_MS);
    expect(mockFetch).toHaveBeenCalledTimes(1 + FIRST_LOAD_MAX_RETRIES);
    expect(await hookTimers()).toBe(0);
  });

  it("keeps the last good answer when a later refresh fails", async () => {
    mockFetch.mockResolvedValueOnce(situationsResponse([situationRow("a"), situationRow("b")])).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const options = { league: "NFL" as const, poll: false };
    const { result } = renderHook(() => useCanonicalSituations(options));
    await flush();
    expect(result.current.situations).toHaveLength(2);
    await act(async () => { await result.current.refresh(); });
    expect(result.current.error).not.toBeNull();
    expect(result.current.situations).toHaveLength(2);
    expect(await hookTimers()).toBe(0); // it has rows: no retry
  });
});
