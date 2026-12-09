/**
 * Story lookup by id (client side):
 *   1. a 404 shows "Story not found"; any other failure shows "Story unavailable."
 *      apiRequest throws on every non-2xx, so the old `res.status === 404`
 *      check never saw one and every missing story printed "Story unavailable."
 *   2. the story page heading reads "Support and doubts"
 *   3. boardAdapters' timing regex has \b, not a literal backspace (0x08), so an
 *      evidence-stage timing prints "Updated 3h ago"
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render, waitFor } from "@testing-library/react";

vi.mock("@/lib/queryClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/queryClient")>();
  return { ...actual, apiRequest: vi.fn() };
});
vi.mock("@/components/V2Shell", () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import { ApiError, apiRequest } from "@/lib/queryClient";
import StoryDetail from "@/pages/StoryDetail";
import { toSituationStoryCardData } from "@/components/board/boardAdapters";
import type { SituationRowData } from "@/components/board/SituationRow";

afterEach(() => {
  cleanup();
  vi.mocked(apiRequest).mockReset();
});

const page = () => render(<StoryDetail params={{ id: "sit_x" }} />).container;

describe("1. 404 vs other errors", () => {
  it("404 → Story not found", async () => {
    vi.mocked(apiRequest).mockRejectedValue(new ApiError(404, '404: {"error":"Situation not found."}'));
    const el = page();
    await waitFor(() => expect(el.textContent).toContain("Story not found"));
    expect(el.textContent).not.toContain("Story unavailable");
  });

  it("503 → Story unavailable", async () => {
    vi.mocked(apiRequest).mockRejectedValue(new ApiError(503, "503: still running"));
    const el = page();
    await waitFor(() => expect(el.textContent).toContain("Story unavailable."));
    expect(el.textContent).not.toContain("Story not found");
  });

  it("network failure → Story unavailable", async () => {
    vi.mocked(apiRequest).mockRejectedValue(new TypeError("Failed to fetch"));
    const el = page();
    await waitFor(() => expect(el.textContent).toContain("Story unavailable."));
  });

  it("ApiError keeps apiRequest's message and adds the status", () => {
    const err = new ApiError(404, "404: nope");
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe("404: nope");
    expect(err.status).toBe(404);
  });
});

describe("2. heading", () => {
  it('reads "Support and doubts"', async () => {
    const situation = {
      id: "sit_x", title: "Josh Allen injury", summary: "Josh Allen (ankle) — Questionable", sport: "football", league: "NFL",
      teams: ["BUF"], players: ["Josh Allen"], situationType: "injury", lifecycleState: "developing", lifecycleExplanation: "",
      confidence: 60, confidenceLabel: "medium",
      confidenceFactors: { scores: {}, whyConfidenceIncreased: [], whyConfidenceDecreased: [], evidenceThatMattersMost: [], whatRemainsUncertain: [] },
      severity: "high", escalationScore: 80, timingPressure: "high", operationalVisibilityScore: 90,
      lastUpdatedAt: "2026-12-09T10:00:00Z", firstSeenAt: "2026-12-09T09:00:00Z", evidenceCount: 1, sourceCount: 1, distinctRealSources: 1,
      latestEvidence: [], stateHistoryPreview: [], confidenceHistoryPreview: [], replayHash: "r",
      confirmationSignals: ["cross-source support"], weakeningSignals: ["limited sample"], sourceTrail: [],
    };
    vi.mocked(apiRequest).mockResolvedValue(new Response(JSON.stringify(situation), { status: 200 }));
    const el = page();
    await waitFor(() => expect(el.textContent).toContain("Support and doubts"));
    expect(el.textContent).not.toContain("Fantasy / Betting Impact");
  });
});

describe("3. timing regex", () => {
  const row = (timestamp: string): SituationRowData => ({
    id: "r1", title: "Josh Allen injury", league: "NFL", timingStageLabel: "single report", timestamp,
  } as SituationRowData);

  it('an evidence-stage timing prints the relative age ("Updated 3h ago")', () => {
    expect(toSituationStoryCardData(row("3h ago")).timing).toBe("Updated 3h ago");
    expect(toSituationStoryCardData(row("just now")).timing).toBe("Updated just now");
  });

  it("a clock time is not an age, so no timing", () => {
    expect(toSituationStoryCardData(row("7:30 PM")).timing).toBeUndefined();
  });
});
