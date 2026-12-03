import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FeaturedSituation } from "@/components/board/FeaturedSituation";
import { toSituationRowData } from "@/components/board/boardAdapters";
import { SignalDetailDrawer, type SignalDetailLike } from "@/components/SignalDetailDrawer";
import { toBoardSignalSituation, type BoardSignalInput } from "@/lib/boardSituations";

/**
 * Regression guard for the verification-state disagreement: the /mlb story CARD
 * (FeaturedSituation) showed "Escalating" while the DRAWER (SignalDetailDrawer)
 * showed "Verified" for the SAME underlying signal.
 *
 * Both surfaces now derive the state from evidence only (#151 item 3): distinct
 * sources and the official flag. Two sources read "Verified", one reads
 * "Reported", whatever the verdict, and no engine word ("Escalating" /
 * "Developing") prints in either flag state. Where the drawer prints the word
 * at all, it matches the card.
 */

// The exact story from the live-site audit.
const MATT_BRASH: SignalDetailLike = {
  id: "mlb-matt-brash-il60",
  headline: "Matt Brash (undisclosed) — IL-60",
  detail: "Placed on the 60-day injured list; availability update confirmed by the club.",
  team: "Seattle Mariners",
  player: "Matt Brash",
  type: "injury",
  verdict: "confirmed",
  confirmationStrength: "corroborated",
  sources: 2,
  confidence: 92,
  timestamp: "18m ago",
};

const ESCALATING: SignalDetailLike = {
  ...MATT_BRASH,
  id: "mlb-escalating",
  verdict: "review",
  confirmationStrength: "corroborated",
  sources: 2,
};

const DEVELOPING: SignalDetailLike = {
  ...MATT_BRASH,
  id: "mlb-developing",
  verdict: "monitoring",
  confirmationStrength: "developing",
  sources: 1,
};

function cardVerificationState(signal: SignalDetailLike): string {
  // Build the situation the exact way MLBBoard does, then derive the card row.
  const situation = toBoardSignalSituation(signal as unknown as BoardSignalInput, "MLB");
  const row = toSituationRowData(situation);
  const { container, unmount } = render(<FeaturedSituation situation={row} />);
  const label = within(container).getByText("Verification state");
  const value = label.parentElement?.querySelector("strong")?.textContent ?? "";
  unmount();
  return value;
}

function drawerVerificationState(signal: SignalDetailLike): string | undefined {
  const { unmount } = render(
    <SignalDetailDrawer open signal={signal} sport="MLB" onClose={() => undefined} />,
  );
  const value = screen.queryByTestId("verification-state-word")?.textContent ?? undefined;
  unmount();
  return value;
}

describe("verification state parity between story card and drawer", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    window.localStorage.clear();
    vi.unstubAllEnvs();
  });

  it.each([
    ["Verified", MATT_BRASH],
    ["Verified", ESCALATING],
    ["Reported", DEVELOPING],
  ] as const)("both flag states: %s off the source count, card and drawer agree", (expected, signal) => {
    for (const flag of ["true", ""]) {
      vi.stubEnv("VITE_VERIFICATION_STATE_HOMEPAGE", flag);
      const card = cardVerificationState(signal);
      const drawer = drawerVerificationState(signal);
      expect(card).toBe(expected);
      // Flag on, the drawer prints the same word. Flag off it keeps its own
      // plain copy ("Needs more confirmation" ...), which may not claim more
      // than the card does.
      if (flag) expect(drawer).toBe(card);
      else if (card === "Reported") expect(drawer ?? "").not.toMatch(/Verified|Confirmed|Corroborated|Official/i);
      expect(["Escalating", "Developing"]).not.toContain(card);
      expect(["Escalating", "Developing"]).not.toContain(drawer);
    }
  });
});
