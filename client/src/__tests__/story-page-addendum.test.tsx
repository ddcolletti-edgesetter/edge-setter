/**
 * Story page addendum (#178):
 *   1. "Remaining uncertainty is low relative to the current evidence." maps to
 *      nothing: the page never prints "Nothing major is unclear".
 *   2. "Official confirmation" prints only when the source trail names an
 *      official source (hasOfficialSourceEntry), whatever the engine's
 *      official_confirmation factor says.
 *   3. The title and the line under it use one event wording, the more
 *      specific one ("DAL: coaching firing", never "coaching change" over
 *      "coaching firing").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render } from "@testing-library/react";
import type { CanonicalSituation } from "@/lib/situationsApi";
import { canonicalSituationToBoardSituation } from "@/lib/situationAdapters";
import { toSituationRowData, toSituationStoryCardData } from "@/components/board/boardAdapters";
import { FeaturedSituation } from "@/components/board/FeaturedSituation";
import { plainConfidenceFactors, plainSupportSignals, trailHasOfficialSource } from "@/lib/storyPageText";
import { lineRepeatsTitle, moreSpecificEvent, plainStoryTitle } from "@/lib/plainTitle";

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


/** sit_641e562f…, prod 2026-12-09: three X reporters, engine factor official_confirmation 24. */
const NE_TRAIL = [
  { source_id: "x_mikereiss", source_name: "@MikeReiss", source_published_at: hoursAgo(3), spotted_at: hoursAgo(2.9), older_post: false },
  { source_id: "x_adamschefter", source_name: "@AdamSchefter", source_published_at: hoursAgo(2.8), spotted_at: hoursAgo(2.7), older_post: false },
  { source_id: "x_rapsheet", source_name: "@RapSheet", source_published_at: hoursAgo(2.5), spotted_at: hoursAgo(2.4), older_post: false },
];
const ne = (overrides: Partial<CanonicalSituation> = {}) => canonical({
  id: "sit_641e562f68fd48e66bc784c8",
  title: "NE: roster move",
  summary: "NE — roster move",
  teams: ["NE"],
  situationType: "roster",
  distinctRealSources: 3,
  confidenceFactors: {
    scores: { source_reliability: 20.02, independent_confirmations: 16, market_alignment: 0, validator_agreement: 8, official_confirmation: 24, freshness: 10, contradiction_penalty: 0 },
    whyConfidenceIncreased: [],
    whyConfidenceDecreased: [],
    evidenceThatMattersMost: ["Reliable source quality is a meaningful contributor.", "Cross-source confirmation is materially supporting confidence."],
    whatRemainsUncertain: ["Remaining uncertainty is low relative to the current evidence."],
  },
  confirmationSignals: ["cross-source support", "official confirmation attached", "validator agreement support", "confidence increased on latest evidence"],
  weakeningSignals: ["pending market reaction"],
  sourceTrail: NE_TRAIL,
  ...overrides,
});

describe("1. no line for \"Remaining uncertainty is low\"", () => {
  it("maps to nothing", () => {
    expect(plainConfidenceFactors(["Remaining uncertainty is low relative to the current evidence."])).toEqual([]);
  });

  it("the story page never prints \"Nothing major is unclear\", and drops the empty section", () => {
    const text = renderStory(ne()).textContent ?? "";
    expect(text).not.toMatch(/nothing major is unclear/i);
    expect(text).not.toContain("What remains uncertain:");
    // The other uncertainty lines still print.
    cleanup();
    const other = renderStory(ne({ confidenceFactors: { ...ne().confidenceFactors, whatRemainsUncertain: ["Independent confirmation is still limited.", "Remaining uncertainty is low relative to the current evidence."] } })).textContent ?? "";
    expect(other).toContain("What remains uncertain:");
    expect(other).toContain("Few other sources have confirmed it.");
    expect(other).not.toMatch(/nothing major is unclear/i);
  });
});

describe("2. \"Official confirmation\" only with an official source in the trail", () => {
  it("NE roster move from @MikeReiss, @AdamSchefter, @RapSheet: not printed, although the engine tags it", () => {
    const text = renderStory(ne()).textContent ?? "";
    expect(text).not.toContain("Official confirmation");
    // The rest of the support list is unchanged.
    expect(text).toContain("More than one source reports it");
    expect(text).toContain("Our checks agree");
  });

  it("printed when the trail names an official source", () => {
    const trail = [...NE_TRAIL, { source_id: "nfl_transaction_wire", source_name: "NFL transaction wire", source_published_at: null, spotted_at: hoursAgo(2), older_post: false }];
    expect(trailHasOfficialSource(trail)).toBe(true);
    const text = renderStory(ne({ sourceTrail: trail, distinctRealSources: 4 })).textContent ?? "";
    expect(text).toContain("Official confirmation");
  });

  it("the existing check's rules hold: ESPN is never official, an empty trail is not", () => {
    expect(trailHasOfficialSource(NE_TRAIL)).toBe(false);
    expect(trailHasOfficialSource([{ source_name: "ESPN Injury Report" }])).toBe(false);
    expect(trailHasOfficialSource([])).toBe(false);
    expect(trailHasOfficialSource(undefined)).toBe(false);
    expect(plainSupportSignals(["official confirmation attached"])).toEqual([]);
    expect(plainSupportSignals(["official confirmation attached"], { officialSourceInTrail: true })).toEqual(["Official confirmation"]);
  });
});

describe("3. title and the line under it use one event wording", () => {
  // sit_dedfdc55…, prod 2026-12-09: the title from the founding evidence, the line from the latest.
  const dal = (overrides: Partial<CanonicalSituation> = {}) => canonical({ id: "sit_dedfdc55f888259779941742", title: "DAL: coaching change", summary: "DAL — coaching firing", teams: ["DAL"], ...overrides });

  it("DAL story page: \"coaching firing\" in the title, no \"coaching change\" anywhere", () => {
    const page = renderStory(dal());
    expect(page.querySelector("h1")?.textContent).toBe("DAL: coaching firing");
    expect(page.querySelector('[data-testid="story-summary"]')).toBeNull();
    expect(page.textContent).not.toContain("coaching change");
  });

  it("DAL board card and lead: one wording", () => {
    const story = storyCard(dal());
    expect(story.headline).toBe("DAL: coaching firing");
    expect(story.whatHappened).toBeUndefined();
    expect(story.dek).toBeUndefined();
    const row = toSituationRowData(canonicalSituationToBoardSituation(dal()));
    const lead = render(<FeaturedSituation situation={row} league="NFL" />).container;
    expect(lead.textContent).not.toContain("coaching change");
  });

  it("the specific word wins whichever side has it", () => {
    const page = renderStory(dal({ title: "DAL: coaching firing", summary: "DAL — coaching change" }));
    expect(page.querySelector("h1")?.textContent).toBe("DAL: coaching firing");
    expect(page.querySelector('[data-testid="story-summary"]')).toBeNull();
    expect(plainStoryTitle("GB: roster move", "GB — released")).toBe("GB: roster move");
    expect(plainStoryTitle("LAC operator note", "LAC — coaching firing")).toBe("LAC: coaching firing");
  });

  it("two specific wordings that disagree are both printed, not merged", () => {
    const page = renderStory(dal({ title: "DAL: coaching firing", summary: "DAL — coaching hire" }));
    expect(page.querySelector("h1")?.textContent).toBe("DAL: coaching firing");
    expect(page.querySelector('[data-testid="story-summary"]')?.textContent).toBe("DAL: coaching hire");
  });

  it("a line about another team never rewrites the title", () => {
    expect(plainStoryTitle("DAL: coaching change", "PHI — coaching firing")).toBe("DAL: coaching change");
    expect(lineRepeatsTitle("DAL: coaching change", "PHI — coaching change")).toBe(false);
  });

  it("a line that restates the title's event with the placeholder subject is not printed", () => {
    const page = renderStory(canonical({ title: "NE: injury", summary: "Player — injury report", teams: ["NE"], situationType: "injury" }));
    expect(page.querySelector("h1")?.textContent).toBe("NE: injury");
    expect(page.querySelector('[data-testid="story-summary"]')).toBeNull();
    expect(page.textContent).not.toContain("Player — injury report");
  });

  it("titles with no event part are untouched, and their detail still prints", () => {
    expect(plainStoryTitle("Javonte Williams injury", "Javonte Williams (Ankle) — Questionable")).toBe("Javonte Williams injury");
    const page = renderStory(canonical({ title: "Javonte Williams injury", summary: "Javonte Williams (Ankle) — Questionable", players: ["Javonte Williams"], teams: ["DEN"], situationType: "injury" }));
    expect(page.querySelector('[data-testid="story-summary"]')?.textContent).toBe("Javonte Williams (Ankle) — Questionable");
  });

  it("moreSpecificEvent", () => {
    expect(moreSpecificEvent("coaching change", "coaching firing")).toBe("coaching firing");
    expect(moreSpecificEvent("coaching firing", "coaching change")).toBe("coaching firing");
    expect(moreSpecificEvent("coaching firing", "coaching hire")).toBeUndefined();
    expect(moreSpecificEvent("roster move", "placed on injured reserve")).toBeUndefined();
    expect(moreSpecificEvent("injury", "injury report")).toBe("injury");
  });
});
