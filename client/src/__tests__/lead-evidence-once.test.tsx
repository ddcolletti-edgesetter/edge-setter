import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FeaturedSituation } from "@/components/board/FeaturedSituation";
import type { SituationRowData } from "@/components/board/SituationRow";
import LiveIntelligenceHome from "@/pages/LiveIntelligenceHome";
import { useAuth } from "@/context/AuthContext";
import { fetchSignals, type LiveSignal } from "@/lib/signalsApi";
import { fetchGamesTable, fetchLiveGamesForSituations } from "@/lib/intelligenceSituationsApi";
import { RENDERED_TEXT_WORD_LIMIT, wordCount } from "@/lib/sourceText";

/**
 * Copy fixes (2026-12-03):
 *  - A board lead says how many reports back it once, plus its timing. It used
 *    to say "single report" five ways: the "Single report / Needs more
 *    confirmation" sub-line, Evidence strength, Reports, Evidence, the chain's
 *    Reports/Evidence/Confidence steps and the "View evidence" tooltip.
 *  - Homepage "Developing now" cards: "22h ago" under the headline, not
 *    "NFL / KC / Trey Smith / Availability watch". The source count prints
 *    once, in the Source support cell (it used to follow the age as well).
 *  - "Stories to Watch" names the source: "… — OUT, per ESPN".
 */

vi.mock("@/context/AuthContext", () => ({ useAuth: vi.fn() }));
vi.mock("@/lib/signalsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/signalsApi")>()),
  fetchSignals: vi.fn(),
}));
vi.mock("@/lib/intelligenceSituationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/intelligenceSituationsApi")>()),
  fetchGamesTable: vi.fn(),
  fetchLiveGamesForSituations: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const ONE_SOURCE_PHRASES = /Single report|Single source|single-source|\b1 report\b|Needs more confirmation/gi;

const oneSourceLead: SituationRowData = {
  id: "signal-1",
  kind: "signal",
  title: "Trey Smith ankle injury puts KC availability in focus",
  league: "NFL",
  sourceCount: 1,
  distinctRealSources: 1,
  statusLabel: "Developing",
  lifecycleLabel: "Developing",
  sourceProgressLabel: "Single report / Needs more confirmation",
  timingStageLabel: "Updated 22h ago",
  timestamp: "22h ago",
  metrics: [{ label: "Confidence", value: "Single source" }],
  evidenceChain: [
    { label: "Reports", value: "single-source", state: "caution" },
    { label: "Evidence", value: "Single report", state: "caution" },
    { label: "Confidence", value: "forming", state: "caution" },
    { label: "Timing", value: "Updated 22h ago", state: "quiet" },
    { label: "Official", value: "Confirmed update", state: "complete" },
  ],
  sportsIdentity: { team: "KC", player: "Trey Smith", sport: "nfl" },
} as SituationRowData;

/** Visible text plus every title/aria-label (the old tooltip counted). */
function cardText(): string {
  const root = document.body;
  const attrs = Array.from(root.querySelectorAll("[title], [aria-label]"))
    .map((el) => `${el.getAttribute("title") ?? ""} ${el.getAttribute("aria-label") ?? ""}`);
  return `${root.textContent ?? ""} ${attrs.join(" ")}`;
}

function longestOwnText(): number {
  return Math.max(0, ...Array.from(document.body.querySelectorAll("*")).map((el) =>
    wordCount(Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" "))));
}

describe.each(["default", "story"] as const)("board lead (%s layout): one evidence phrase plus the timing", (presentation) => {
  it("says single report once, never the tooltip, never 'Needs more confirmation'", () => {
    render(<FeaturedSituation situation={oneSourceLead} presentation={presentation} league="NFL" actions={[{ label: "Open Story" }]} />);
    const text = cardText();
    expect(text.match(ONE_SOURCE_PHRASES)).toEqual(["Single report"]);
    expect(text).not.toMatch(/View evidence|Confidence support, not certainty|Evidence strength/);
    expect(text).toMatch(/22h ago/);
    // The chain's fifth step never showed on the compact lead; it stays hidden.
    expect(text).not.toContain("Confirmed update");
    expect(longestOwnText()).toBeLessThanOrEqual(RENDERED_TEXT_WORD_LIMIT);
  });
});

describe("homepage: Developing now and Stories to Watch", () => {
  const now = Date.now();
  const at = (h: number) => new Date(now - h * 3_600_000).toISOString();
  const story = (id: string, player: string, team: string, hours: number, over: Partial<LiveSignal> = {}): LiveSignal => ({
    id, league: "NBA", game_id: null, signal_type: "injury_update",
    headline: `${player} (ankle) — OUT`, body: `${player} is out.`, action_note: null, why_it_matters: null,
    team, player, matchup: null,
    sources: [{ name: "ESPN", type: "sports_api" }], source_count: 1,
    verdict: "likely", confidence: 65, confirmation_strength: "Developing", line_movement: null,
    injury_designation: "OUT", injury_designation_source: "api:espn:NBA:payload.designation",
    lineup_status: null, weather_note: null, betting_relevance: true, fantasy_relevance: true,
    score: 70, score_band: "Watchlist", urgency_label: "WATCH", urgency_reason: null, trust_label: "Developing",
    score_explanation: null,
    breakdown: { confidenceScore: 65, sourceQualityScore: 60, marketImpactScore: 40, recencyBonus: 10, relevanceScore: 70, contextScore: 60 },
    raw_event_ids: [], signal_time: at(hours), created_at: at(hours), updated_at: at(hours), outcome_id: null,
    ...over,
  } as LiveSignal);

  it("rail cards print the age under the headline and the source count once; the watch tile names the source", async () => {
    vi.mocked(useAuth).mockReturnValue({ email: null, user: null, isPro: false, authLoading: false, login: vi.fn(), logout: vi.fn() } as never);
    vi.mocked(fetchSignals).mockResolvedValue([
      story("lead", "Stephon Castle", "SAS", 2),
      story("rail-1", "Josh Green", "UTA", 16),
      story("rail-2", "Jalen Brunson", "NYK", 20, { sources: [{ name: "Rotowire", type: "rss" }, { name: "Beat writer", type: "beat" }], source_count: 2, injury_designation_source: null }),
    ]);
    vi.mocked(fetchGamesTable).mockResolvedValue([]);
    vi.mocked(fetchLiveGamesForSituations).mockResolvedValue([]);
    render(<LiveIntelligenceHome />);
    await waitFor(() => expect(document.querySelectorAll(".story-card-rail").length).toBeGreaterThan(0));

    const contexts = Array.from(document.querySelectorAll(".story-card-rail .story-card-context")).map((el) => el.textContent);
    expect(contexts).toContain("16h ago");
    expect(contexts).toContain("20h ago");
    for (const line of contexts) expect(line).not.toMatch(/ \/ /);
    // One count per card, in the Source support cell.
    for (const rail of Array.from(document.querySelectorAll(".story-card-rail"))) {
      const text = rail.textContent ?? "";
      expect(text.match(/Source support/g) ?? []).toHaveLength(1);
      expect(text.match(/Single report|\d+ reports?\b/g) ?? []).toHaveLength(1);
    }

    const support = screen.getByTestId("homepage-lead-support-stack").textContent ?? "";
    expect(support).toMatch(/Stories to Watch.*— OUT, per (ESPN|Rotowire, Beat writer)/);
  });
});
