/**
 * Story plain wording:
 *   1. the "What happened" line, the deck and the story summary go through
 *      plainStoryTitle ("LAC — coaching firing" → "LAC: coaching firing",
 *      "Player (PHI) — ..." → "PHI: ...")
 *   2. no internal term anywhere on the story page (lib/storyPageText)
 *   3. Posted / Spotted by ES on the top "Top Developing Story" card, both layouts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render } from "@testing-library/react";
import type { CanonicalSituation } from "@/lib/situationsApi";
import { canonicalSituationToBoardSituation } from "@/lib/situationAdapters";
import { featuredCopy, toSituationRowData, toSituationStoryCardData } from "@/components/board/boardAdapters";
import { SituationStoryCard } from "@/components/board/SituationStoryCard";
import { FeaturedSituation } from "@/components/board/FeaturedSituation";
import { plainAgainstSignals, plainConfidenceFactors, plainLifecycleLine, plainSupportSignals } from "@/lib/storyPageText";

vi.mock("@/lib/situationsApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/situationsApi")>();
  return { ...actual, useCanonicalSituation: vi.fn() };
});
vi.mock("@/components/V2Shell", () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
import { useCanonicalSituation } from "@/lib/situationsApi";
import StoryDetail from "@/pages/StoryDetail";

const NOW = Date.parse("2026-12-09T18:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

/** Every engine sentence the API sends for the story page's fields, verbatim. */
const ENGINE = {
  lifecycleExplanation: "Operational attention is warranted because evidence and timing pressure are rising.",
  evidenceThatMattersMost: [
    "Reliable source quality is a meaningful contributor.",
    "Cross-source confirmation is materially supporting confidence.",
    "Aligned market movement is relevant evidence.",
    "The current read depends on a limited evidence set.",
  ],
  whatRemainsUncertain: [
    "Independent confirmation is still limited.",
    "Validator agreement is not yet strong enough to close the loop.",
    "Contradictory evidence still needs resolution.",
    "Remaining uncertainty is low relative to the current evidence.",
  ],
  confirmationSignals: [
    "cross-source support",
    "official confirmation attached",
    "validator agreement support",
    "comparable movement present",
    "confidence increased on latest evidence",
    "confirmed lifecycle state",
    "confirmation pending",
  ],
  weakeningSignals: [
    "limited source depth",
    "limited sample",
    "freshness is weak",
    "pending market reaction",
    "confidence weakened on latest evidence",
    "contradictory evidence present",
    "no material weakening signal from current factors",
  ],
  calibrationSummary: "Historical calibration is limited for this operator note read; outcome and comparable movement support are still pending.",
};

/** Internal vocabulary that must not reach the story page. */
const INTERNAL = /operational attention|timing pressure|validator|operator note|close the loop|evidence set|calibration|lifecycle|comparable|freshness|cross-source|source depth|\bsample\b|market reaction|weakening signal|\bread\b|snapshot/i;

function canonical(overrides: Partial<CanonicalSituation> = {}): CanonicalSituation {
  return {
    id: "sit-1",
    title: "LAC operator note",
    summary: "LAC — coaching firing",
    sport: "football",
    league: "NFL",
    teams: ["LAC"],
    players: [],
    situationType: "operator_note",
    lifecycleState: "escalating",
    lifecycleExplanation: ENGINE.lifecycleExplanation,
    confidence: 70,
    confidenceLabel: "high",
    confidenceFactors: {
      scores: { source_reliability: 18, independent_confirmations: 4, market_alignment: 0, validator_agreement: 3, official_confirmation: 0, freshness: 10, contradiction_penalty: 0 },
      whyConfidenceIncreased: [],
      whyConfidenceDecreased: [],
      evidenceThatMattersMost: ENGINE.evidenceThatMattersMost,
      whatRemainsUncertain: ENGINE.whatRemainsUncertain,
    },
    severity: "high",
    escalationScore: 90,
    timingPressure: "high",
    operationalVisibilityScore: 95,
    lastUpdatedAt: hoursAgo(1),
    firstSeenAt: hoursAgo(2),
    evidenceCount: 2,
    sourceCount: 2,
    distinctRealSources: 1,
    latestEvidence: [],
    stateHistoryPreview: [],
    confidenceHistoryPreview: [],
    replayHash: "r1",
    calibrationSummary: ENGINE.calibrationSummary,
    confirmationSignals: ENGINE.confirmationSignals,
    weakeningSignals: ENGINE.weakeningSignals,
    source_published_at: hoursAgo(2),
    source_published_by: "x_adamschefter",
    source_published_name: "@AdamSchefter",
    spotted_at: hoursAgo(1.9),
    latest_published_at: hoursAgo(2),
    older_post: false,
    sourceTrail: [
      { source_id: "x_adamschefter", source_name: "@AdamSchefter", source_published_at: hoursAgo(2), spotted_at: hoursAgo(1.9), older_post: false },
    ],
    ...overrides,
  } as CanonicalSituation;
}

function renderStory(situation: CanonicalSituation) {
  vi.mocked(useCanonicalSituation).mockReturnValue({ situation, loading: false, notFound: false, error: null, refresh: vi.fn() } as never);
  return render(<StoryDetail params={{ id: situation.id }} />).container;
}

const storyCard = (situation: CanonicalSituation) =>
  toSituationStoryCardData(toSituationRowData(canonicalSituationToBoardSituation(situation)), []);

/* ── 1. plainStoryTitle on the What happened line, deck and summary ──────── */

describe("1. What happened, deck and summary are plain", () => {
  it('"Player (PHI) — ..." becomes "PHI: ..." on the What happened line', () => {
    const story = storyCard(canonical({ title: "Jalen Carter roster", summary: "Player (PHI) — placed on injured reserve", teams: ["PHI"], situationType: "roster" }));
    expect(story.whatHappened).toBe("PHI: placed on injured reserve");
  });

  it('"PHI — ..." becomes "PHI: ..." on the What happened line', () => {
    const story = storyCard(canonical({ title: "Eagles roster move", summary: "PHI — signed to practice squad", teams: ["PHI"], situationType: "roster" }));
    expect(story.whatHappened).toBe("PHI: signed to practice squad");
  });

  it('"LAC — coaching firing" is printed once, as the plain headline, never in the dash form', () => {
    const situation = canonical();
    const story = storyCard(situation);
    expect(story.headline).toBe("LAC: coaching firing");
    // The plain line equals the headline, so neither the tile nor the deck repeats it.
    expect(story.whatHappened).toBeUndefined();
    expect(story.dek).toBeUndefined();
    const card = render(<SituationStoryCard story={story} />).container;
    expect(card.textContent).not.toContain("LAC — coaching firing");
    // The image panel's caption reuses the headline (unchanged here); outside
    // it, the line is printed once.
    card.querySelectorAll(".sports-story-visual-copy").forEach((el) => el.remove());
    expect(card.textContent?.match(/LAC: coaching firing/g)).toHaveLength(1);
    expect(card.textContent).not.toContain("What happened");
  });

  it("the lead's summary and What changed line are plain", () => {
    const board = canonicalSituationToBoardSituation(canonical({ title: "Jalen Carter roster", summary: "Player (PHI) — placed on injured reserve", teams: ["PHI"], situationType: "roster" }));
    const copy = featuredCopy(board, "NFL");
    expect(copy.summary ?? "").not.toMatch(/Player \(PHI\)/);
    expect(copy.primaryRead ?? "").not.toMatch(/Player \(PHI\)/);
  });

  it("story page: summary is plain, and hidden when it only repeats the headline", () => {
    const phi = renderStory(canonical({ title: "Jalen Carter roster", summary: "Player (PHI) — placed on injured reserve", teams: ["PHI"], situationType: "roster" }));
    expect(phi.querySelector('[data-testid="story-summary"]')?.textContent).toBe("PHI: placed on injured reserve");
    cleanup();
    const lac = renderStory(canonical());
    expect(lac.querySelector("h1")?.textContent).toBe("LAC: coaching firing");
    expect(lac.querySelector('[data-testid="story-summary"]')).toBeNull();
    expect(lac.textContent).not.toContain("LAC — coaching firing");
  });
});

/* ── 2. no internal terms on the story page ──────────────────────────────── */

describe("2. story page prints plain wording only", () => {
  it("every engine sentence the API sends is absent; the plain versions are present", () => {
    const text = renderStory(canonical()).textContent ?? "";
    expect(text).not.toMatch(INTERNAL);
    for (const phrase of [
      ENGINE.lifecycleExplanation,
      ...ENGINE.evidenceThatMattersMost,
      ...ENGINE.whatRemainsUncertain,
      ...ENGINE.confirmationSignals,
      ...ENGINE.weakeningSignals,
      ENGINE.calibrationSummary,
    ]) {
      expect(text).not.toContain(phrase);
    }
    expect(text).toContain("This story is picking up.");
    expect(text).toContain("Our checks have not confirmed it yet.");
    expect(text).toContain("Our checks agree");
    expect(text).toContain("Few sources so far");
    expect(text).toContain("Support so far:");
    expect(text).toContain("What weakens it:");
    expect(text).not.toContain("Weakening signals:");
  });

  it("an engine sentence with no plain version is not printed", () => {
    const text = renderStory(canonical({
      lifecycleExplanation: "Some new engine sentence about operational posture.",
      confidenceFactors: { ...canonical().confidenceFactors, evidenceThatMattersMost: ["Novel engine factor text."], whatRemainsUncertain: [] },
      confirmationSignals: ["novel engine tag"],
      weakeningSignals: [],
    })).textContent ?? "";
    expect(text).not.toContain("operational posture");
    expect(text).not.toContain("Novel engine factor text.");
    expect(text).not.toContain("novel engine tag");
    // With nothing left to say, the sections are left out instead of printing empty headers.
    expect(text).not.toContain("What drives confidence:");
    expect(text).not.toContain("Fantasy / Betting Impact");
  });

  it("confirmed / official say so only when the claim is backed", () => {
    expect(plainLifecycleLine("confirmed", false)).toBeUndefined();
    expect(plainLifecycleLine("official", false)).toBeUndefined();
    expect(plainLifecycleLine("confirmed", true)).toBe("Confirmed by more than one source.");
    const unbacked = renderStory(canonical({ lifecycleState: "confirmed", distinctRealSources: 1 }));
    expect(unbacked.querySelector('[data-testid="story-lifecycle"]')).toBeNull();
  });

  it("every allowlisted phrase maps to plain text", () => {
    for (const plain of [
      ...plainConfidenceFactors([...ENGINE.evidenceThatMattersMost, ...ENGINE.whatRemainsUncertain]),
      ...plainSupportSignals(ENGINE.confirmationSignals),
      ...plainAgainstSignals(ENGINE.weakeningSignals),
      ...["watching", "emerging", "developing", "escalating", "cooling", "resolved", "archived", "invalidated"].map((s) => plainLifecycleLine(s, true) ?? ""),
    ]) {
      expect(plain).not.toMatch(INTERNAL);
      expect(plain.length).toBeGreaterThan(0);
    }
    // Dropped: the badge says it already / nothing to say.
    expect(plainSupportSignals(["confirmed lifecycle state"])).toEqual([]);
    expect(plainAgainstSignals(["no material weakening signal from current factors"])).toEqual([]);
  });
});

/* ── 3. Posted / Spotted by ES on the top card ───────────────────────────── */

describe("3. the Top Developing Story card carries Posted / Spotted by ES", () => {
  const lead = () => toSituationRowData(canonicalSituationToBoardSituation(canonical({ title: "Jalen Carter roster", summary: "Player (PHI) — placed on injured reserve", teams: ["PHI"], situationType: "roster" })));

  it("story layout (NFL)", () => {
    const page = render(<FeaturedSituation situation={lead()} presentation="story" league="NFL" />).container;
    const timing = page.querySelector('[data-testid="source-timing"]')?.textContent ?? "";
    expect(timing).toMatch(/Posted \d{1,2}:\d{2}\s?[AP]M · @AdamSchefter/);
    expect(timing).toMatch(/Spotted by ES \d{1,2}:\d{2}\s?[AP]M/);
  });

  it("default layout (NBA / MLB / CFB)", () => {
    const page = render(<FeaturedSituation situation={lead()} league="NFL" />).container;
    const timing = page.querySelector('[data-testid="source-timing"]')?.textContent ?? "";
    expect(timing).toMatch(/Posted \d{1,2}:\d{2}\s?[AP]M · @AdamSchefter/);
    expect(timing).toMatch(/Spotted by ES \d{1,2}:\d{2}\s?[AP]M/);
    // Its summary is plain too.
    expect(page.textContent).not.toMatch(/Player \(PHI\)/);
  });

  it("no times, no line", () => {
    const row = toSituationRowData(canonicalSituationToBoardSituation(canonical({
      source_published_at: null, source_published_by: null, source_published_name: null, spotted_at: null, latest_published_at: null,
    })));
    const page = render(<FeaturedSituation situation={row} presentation="story" league="NFL" />).container;
    expect(page.querySelector('[data-testid="source-timing"]')).toBeNull();
  });
});
