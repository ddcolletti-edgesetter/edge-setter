/**
 * Unbacked claims left on the cards after #143 and #148.
 *
 * 1. The card Confidence pill printed "Strong pattern match" at confidence
 *    >= 85 (publicConfidenceLabel's top band). No historical matching exists
 *    anywhere in the system. The pill now prints the evidence stage off the
 *    card's one printed count ("Single source" / "N sources"), as the Signal
 *    Feed has since #148, and the band is gone from publicConfidenceLabel.
 * 2. "Verified" prints only with two or more distinct sources or an official
 *    source flag; otherwise "Reported". Lane / filter titles no longer say
 *    Verified.
 * 3. Home: "Latest Notes", no 404ing CFB logo, and "Developing now" takes the
 *    lead's 24h age cap.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render, waitFor } from "@testing-library/react";

import { adaptToNFLSignal, fetchSignals, type LiveSignal } from "@/lib/signalsApi";
import { buildBoardSituations } from "@/lib/boardSituations";
import { laneLabel, toSituationRowData, toSituationStoryCardData } from "@/components/board/boardAdapters";
import { SituationStoryCard } from "@/components/board/SituationStoryCard";
import { SituationRow } from "@/components/board/SituationRow";
import { SituationLane } from "@/components/board/SituationLane";
import { FeaturedSituation } from "@/components/board/FeaturedSituation";
import { LiveGamePill } from "@/components/board/LiveGamePill";
import { BoardSignalRail } from "@/components/BoardSignalRail";
import { SignalDetailDrawer } from "@/components/SignalDetailDrawer";
import { EdgeSetterOverlay } from "@/components/EdgeSetterOverlay";
import { buildBoardTickerItems } from "@/components/LiveTicker";
import { publicConfidenceLabel } from "@/lib/storyLanguage";
import { evidenceStageLabel } from "@/lib/reportCount";
import type { CanonicalSituation } from "@/lib/situationsApi";
import { canonicalSituationToBoardSituation } from "@/lib/situationAdapters";
import { fetchLiveGamesForSituations } from "@/lib/intelligenceSituationsApi";
import LiveIntelligenceHome from "@/pages/LiveIntelligenceHome";
import StoryDetail from "@/pages/StoryDetail";
import { useAuth } from "@/context/AuthContext";

vi.mock("@/context/AuthContext", () => ({ useAuth: vi.fn() }));
vi.mock("@/lib/signalsApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/signalsApi")>();
  return { ...actual, fetchSignals: vi.fn() };
});
vi.mock("@/lib/intelligenceSituationsApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/intelligenceSituationsApi")>();
  return { ...actual, fetchLiveGamesForSituations: vi.fn() };
});
const storySituation = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/situationsApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/situationsApi")>();
  return {
    ...actual,
    useCanonicalSituation: () => ({ situation: storySituation.current, loading: false, notFound: false, error: null, refresh: () => {} }),
  };
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

const now = new Date().toISOString();
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

function signal(over: Partial<LiveSignal> = {}): LiveSignal {
  return {
    id: "sig-1",
    league: "NFL",
    game_id: null,
    signal_type: "injury_update",
    headline: "Colston Loveland (Knee) — OUT",
    body: "Colston Loveland listed OUT — Knee issue.",
    action_note: "Adjust roster exposure immediately.",
    why_it_matters: "",
    team: "CHI",
    player: "Colston Loveland",
    matchup: null,
    sources: [{ name: "ESPN NFL", type: "sports_api" }],
    source_count: 1,
    verdict: "confirmed",
    confidence: 92,
    confirmation_strength: "Corroborated",
    line_movement: null,
    injury_designation: "OUT",
    lineup_status: null,
    weather_note: null,
    betting_relevance: true,
    fantasy_relevance: true,
    score: 80,
    score_band: "Strong",
    urgency_label: "WATCH",
    urgency_reason: "r",
    trust_label: "Corroborated",
    score_explanation: "",
    breakdown: { confidenceScore: 1, sourceQualityScore: 1, marketImpactScore: 1, recencyBonus: 1, relevanceScore: 1, contextScore: 1 },
    raw_event_ids: [],
    signal_time: now,
    created_at: now,
    updated_at: now,
    outcome_id: null,
    ...over,
  } as LiveSignal;
}

const TWO_SOURCES = [{ name: "ESPN NFL", type: "sports_api" }, { name: "Rotowire NFL", type: "rss" }];

function row(over: Partial<LiveSignal> = {}) {
  const situation = buildBoardSituations({ league: "NFL", games: [], signals: [adaptToNFLSignal(signal(over))] }).find((s) => s.kind === "signal");
  if (!situation) throw new Error("no row");
  return situation;
}

const text = (el: ParentNode) => {
  const walker = document.createTreeWalker(el as Node, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (walker.nextNode()) {
    if (["STYLE", "SCRIPT"].includes(walker.currentNode.parentElement?.tagName ?? "")) continue;
    parts.push(walker.currentNode.textContent ?? "");
  }
  return parts.join(" | ");
};

/* ── 1. the Confidence pill ───────────────────────────────────────────────── */

describe("1. no 'pattern match' anywhere; the Confidence pill prints the evidence stage", () => {
  it("publicConfidenceLabel has no pattern-match band at any value", () => {
    for (let value = 0; value <= 100; value++) expect(publicConfidenceLabel(value)).not.toMatch(/pattern/i);
    expect(publicConfidenceLabel(92)).toBe("Strong support");
  });

  it("evidenceStageLabel reads off distinct sources", () => {
    expect(evidenceStageLabel(1)).toBe("Single source");
    expect(evidenceStageLabel(2)).toBe("2 sources");
    expect(evidenceStageLabel(0)).toBe("Detected");
  });

  it.each([
    ["one source", {}, "Single source"],
    ["two sources", { sources: TWO_SOURCES, source_count: 2 }, "2 sources"],
  ] as const)("confidence 92, %s: row, story card and featured lead pills print '%s'", (_name, over, stage) => {
    const data = toSituationRowData(row(over as Partial<LiveSignal>));
    expect(data.metrics?.find((m) => m.label === "Confidence")?.value).toBe(stage);
    expect(toSituationStoryCardData(data).confidence).toBe(stage);
    for (const node of [
      <SituationRow situation={data} copyVariant="editorial" />,
      <SituationRow situation={data} copyVariant="legacy" />,
      <SituationStoryCard story={toSituationStoryCardData(data)} />,
      <FeaturedSituation situation={data} presentation="default" league="NFL" />,
      <FeaturedSituation situation={data} presentation="story" league="NFL" />,
    ]) {
      const { container } = render(node);
      expect(text(container)).not.toMatch(/pattern match/i);
      cleanup();
    }
  });

  it("drawer: no 'Historical pattern match' tile, no 'VERIFIED', Evidence strength is the stage", () => {
    const adapted = adaptToNFLSignal(signal());
    render(<SignalDetailDrawer open signal={adapted as never} sport="NFL" onClose={() => {}} />);
    const body = text(document.body);
    expect(body).not.toMatch(/pattern match/i);
    expect(body).not.toMatch(/\bVERIFIED\b/);
    expect(body).toContain("Single source");
  });
});

/* ── 2. "Verified" ────────────────────────────────────────────────────────── */

describe("2. 'Verified' only with 2+ distinct sources or an official source", () => {
  it("Signal Feed rail: a confirmed single-source row reads Reported; two sources read Verified", () => {
    // The confirmed lane: the status column says Verified only there.
    const confirmed = (over: Partial<LiveSignal> = {}) => ({ ...row(over), lane: "confirmed" as const });
    const single = render(<BoardSignalRail situations={[confirmed()]} />);
    expect(single.container.querySelector(".bloomberg-status")?.textContent).toBe("Reported");
    cleanup();
    const two = render(<BoardSignalRail situations={[confirmed({ sources: TWO_SOURCES, source_count: 2 })]} />);
    expect(two.container.querySelector(".bloomberg-status")?.textContent).toBe("Verified");
    cleanup();
    // An official source alone earns it.
    const official = render(<BoardSignalRail situations={[confirmed({ sources: [{ name: "NFL official injury report", type: "official" }] })]} />);
    expect(official.container.querySelector(".bloomberg-status")?.textContent).toBe("Verified");
  });

  it("drawer: a confirmed verdict from one source is not 'Verified by ...'", () => {
    render(<SignalDetailDrawer open signal={adaptToNFLSignal(signal()) as never} sport="NFL" onClose={() => {}} />);
    expect(text(document.body)).not.toMatch(/Verified by/);
    cleanup();
    render(<SignalDetailDrawer open signal={adaptToNFLSignal(signal({ sources: TWO_SOURCES, source_count: 2 })) as never} sport="NFL" onClose={() => {}} />);
    expect(text(document.body)).toMatch(/Verified by sources/);
  });

  it("drawer and overlay with the verification flag on: an unbacked 'Verified' reads Reported", () => {
    vi.stubEnv("VITE_VERIFICATION_STATE_HOMEPAGE", "true");
    try {
      render(<SignalDetailDrawer open signal={adaptToNFLSignal(signal()) as never} sport="NFL" onClose={() => {}} />);
      const word = document.querySelector("[data-testid='verification-state-word']")?.textContent;
      expect(word).not.toBe("Verified");
      cleanup();
      const overlay = render(
        <EdgeSetterOverlay
          verificationStateEnabled
          data={{ escalationState: "Confirming", verification: { state: "Verified", basis: "" }, confidence: { current: 92 }, sourceSummary: { count: 1, convergence: "Single source" } }}
        />,
      );
      expect(overlay.container.querySelector("[data-verification-word='true']")?.textContent).toBe("Reported");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("ticker: no 'ES Agents verified' line at all; it prints the card's headline and count", () => {
    // The ticker used to print "ES Agents verified <player>" off the canonical
    // lifecycle. It now reads the rendered cards (#151 item 6): a headline and
    // the card's one count, never a verification claim.
    const base = {
      id: "c1", title: "t", summary: "s", sport: "football", league: "NFL", teams: ["CHI"], players: ["Colston Loveland"],
      situationType: "injury", lifecycleState: "confirmed", detectionLeadMinutes: 90,
      confidenceFactors: { scores: {}, whyConfidenceIncreased: [], whyConfidenceDecreased: [], evidenceThatMattersMost: [], whatRemainsUncertain: [] },
      latestEvidence: [], confidenceHistoryPreview: [], stateHistoryPreview: [], sourceCount: 2, evidenceCount: 8,
    } as unknown as CanonicalSituation;
    const card = (c: CanonicalSituation) => toSituationStoryCardData(toSituationRowData(canonicalSituationToBoardSituation(c)));
    for (const over of [{ distinctRealSources: 1 }, { distinctRealSources: 2 }, { distinctRealSources: 1, lifecycleState: "official" }]) {
      expect(buildBoardTickerItems([card({ ...base, ...over } as CanonicalSituation)]).join(" ")).not.toMatch(/verified/i);
    }
  });

  it("story page: a confirmed one-source story reads Reported and prints one report, not engine sourceCount", () => {
    storySituation.current = {
      id: "sit_02ec", title: "Colston Loveland injury", summary: "Colston Loveland (Knee) — OUT", sport: "football", league: "NFL",
      teams: ["CHI"], players: ["Colston Loveland"], situationType: "injury", lifecycleState: "confirmed", lifecycleExplanation: "",
      confidence: 64, confidenceLabel: "medium",
      confidenceFactors: { scores: {}, whyConfidenceIncreased: [], whyConfidenceDecreased: [], evidenceThatMattersMost: [], whatRemainsUncertain: [] },
      severity: "high", escalationScore: 80, timingPressure: "low", operationalVisibilityScore: 80,
      lastUpdatedAt: now, firstSeenAt: hoursAgo(30), evidenceCount: 8, sourceCount: 2, distinctRealSources: 1,
      latestEvidence: [], stateHistoryPreview: [], confidenceHistoryPreview: [], replayHash: "r",
      detectionLeadMinutes: 12, publicConfirmation: now,
    };
    vi.mocked(useAuth).mockReturnValue({ email: null, user: null, isPro: false, authLoading: false, login: vi.fn(), logout: vi.fn() } as never);
    render(<StoryDetail params={{ id: "sit_02ec" }} />);
    const body = text(document.body);
    expect(body).not.toMatch(/\bVerified\b/);
    expect(body).not.toMatch(/ES Agents verified/);
    expect(body).toContain("Reported");
    expect(body).toContain("Single report");
    expect(body).not.toMatch(/2 sources tracked|8 evidence events/);
  });

  it("lane and filter titles no longer say Verified", () => {
    expect(laneLabel("confirmed")).toBe("Status Reports");
    for (const copyVariant of ["legacy", "editorial"] as const) {
      const { container } = render(<SituationLane lane="confirmed" situations={[]} copyVariant={copyVariant} />);
      expect(text(container)).not.toMatch(/Verified/);
      cleanup();
    }
    const pill = render(
      <LiveGamePill
        game={{ id: "g", away: { abbreviation: "SF" }, home: { abbreviation: "DAL" }, status: "scheduled", escalationCount: 0, confirmedCount: 3 } as never}
      />,
    );
    expect(text(pill.container)).toContain("Status notes 3");
    expect(text(pill.container)).not.toMatch(/Verified notes/);
  });
});

/* ── 3. home page ─────────────────────────────────────────────────────────── */

describe("3. home page", () => {
  it("'Latest Notes', no ncaa.png, and a 5-day-old story is not 'Developing now'", async () => {
    vi.mocked(useAuth).mockReturnValue({ email: null, user: null, isPro: false, authLoading: false, login: vi.fn(), logout: vi.fn() } as never);
    const fresh = signal({ id: "fresh", sources: TWO_SOURCES, source_count: 2, game_id: "g1", matchup: "Chicago Bears @ Philadelphia Eagles", score: 92 });
    const old = signal({
      id: "lamelo", league: "NBA", team: "CHA", player: "LaMelo Ball", headline: "LaMelo Ball (Ankle) — OUT",
      matchup: "Charlotte Hornets @ Boston Celtics", game_id: "g2", score: 95,
      signal_time: hoursAgo(5 * 24), created_at: hoursAgo(5 * 24), updated_at: hoursAgo(5 * 24),
    });
    vi.mocked(fetchSignals).mockResolvedValue([fresh, old]);
    vi.mocked(fetchLiveGamesForSituations).mockResolvedValue([]);
    render(<LiveIntelligenceHome />);
    await waitFor(() => expect(document.body.textContent ?? "").toContain("Latest Notes"));
    const body = document.body.textContent ?? "";
    expect(body).not.toContain("Latest Verified Notes");
    expect(Array.from(document.querySelectorAll("img")).map((img) => img.getAttribute("src") ?? "")).not.toContainEqual(expect.stringContaining("ncaa.png"));
    const developing = document.querySelector("[aria-label='Developing stories']");
    expect(developing?.textContent ?? "").not.toContain("LaMelo");
    expect(body).not.toMatch(/pattern match/i);
  });
});
