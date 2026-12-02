import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StoryCard, confidenceDisplay, type StoryCardData } from "@/components/StoryCard";
import type { EdgeSetterOverlayData } from "@/components/EdgeSetterOverlay";
import type { VerificationStateResult } from "@shared/verification-state";

// PR-B: with the VITE_VERIFICATION_STATE_HOMEPAGE flag on, StoryCard surfaces the
// shared verification word ("Verified" / "Escalating" / "Developing") in place of
// the confidence readout. Flag off surfaces a qualitative signal-strength tier
// ("Strong pattern match" / "Strong support" / "Still forming" / ...) — never a
// bare confidence percentage (the confidence value is a blended prior, not a
// calibrated probability). The flag reaches StoryCard as a prop (LiveIntelligenceHome
// reads the env once in its render body and threads it down), so these tests drive
// the prop directly.

const verification: VerificationStateResult = {
  state: "Escalating",
  basis: "Lone confirmed report; corroboration still pending.",
};

function story(overrideOverlay: Partial<EdgeSetterOverlayData> = {}): StoryCardData {
  return {
    id: "story-1",
    league: "NFL",
    headline: "Star WR ruled out",
    storyType: "Availability watch",
    whatChanged: "Player moved to OUT.",
    whyItMatters: "Passing game plan shifts.",
    watchNext: "Watch for confirmation.",
    overlay: {
      // escalationState deliberately differs from the verification word so any
      // "Escalating" text we assert on can only have come from the shared word.
      escalationState: "Monitoring",
      verification,
      confidence: { current: 60, delta: null, explanation: "testing" },
      sourceSummary: { count: 1, convergence: "Single source" },
      timing: { window: "Developing", freshnessLabel: "now" },
      replay: ["Testing"],
      status: "Story support",
      ...overrideOverlay,
    },
  };
}

describe("StoryCard — verification-state display", () => {
  it("shows a qualitative signal tier (no percentage) when the flag is off", () => {
    const { container } = render(<StoryCard story={story()} variant="rail" />);
    const text = container.textContent ?? "";

    expect(text).not.toMatch(/\d+%/);
    expect(container.querySelector('[data-verification-word="true"]')).toBeNull();

    // Rail confidence chip cut before #117 merged (hardcoded confidence prior).
    expect(container.querySelector(".story-card-conf")).toBeNull();
  });

  it("shows the evidence-derived word and no percentage when the flag is on", () => {
    const { container } = render(<StoryCard story={story()} variant="rail" verificationStateEnabled />);
    const text = container.textContent ?? "";

    expect(text).not.toContain("60%");

    const word = container.querySelector('[data-verification-word="true"]');
    // The engine said "Escalating" over one source: the slot prints what the
    // evidence supports instead (#151 item 3).
    expect(word?.textContent).toBe("Reported");

    expect(container.querySelector(".story-card-conf")).toBeNull();
  });

  it("falls back to the qualitative tier when the flag is on but no verification word is attached", () => {
    const { container } = render(
      <StoryCard story={story({ verification: null })} variant="rail" verificationStateEnabled />,
    );
    const text = container.textContent ?? "";

    expect(text).not.toMatch(/\d+%/);
    expect(container.querySelector(".story-card-conf")).toBeNull();
    expect(container.querySelector('[data-verification-word="true"]')).toBeNull();
  });
});

describe("confidenceDisplay — flag-gated, evidence-derived word", () => {
  it("derives the word from the source count when the flag is on", () => {
    expect(confidenceDisplay({ verification: { state: "Verified", basis: "" }, sourceSummary: { count: 2 } }, true)).toEqual({
      text: "Verified",
      tone: "verified",
    });
    // One source, not Official: "Verified" is not earned.
    expect(confidenceDisplay({ verification: { state: "Verified", basis: "" }, sourceSummary: { count: 1 } }, true)).toEqual({
      text: "Reported",
      tone: "forming",
    });
    // Engine words never print: the state is the evidence's (#151 item 3).
    expect(confidenceDisplay({ verification: { state: "Escalating", basis: "" }, sourceSummary: { count: 1 } }, true).text).toBe("Reported");
    expect(confidenceDisplay({ verification: { state: "Developing", basis: "" }, sourceSummary: { count: 2 } }, true).text).toBe("Verified");
    expect(confidenceDisplay({ verification: { state: "Escalating", basis: "" } }, true).text).toBe("Source check pending");
  });

  it("ignores the verification word and uses the qualitative tier when the flag is off", () => {
    const read = confidenceDisplay(
      { verification: { state: "Verified", basis: "" }, confidence: { current: 60 } },
      false,
    );
    expect(read.text).toBe("Still forming");
    expect(read.text).not.toMatch(/\d+%/);
  });
});
