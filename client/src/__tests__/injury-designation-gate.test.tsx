import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import LiveIntelligenceHome from "@/pages/LiveIntelligenceHome";
import { useAuth } from "@/context/AuthContext";
import { fetchSignals, type LiveSignal } from "@/lib/signalsApi";
import { adaptSignalToSituation, fetchLiveGamesForSituations } from "@/lib/intelligenceSituationsApi";
import { computeImpact } from "@/lib/signalImpact";
import { badgeableInjuryDesignation as fromLib } from "@/lib/injuryDesignation";
import { boardLeadTitle } from "@/lib/homepageBoardLeads";
import { badgeableInjuryDesignation as fromBoard } from "@/components/board/boardAdapters";

/**
 * Every surface that turns live_signals.injury_designation into words goes
 * through the story card's gate, badgeableInjuryDesignation:
 *   - the homepage (headline, change label, tags, implications),
 *   - signalImpact (no "Q" for a missing designation),
 *   - intelligenceSituationsApi buildImplications.
 * QUESTIONABLE is withheld unless live_signals.injury_designation_source names
 * an official league feed's structured field (ESPN NFL, ESPN NBA, balldontlie,
 * MLB StatsAPI). Rows older than the column read NULL and stay withheld.
 */

vi.mock("@/context/AuthContext", () => ({ useAuth: vi.fn() }));
vi.mock("@/lib/signalsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/signalsApi")>()),
  fetchSignals: vi.fn(),
}));
vi.mock("@/lib/intelligenceSituationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/intelligenceSituationsApi")>()),
  fetchLiveGamesForSituations: vi.fn(),
}));

const now = new Date().toISOString();

function injury(overrides: Partial<LiveSignal> = {}): LiveSignal {
  return {
    id: "kc-wr",
    league: "NFL",
    game_id: "nfl-game-1",
    signal_type: "injury_update",
    headline: "Rashee Rice (knee) — Questionable",
    body: "Rashee Rice left practice early with a knee issue and Kansas City's passing game is the team context to monitor.",
    action_note: "Monitor status.",
    why_it_matters: "The Chiefs' target distribution can shift if his status changes.",
    team: "KC",
    player: "Rashee Rice",
    matchup: "Kansas City Chiefs @ Denver Broncos",
    sources: [{ name: "Beat report", type: "beat" }, { name: "Team report", type: "official" }],
    source_count: 2,
    verdict: "likely",
    confidence: 88,
    confirmation_strength: "Corroborated",
    line_movement: null,
    injury_designation: "Questionable",
    lineup_status: null,
    weather_note: null,
    betting_relevance: true,
    fantasy_relevance: true,
    score: 92,
    score_band: "Strong",
    urgency_label: "WATCH",
    urgency_reason: "Availability pressure.",
    trust_label: "Corroborated",
    score_explanation: "Evidence review.",
    breakdown: { confidenceScore: 88, sourceQualityScore: 82, marketImpactScore: 58, recencyBonus: 20, relevanceScore: 86, contextScore: 82 },
    raw_event_ids: ["event-1"],
    signal_time: now,
    created_at: now,
    updated_at: now,
    outcome_id: null,
    ...overrides,
  } as LiveSignal;
}

afterEach(() => vi.clearAllMocks());

describe("one gate", () => {
  it("the board re-exports the lib gate, so every caller reads the same function", () => {
    expect(fromBoard).toBe(fromLib);
    expect(fromLib("Questionable")).toBeUndefined();
    expect(fromLib("Out")).toBe("OUT");
    expect(fromLib("OUT", "He has been cleared to play")).toBeUndefined();
  });
});

const ESPN_NFL = "api:espn:NFL:payload.designation";

describe("badgeableInjuryDesignation and the source column", () => {
  it("shows QUESTIONABLE only from an official feed's structured field", () => {
    expect(fromLib("Questionable", "", ESPN_NFL)).toBe("QUESTIONABLE");
    expect(fromLib("Questionable", "", "api:balldontlie:NBA:payload.status")).toBe("QUESTIONABLE");
    expect(fromLib("Questionable", "", null)).toBeUndefined();
    expect(fromLib("Questionable")).toBeUndefined();
    expect(fromLib("Questionable", "", "api:espn:CFB:payload.designation")).toBeUndefined();
    expect(fromLib("Questionable", "", "manual:espn:NFL:payload.designation")).toBeUndefined();
    expect(fromLib("Questionable", "", "rss:rss_x:NFL:payload.status")).toBeUndefined();
  });

  it("the prose contradiction check still applies to an official QUESTIONABLE", () => {
    expect(fromLib("Questionable", "He was removed from the injury report.", ESPN_NFL)).toBeUndefined();
  });

  it("shows Day-to-day as the feed's words", () => {
    expect(fromLib("Day-to-day")).toBe("Day-to-day");
    expect(fromLib("Day-To-Day", "", null)).toBe("Day-to-day");
  });
});

describe("homepage", () => {
  const render_ = async (signal: LiveSignal) => {
    vi.mocked(useAuth).mockReturnValue({ email: null, user: null, isPro: false, authLoading: false, login: vi.fn(), logout: vi.fn() } as never);
    vi.mocked(fetchSignals).mockResolvedValue([signal]);
    vi.mocked(fetchLiveGamesForSituations).mockResolvedValue([]);
    render(<LiveIntelligenceHome />);
    await waitFor(() => expect(document.body.textContent ?? "").toContain("Rashee Rice"));
    return document.body.textContent ?? "";
  };

  it("prints no QUESTIONABLE anywhere a stored Questionable could reach (headline, labels, tags, implications)", async () => {
    // The signal's own headline carries the processor text; the homepage
    // writes its own headline, so check what the page generated, not the feed.
    const text = await render_(injury({ headline: "Rashee Rice knee update" }));
    expect(text).not.toMatch(/questionable/i);
    expect(text).not.toContain("availability signal");
    expect(text).not.toContain("Injury designation:");
  });

  it("a designation the gate passes still can't put a certainty word in the lead headline (rule 1, no official-source flag yet)", async () => {
    await render_(injury({ headline: "Rashee Rice knee update", injury_designation: "OUT" }));
    // The hero prints its board's lead title; rule 1 still bars a certainty word.
    const title = boardLeadTitle(adaptSignalToSituation(injury({ headline: "Rashee Rice knee update", injury_designation: "OUT" })));
    expect(title).not.toMatch(/\b(confirmed|out|will miss|ruled out)\b/i);
    await waitFor(() => expect(screen.getByRole("heading", { name: title })).toBeInTheDocument());
    expect(screen.getByTestId("homepage-lead-card").textContent).not.toMatch(/\b(confirmed|out|will miss|ruled out)\b/i);
  });

  it("drops a designation the story's own prose contradicts", async () => {
    const text = await render_(injury({
      headline: "Rashee Rice knee update",
      body: "Rashee Rice has been cleared and returned to practice in Kansas City.",
      injury_designation: "OUT",
    }));
    expect(text).not.toMatch(/— OUT\b/);
  });
});

describe("signalImpact", () => {
  const metric = (designation: string | undefined) =>
    computeImpact({ type: "injury", injuryDesignation: designation }).dfs?.metrics.find((m) => m.label === "Designation")?.value;

  it("does not read a missing designation as Q", () => {
    expect(metric(undefined)).toBe("Not confirmed");
    expect(metric(undefined)).not.toMatch(/^Q/);
  });

  it("keeps an official Questionable", () => {
    const value = computeImpact({ type: "injury", injuryDesignation: "Questionable", injuryDesignationSource: ESPN_NFL })
      .dfs?.metrics.find((m) => m.label === "Designation")?.value;
    expect(value).toBe("QUESTIONABLE");
  });

  it("withholds Questionable and keeps OUT / Doubtful", () => {
    expect(metric("Questionable")).toBe("Not confirmed");
    expect(metric("Q")).toBe("Not confirmed");
    expect(metric("OUT")).toBe("OUT");
    expect(metric("Doubtful")).toBe("DOUBTFUL");
    const doubtful = computeImpact({ type: "injury", injuryDesignation: "Doubtful" });
    expect(doubtful.dfs?.ownershipDirection).toBe("drop");
  });
});

describe("buildImplications", () => {
  const implications = (s: LiveSignal) => adaptSignalToSituation(s).implications;
  it("no 'Injury designation:' line for a withheld, missing or contradicted designation", () => {
    expect(implications(injury()).join(" ")).not.toContain("Injury designation");
    expect(implications(injury({ injury_designation: null })).join(" ")).not.toContain("Injury designation");
    expect(implications(injury({ injury_designation: "OUT", body: "He was activated off IR." })).join(" ")).not.toContain("Injury designation");
  });
  it("keeps one the gate passes", () => {
    expect(implications(injury({ injury_designation: "OUT" }))).toContain("Injury designation: OUT.");
    expect(implications(injury({ injury_designation_source: ESPN_NFL }))).toContain("Injury designation: QUESTIONABLE.");
  });
});
