import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CANONICAL_RETRY_BASE_MS, useCanonicalSituations } from "@/lib/situationsApi";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";

vi.mock("@/lib/fetchWithTimeout", () => ({ fetchWithTimeout: vi.fn() }));
const mockFetch = vi.mocked(fetchWithTimeout);

const row = (id: string) => ({ id, league: "NFL", situationType: "injury_watch", operationalVisibilityScore: 50, lastUpdatedAt: "2026-12-03T04:00:00.000Z" });
const ok = (situations: unknown[]) =>
  ({ ok: true, status: 200, json: async () => ({ situations }), text: async () => "" }) as unknown as Response;

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useCanonicalSituations first load", () => {
  it("retries a failed first load even when the board does not poll", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockFetch.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue(ok([row("a")]));
    const options = { league: "NFL" as const, poll: false };
    const { result } = renderHook(() => useCanonicalSituations(options));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.situations).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(CANONICAL_RETRY_BASE_MS + 100); });
    await waitFor(() => expect(result.current.situations).toHaveLength(1));
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("keeps the last good answer when a later refresh fails", async () => {
    mockFetch.mockResolvedValueOnce(ok([row("a"), row("b")])).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const options = { league: "NFL" as const, poll: false };
    const { result } = renderHook(() => useCanonicalSituations(options));
    await waitFor(() => expect(result.current.situations).toHaveLength(2));
    await act(async () => { await result.current.refresh(); });
    expect(result.current.error).not.toBeNull();
    expect(result.current.situations).toHaveLength(2);
  });
});
