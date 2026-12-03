import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FeaturedSituation } from "@/components/board/FeaturedSituation";
import type { SituationRowData } from "@/components/board/SituationRow";

// The lead's "Verification state" is derived from evidence only: distinct
// sources and the official flag (#151 item 3). It used to print the engine's
// escalation word title-cased behind VITE_VERIFICATION_STATE_HOMEPAGE, so a
// one-source odds move read "Breaking" and a one-wire DFA read "Escalating"
// (prod, 2026-12-02). Now neither the flag nor the engine words move it.

function makeRow(overrides: Partial<SituationRowData> = {}): SituationRowData {
  return {
    id: "sit-1",
    title: "Star QB listed questionable",
    league: "CFB",
    ...overrides,
  };
}

// Reads the value rendered inside the "Verification state" tile only, so an
// assertion can't be fooled by copy rendered elsewhere on the card.
function verificationStateValue(container: HTMLElement): string {
  const label = Array.from(container.querySelectorAll("span")).find(
    (el) => el.textContent === "Verification state",
  );
  return label?.parentElement?.querySelector("strong")?.textContent ?? "";
}

const ENGINE_WORDS = ["breaking", "urgent", "escalated", "Escalating", "monitoring", "Watch", "Elevated", "Developing", "verified", "official"];

describe("FeaturedSituation — verification state from evidence only", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    cleanup();
  });

  it.each([
    [1, false, "Reported"],
    [2, false, "Verified"],
    [1, true, "Verified"],
    [undefined, false, "Source check pending"],
  ] as const)("distinct %s, official %s -> %s, whatever the flag and the engine word", (distinct, official, expected) => {
    for (const flag of [false, true]) {
      for (const word of ENGINE_WORDS) {
        const { container } = render(
          <FeaturedSituation
            situation={makeRow({ distinctRealSources: distinct, officialSource: official, statusLabel: word, verificationState: word, escalationState: "escalated" })}
            metrics={[]}
            verificationStateEnabled={flag}
          />,
        );
        expect(verificationStateValue(container)).toBe(expected);
        cleanup();
      }
    }
  });

  it("ignores the build-time flag", () => {
    for (const value of ["", "true"]) {
      vi.stubEnv("VITE_VERIFICATION_STATE_HOMEPAGE", value);
      const { container } = render(
        <FeaturedSituation situation={makeRow({ distinctRealSources: 1, verificationState: "Verified", statusLabel: "Breaking" })} metrics={[]} />,
      );
      expect(verificationStateValue(container)).toBe("Reported");
      expect(container.textContent).not.toMatch(/\b(Breaking|Verified)\b/);
      cleanup();
    }
  });

  it("never leaks a raw engine word anywhere on the card", () => {
    // "Developing" is left out: the lead's section title is "Top Developing Story".
    for (const word of ENGINE_WORDS.filter((w) => w !== "Developing")) {
      const { container } = render(
        <FeaturedSituation situation={makeRow({ distinctRealSources: 1, statusLabel: word })} metrics={[]} verificationStateEnabled />,
      );
      expect(container.textContent ?? "").not.toMatch(new RegExp(`\\b${word}\\b`, "i"));
      cleanup();
    }
  });
});

describe("FeaturedSituation — story presentation (EditorialLeadBlock) uses the same derivation", () => {
  // The editorial layout surfaces its verification value through the "Reports"
  // proof pill (shown as the fallback when there is no source count).
  function reportsPillValue(container: HTMLElement): string {
    const label = Array.from(container.querySelectorAll("span")).find(
      (el) => el.textContent === "Reports",
    );
    return label?.parentElement?.querySelector("strong")?.textContent ?? "";
  }

  it("with no count, prints the pending copy, not the engine word or the progress label", () => {
    for (const flag of [false, true]) {
      const { container } = render(
        <FeaturedSituation
          situation={makeRow({ verificationState: "Verified", sourceProgressLabel: "Checking sources", sourceCount: undefined })}
          presentation="story"
          verificationStateEnabled={flag}
        />,
      );
      expect(reportsPillValue(container)).toBe("Source check pending");
      expect(container.textContent ?? "").not.toMatch(/\bVerified\b/);
      cleanup();
    }
  });
});
