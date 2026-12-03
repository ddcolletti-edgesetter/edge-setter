import { describe, expect, it } from "vitest";
import { featuredCopy, isEvidenceStageTiming, toSituationRowData, toSituationStoryCardData, updatedAgoLabel } from "@/components/board/boardAdapters";
import type { BoardSituation } from "@/lib/boardSituations";

/**
 * The lead card's Timing tile printed "Single Report": an evidence stage
 * (verifiedTimingStage / signalTimingAdvantage), title-cased by
 * publicTimingLabel. It now prints a real timing ("Updated 14h ago") or is
 * left out.
 */
const NOW = Date.now();
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

function situation(over: Partial<BoardSituation> = {}): BoardSituation {
  return {
    id: "sig-1", kind: "signal", league: "NFL", title: "T.J. Bass (Knee) — OUT",
    team: "PHI", confidence: 80, score: 80, escalation: "Watch", lane: "escalating",
    lifecycle: "Confirmed", lifecycleStage: "Verified", isActionable: true,
    timingAdvantage: "single report", sourceCount: 1,
    signal: { isoTimestamp: hoursAgo(14), timestamp: "14h ago", sourceLabels: ["ESPN NFL"], sourceTypes: ["sports_api"], sourceCount: 1, verdict: "confirmed" },
    ...over,
  } as unknown as BoardSituation;
}

describe("Timing tile", () => {
  it("recognises evidence stages, not timings", () => {
    for (const v of ["single report", "Single Report", "2 reports", "3 reports; context shifted", "single report; context shifted"]) {
      expect(isEvidenceStageTiming(v)).toBe(true);
    }
    for (const v of ["Early market reaction", "developing window", "Updated 4h ago", "quiet board"]) {
      expect(isEvidenceStageTiming(v)).toBe(false);
    }
  });

  it("updatedAgoLabel reads when the story last changed", () => {
    expect(updatedAgoLabel(situation(), NOW)).toBe("Updated 14h ago");
    expect(updatedAgoLabel(situation({ signal: { isoTimestamp: hoursAgo(0.5) } } as never), NOW)).toBe("Updated 30m ago");
    expect(updatedAgoLabel(situation({ signal: {} } as never), NOW)).toBeUndefined();
  });

  it("the lead's Timing metric prints the age, never 'Single Report'", () => {
    const lead = featuredCopy(situation(), "NFL");
    const timing = lead.metrics.find((m) => m.label === "Timing");
    expect(timing?.value).toMatch(/^Updated \d+h ago$/);
    expect(JSON.stringify(lead.metrics)).not.toMatch(/single report/i);
    const row = toSituationRowData(situation());
    const chainTiming = (row.evidenceChain ?? []).find((step) => step.label === "Timing");
    expect(chainTiming?.value).toBe("Updated 14h ago");
  });

  it("the story pill prints the age, and is left out with no age", () => {
    const row = toSituationRowData(situation());
    expect(toSituationStoryCardData(row).timing).toBe("Updated 14h ago");
    const bare = situation({ signal: { sourceLabels: ["ESPN NFL"], sourceCount: 1 } } as never);
    expect(toSituationStoryCardData(toSituationRowData(bare)).timing).toBeUndefined();
    expect(featuredCopy(bare, "NFL").metrics.find((m) => m.label === "Timing")).toBeUndefined();
  });
});
