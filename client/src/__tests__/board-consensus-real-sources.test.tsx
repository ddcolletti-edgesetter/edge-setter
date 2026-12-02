import { describe, expect, it, afterEach } from "vitest";
import React from "react";
import { render, cleanup } from "@testing-library/react";

import { SituationStoryCard } from "@/components/board/SituationStoryCard";
import { toSituationRowData, toSituationStoryCardData } from "@/components/board/boardAdapters";
import type { BoardSituation } from "@/lib/boardSituations";
import { canonicalSituationToBoardSituation } from "@/lib/situationAdapters";
import type { CanonicalSituation } from "@/lib/situationsApi";

/**
 * The story card's "Consensus forming" stage needs two or more distinct real
 * sources (server field distinctRealSources: distinct source_ids without the
 * engine's own snapshot events). Below that the card prints "Developing", and
 * its bar stops one segment short so it does not fill the consensus segment.
 *
 * Display only: the stored sourceCount, lifecycle, lane, urgency and the
 * verified gate are untouched, which the last tests pin. Since the one-count
 * rule (reportCount.ts), every count the card PRINTS follows this field, so
 * those printed words are the only thing that differs.
 *
 * On prod (2026-11-29) 35 board cards printed "Consensus forming" and 31 of
 * them had one real source: 11 showed "1" outright, 20 showed sourceCount 2 =
 * one feed + the engine.
 */

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

function canonical(overrides: Partial<CanonicalSituation> = {}): CanonicalSituation {
  return {
    id: "sit-consensus",
    title: "Las Vegas Raiders at Cleveland Browns total moves 41.5 → 38.5",
    summary: "LV/CLE: 41.5 → 38.5 — market movement",
    sport: "football",
    league: "NFL",
    teams: ["LV", "CLE"],
    players: [],
    situationType: "market",
    // escalating + a market impact = "market-reacting", the consensus stage
    lifecycleState: "escalating",
    lifecycleExplanation: "",
    confidence: 70,
    confidenceLabel: "medium",
    confidenceFactors: {
      scores: { source_reliability: 18, independent_confirmations: 18, market_alignment: 14, validator_agreement: 7, official_confirmation: 0, freshness: 10, contradiction_penalty: 0 },
      whyConfidenceIncreased: [],
      whyConfidenceDecreased: [],
      evidenceThatMattersMost: [],
      whatRemainsUncertain: [],
    },
    severity: "medium",
    escalationScore: 70,
    timingPressure: "medium",
    operationalVisibilityScore: 100,
    lastUpdatedAt: hoursAgo(2),
    firstSeenAt: hoursAgo(20),
    evidenceCount: 14,
    sourceCount: 2, // one feed + the engine, as on prod
    distinctRealSources: 1,
    latestEvidence: [
      { eventType: "line_move", sourceType: "api", timestamp: hoursAgo(2), confidenceDelta: null, marketImpact: "total moved 3 down", validatorAgreement: null, summary: "LV/CLE: 41.5 → 38.5 — market movement", replayHash: "h1" },
      { eventType: "snapshot_created", sourceType: null, timestamp: hoursAgo(2), confidenceDelta: null, marketImpact: null, validatorAgreement: null, summary: "", replayHash: "h2" },
    ],
    stateHistoryPreview: [],
    confidenceHistoryPreview: [],
    replayHash: "r1",
    ...overrides,
  } as CanonicalSituation;
}

function signalSituation(sourceCount: number): BoardSituation {
  return {
    id: `signal-${sourceCount}`,
    kind: "signal",
    league: "NBA",
    lane: "escalating",
    escalation: "Elevated",
    title: "Phoenix Suns at Utah Jazz total moves 225.5 → 223.5",
    detail: "Total moved 2 down.",
    team: "PHX",
    signalType: "line_move",
    statusLabel: "Escalating",
    timeLabel: "10m ago",
    score: 62,
    confidence: 70,
    sourceCount,
    distinctRealSources: sourceCount,
    trustLabel: "single-source",
    lifecycle: "Developing",
    lifecycleStage: "Escalating", // → "confirming", the consensus stage
    isLive: false,
    isActionable: false,
    relatedSignalIds: [],
  } as BoardSituation;
}

function storyFor(situation: BoardSituation) {
  return toSituationStoryCardData(toSituationRowData(situation));
}

function renderBar(situation: BoardSituation) {
  const { getByTestId, queryByTestId } = render(<SituationStoryCard story={storyFor(situation)} />);
  const bar = getByTestId("story-progress");
  return {
    label: queryByTestId("story-progress-label")?.textContent ?? null,
    filled: Number(bar.getAttribute("data-filled")),
    filledSegments: bar.querySelectorAll(".bg-primary").length,
  };
}

afterEach(() => cleanup());

describe("story card: Consensus forming needs two real sources", () => {
  it("one feed + the engine (sourceCount 2, distinctRealSources 1) reads as a single report", () => {
    // Since the game-attachment PR: one distinct source prints "Single report"
    // (it used to print "Developing") and the bar still stops at two of four.
    const bar = renderBar(canonicalSituationToBoardSituation(canonical()));
    expect(bar.label).toBe("Single report");
    // The bar stops at the second of four segments, short of the consensus one.
    expect(bar.filled).toBe(2);
    expect(bar.filledSegments).toBe(2);
  });

  it("two real sources keep the label and the third segment", () => {
    const bar = renderBar(canonicalSituationToBoardSituation(canonical({ sourceCount: 3, distinctRealSources: 2 })));
    expect(bar.label).toBe("Consensus forming");
    expect(bar.filled).toBe(3);
    expect(bar.filledSegments).toBe(3);
  });

  it("a payload without the field (older server) is not treated as two sources", () => {
    const bar = renderBar(canonicalSituationToBoardSituation(canonical({ distinctRealSources: undefined })));
    expect(bar.label).toBe("Developing");
  });

  it("signal rows gate on their own source count", () => {
    expect(renderBar(signalSituation(1)).label).toBe("Single report");
    cleanup();
    expect(renderBar(signalSituation(2)).label).toBe("Consensus forming");
  });

  it("other stages are untouched by the consensus gate", () => {
    // developing → "Signals aligning" on two real sources...
    expect(renderBar(canonicalSituationToBoardSituation(canonical({ lifecycleState: "developing", distinctRealSources: 2 }))).label).toBe("Signals aligning");
    cleanup();
    // ...and "Single report" on one.
    expect(renderBar(canonicalSituationToBoardSituation(canonical({ lifecycleState: "developing" }))).label).toBe("Single report");
    cleanup();
    // confirmed on two real sources fills the last stage, which prints the
    // report count, never "Verified" (nothing on the card names a check)
    const verified = renderBar(canonicalSituationToBoardSituation(canonical({ lifecycleState: "confirmed", distinctRealSources: 2 })));
    expect(verified.label).toBe("2 reports");
    expect(verified.filled).toBe(4);
    cleanup();
    // confirmed on one real source (one feed + the engine) no longer fills the
    // bar: it stops at two of four and says what it is.
    const single = renderBar(canonicalSituationToBoardSituation(canonical({ lifecycleState: "confirmed" })));
    expect(single.label).toBe("Single report");
    expect(single.filled).toBe(2);
  });
});

describe("display only: nothing but the printed count moves", () => {
  it("stored sourceCount, lifecycle, lane, urgency and the row's states are identical; the printed count follows the field", () => {
    const states = (story: ReturnType<typeof storyFor>) => {
      const r = story.row;
      return {
        sourceCount: r.sourceCount, evidenceCount: r.evidenceCount, lane: r.lane, urgency: r.urgency, urgencyScore: r.urgencyScore,
        escalationState: r.escalationState, lifecycleState: r.lifecycleState, lifecycleVisualState: r.lifecycleVisualState,
        statusLabel: r.statusLabel, verificationState: r.verificationState, headline: story.headline, timing: story.timing,
      };
    };
    for (const lifecycleState of ["escalating", "developing", "confirmed", "cooling"] as const) {
      const one = storyFor(canonicalSituationToBoardSituation(canonical({ lifecycleState, distinctRealSources: 1 })));
      const two = storyFor(canonicalSituationToBoardSituation(canonical({ lifecycleState, distinctRealSources: 2 })));
      expect(one.row.distinctRealSources).toBe(1);
      expect(two.row.distinctRealSources).toBe(2);
      expect(states(one)).toEqual(states(two));
      // The server's stored count (one feed + the engine) is unchanged ...
      expect(one.row.sourceCount).toBe(2);
      // ... and the card prints the distinct count.
      expect(one.sourceCount).toBe(1);
      expect(two.sourceCount).toBe(2);
    }
  });
});
