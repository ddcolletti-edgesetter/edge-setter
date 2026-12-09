/**
 * Unbacked claims still on the cards after #149/#150 (prod, 2026-12-02).
 *
 *  1. "Strong support at first signal" / "Strong support within 9h 44m" over
 *     one source: the confidence journey called publicConfidenceLabel with no
 *     source context. One distinct source never reads "Strong".
 *  2. NBA's top story and first six Lead Stories were single odds-feed moves.
 *     A lead needs a non-odds source or 2+ distinct sources; odds-only stories
 *     stay as rows and never lead, feature or top a board.
 *  3. "Verification state: Breaking / Escalating" over one source. The state
 *     comes from distinct sources and the official flag only.
 *  4. Boilerplate that claims work nobody did, and engine rationale printed as
 *     story copy. Guard: none of the banned phrases renders on any surface.
 *  5. "Confirmed updates" tab/toggle and lane copy that claims source support.
 *  6. Ticker: "<X> watch tightening" and counts from stories the board dropped.
 *  7. Slate: a day on every row, other days' finals out, viewer's zone.
 *  8. "Pre-tip market reaction" two days out, and "total now" as a move.
 *  9. MLB roster moves in the pre-game lane as "Matchup watch"; a DFA twice.
 * 10. "James Neal III (Undisclosed)" — the injury title as the headline.
 * 11. Logo alt text.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render, waitFor } from "@testing-library/react";

import { adaptToCFBSignal, adaptToNFLSignal, adaptToV2Signal, fetchSignals, type LiveSignal } from "@/lib/signalsApi";
import { buildBoardSituations, selectFeaturedSituation, type BoardSituation } from "@/lib/boardSituations";
import {
  featuredCopy,
  formatKickoff,
  slateGamesForStrip,
  toLiveGamePillData,
  toSituationRowData,
  toSituationStoryCardData,
} from "@/components/board/boardAdapters";
import { SituationStoryCard } from "@/components/board/SituationStoryCard";
import { SituationRow } from "@/components/board/SituationRow";
import { SituationLane } from "@/components/board/SituationLane";
import { FeaturedSituation } from "@/components/board/FeaturedSituation";
import { BoardPriorityControls } from "@/components/board/BoardPriorityControls";
import { SignalDetailDrawer } from "@/components/SignalDetailDrawer";
import { EdgeSetterOverlay } from "@/components/EdgeSetterOverlay";
import { AgentCalibrationBadge } from "@/components/AgentCalibration";
import { buildBoardTickerItems } from "@/components/LiveTicker";
import { confidenceDisplay } from "@/components/StoryCard";
import { publicConfidenceLabel } from "@/lib/storyLanguage";
import { evidenceVerificationLabel } from "@/lib/reportCount";
import { ENGINE_RATIONALE_PATTERNS, isEngineRationale, withoutEngineRationale } from "@/lib/engineRationale";
import {
  boardSituationQualifiesToLead,
  liveSignalQualifiesToLead,
  withoutOddsOnlyLeadStories,
} from "@/lib/leadEligibility";
import { canonicalSituationToBoardSituation, mergeCanonicalWithBoardSituations } from "@/lib/situationAdapters";
import { resolveMarketMove } from "@/lib/marketMove";
import { getLeagueBoardProfile } from "@/lib/leagueBoardProfiles";
import type { CanonicalSituation } from "@/lib/situationsApi";
import { adaptSignalToSituation, fetchLiveGamesForSituations } from "@/lib/intelligenceSituationsApi";
import LiveIntelligenceHome, { selectHomepageLead } from "@/pages/LiveIntelligenceHome";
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

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

const NOW = Date.now();
const now = new Date(NOW).toISOString();
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const hoursAhead = (h: number) => new Date(NOW + h * 3_600_000).toISOString();

type League = "NBA" | "NFL" | "CFB" | "MLB";
const LEAGUES: League[] = ["NBA", "NFL", "CFB", "MLB"];

const ODDS = [{ name: "DraftKings", type: "sportsbook", key: "the_odds_api" }];
const ESPN = [{ name: "ESPN", type: "sports_api" }];
const TWO = [{ name: "ESPN", type: "sports_api" }, { name: "Rotowire", type: "rss" }];

function signal(over: Partial<LiveSignal> = {}): LiveSignal {
  return {
    id: "sig-1",
    league: "NFL",
    game_id: null,
    signal_type: "injury_update",
    headline: "Colston Loveland (Knee) — OUT",
    body: "Colston Loveland listed OUT — Knee issue.",
    action_note: "",
    why_it_matters: "",
    team: "CHI",
    player: "Colston Loveland",
    matchup: null,
    sources: ESPN,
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

function lineMove(league: League, over: Partial<LiveSignal> = {}): LiveSignal {
  return signal({
    id: `odds-${league}`,
    league,
    signal_type: "line_move",
    headline: "DEN: +5.5 → +6.5 — spread",
    body: "",
    team: "DEN",
    player: null,
    matchup: "DEN @ PHI",
    sources: ODDS,
    source_count: 1,
    injury_designation: null,
    line_movement: { open: 5.5, current: 6.5, delta: 1, direction: "up" } as never,
    score: 99,
    confidence: 99,
    ...over,
  });
}

function adapt(league: League, ls: LiveSignal) {
  if (league === "NFL") return adaptToNFLSignal(ls);
  if (league === "CFB") return adaptToCFBSignal(ls);
  return adaptToV2Signal(ls, league);
}

function boardRow(league: League, ls: LiveSignal): BoardSituation {
  const situation = buildBoardSituations({ league, games: [], signals: [adapt(league, { ...ls, league })] as never }).find((s) => s.kind === "signal");
  if (!situation) throw new Error("no row");
  return situation;
}

function canonical(over: Partial<CanonicalSituation> = {}): CanonicalSituation {
  return {
    id: "sit_1",
    title: "Rolddy Muñoz roster",
    summary: "Rolddy Muñoz — Designated for assignment",
    sport: "baseball",
    league: "MLB",
    teams: ["ATL"],
    players: ["Rolddy Muñoz"],
    situationType: "roster",
    lifecycleState: "escalating",
    lifecycleExplanation: "Operational attention is warranted because evidence and timing pressure are rising.",
    confidence: 73,
    confidenceLabel: "high",
    confidenceFactors: {
      scores: { source_reliability: 20, independent_confirmations: 0, validator_agreement: 7, official_confirmation: 36, market_alignment: 0, freshness: 10, contradiction_penalty: 0 },
      whyConfidenceIncreased: ["Official confirmation is now part of the evidence set."],
      whyConfidenceDecreased: ["No material negative confidence movement is present in the latest history."],
      evidenceThatMattersMost: ["Reliable source quality is a meaningful contributor."],
      whatRemainsUncertain: ["Independent confirmation is still limited.", "Validator agreement is not yet strong enough to close the loop."],
    },
    severity: "high",
    escalationScore: 70,
    timingPressure: "low",
    operationalVisibilityScore: 80,
    lastUpdatedAt: hoursAgo(1),
    firstSeenAt: hoursAgo(2),
    evidenceCount: 3,
    sourceCount: 2,
    distinctRealSources: 1,
    latestEvidence: [
      { eventType: "transaction", sourceType: "api", timestamp: hoursAgo(2), confidenceDelta: 7, marketImpact: null, validatorAgreement: "Validator agreement is partial", summary: "Rolddy Muñoz — Designated for assignment", replayHash: "a" },
      { eventType: "snapshot_created", sourceType: null, timestamp: hoursAgo(2), confidenceDelta: null, marketImpact: null, validatorAgreement: null, summary: "snapshot_created", replayHash: "b" },
    ],
    stateHistoryPreview: [],
    confidenceHistoryPreview: [
      { previousConfidence: 66, newConfidence: 90, delta: 7, reasons: ["Official confirmation materially supports the situation"], timestamp: hoursAgo(2), replayHash: "c" },
    ],
    replayHash: "r",
    ...over,
  } as CanonicalSituation;
}

function oddsCanonical(league: League, over: Partial<CanonicalSituation> = {}) {
  return canonical({
    id: `sit_odds_${league}`,
    league,
    title: "DEN @ PHI market",
    summary: "DEN: +5.5 → +6.5 — spread",
    teams: ["DEN", "PHI"],
    players: [],
    situationType: "market",
    latestEvidence: [
      { eventType: "line_move", sourceType: "api", timestamp: hoursAgo(1), confidenceDelta: 0, marketImpact: "spread moved 1 up", validatorAgreement: "Validator agreement is partial", summary: "DEN: +5.5 → +6.5 — spread", replayHash: "o" },
    ] as never,
    confidence: 95,
    operationalVisibilityScore: 99,
    ...over,
  });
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

/** Every board surface that prints a row: rows, cards, both lead layouts. */
function renderAllSurfaces(situation: BoardSituation): string {
  const data = toSituationRowData(situation);
  const out: string[] = [];
  for (const node of [
    <SituationRow situation={data} copyVariant="editorial" />,
    <SituationRow situation={data} copyVariant="legacy" />,
    <SituationStoryCard story={toSituationStoryCardData(data)} />,
    <SituationStoryCard story={toSituationStoryCardData(data)} featured />,
    <FeaturedSituation situation={data} presentation="default" league={situation.league} />,
    <FeaturedSituation situation={data} presentation="story" league={situation.league} />,
  ]) {
    const { container } = render(node);
    out.push(text(container));
    cleanup();
  }
  return out.join(" || ");
}

/* ── 1. "Strong" over one source ──────────────────────────────────────────── */

describe("1. one distinct source never reads 'Strong'", () => {
  it("the confidence journey needs two distinct sources", () => {
    const single = canonicalSituationToBoardSituation(canonical());
    expect(single.confidenceJourney).toBeUndefined();
    const two = canonicalSituationToBoardSituation(canonical({ distinctRealSources: 2 }));
    expect(two.confidenceJourney).toMatch(/^Strong support/);
  });

  it("publicConfidenceLabel caps one source to the evidence stage, verified or not", () => {
    expect(publicConfidenceLabel(92, { sourceCount: 1 })).toBe("Single source");
    expect(publicConfidenceLabel(92, { sourceCount: 1, verified: true })).toBe("Single source");
    expect(publicConfidenceLabel(92, { sourceCount: 2 })).toBe("Strong support");
  });

  it.each(LEAGUES)("%s: no surface prints 'Strong' for a one-source story (journey label, pill, lead)", (league) => {
    for (const situation of [
      canonicalSituationToBoardSituation(canonical({ league })),
      canonicalSituationToBoardSituation(oddsCanonical(league)),
      boardRow(league, signal({ confidence: 99 })),
    ]) {
      expect(renderAllSurfaces(situation)).not.toMatch(/\bStrong\b/);
    }
  });

  it("the story card's Confidence pill prints the journey only with 2+ sources, else the stage", () => {
    const single = toSituationStoryCardData(toSituationRowData(canonicalSituationToBoardSituation(canonical())));
    const card = render(<SituationStoryCard story={single} />);
    expect(text(card.container)).toContain("Single source");
    cleanup();
    const two = toSituationStoryCardData(toSituationRowData(canonicalSituationToBoardSituation(canonical({ distinctRealSources: 2 }))));
    expect(text(render(<SituationStoryCard story={two} />).container)).toMatch(/Strong support (at the opening report|within)/);
  });

  it("homepage confidence display and overlay cap one source", () => {
    const overlay = { confidence: { current: 92 }, sourceSummary: { count: 1, convergence: "" }, escalationState: "Developing" } as never;
    expect(confidenceDisplay(overlay).text).not.toMatch(/Strong/);
    const { container } = render(<EdgeSetterOverlay data={overlay} />);
    expect(text(container)).not.toMatch(/\bStrong\b/);
  });
});

/* ── 2. lead eligibility ──────────────────────────────────────────────────── */

describe("2. a lead needs a non-odds source or 2+ distinct sources", () => {
  it.each(LEAGUES)("%s: the rule on each lineage", (league) => {
    expect(boardSituationQualifiesToLead(boardRow(league, lineMove(league)))).toBe(false);
    expect(boardSituationQualifiesToLead(boardRow(league, signal()))).toBe(true);
    expect(boardSituationQualifiesToLead(boardRow(league, lineMove(league, { sources: [...ODDS, ...ESPN], source_count: 2 })))).toBe(true);
    expect(boardSituationQualifiesToLead(canonicalSituationToBoardSituation(oddsCanonical(league)))).toBe(false);
    expect(boardSituationQualifiesToLead(canonicalSituationToBoardSituation(oddsCanonical(league, { distinctRealSources: 2 })))).toBe(true);
    expect(boardSituationQualifiesToLead(canonicalSituationToBoardSituation(canonical({ league })))).toBe(true);
  });

  it.each(LEAGUES)("%s: the top story skips a higher-ranked odds move for the injury", (league) => {
    const odds = boardRow(league, lineMove(league));
    const injury = { ...boardRow(league, signal({ id: "inj", confidence: 40, score: 10 })), id: "signal-inj" };
    expect(selectFeaturedSituation([odds, injury])?.id).toBe("signal-inj");
  });

  it.each(LEAGUES)("%s: odds only -> no lead (the quiet lead shows)", (league) => {
    const board = [boardRow(league, lineMove(league)), canonicalSituationToBoardSituation(oddsCanonical(league))];
    expect(selectFeaturedSituation(board)).toBeNull();
    const { container } = render(<FeaturedSituation situation={undefined} league={league} title="Quiet" />);
    expect(text(container)).toContain("Quiet");
  });

  it.each(LEAGUES)("%s: odds-only stories leave the lead lane and stay on the board", (league) => {
    const odds = { ...canonicalSituationToBoardSituation(oddsCanonical(league)), lane: "escalating" as const };
    const injury = { ...canonicalSituationToBoardSituation(canonical({ league, situationType: "injury", id: "sit_inj" })), lane: "escalating" as const };
    const out = withoutOddsOnlyLeadStories([odds, injury]);
    expect(out.map((s) => s.lane)).toEqual(["decision", "escalating"]);
    const merged = mergeCanonicalWithBoardSituations([odds], []);
    expect(merged).toHaveLength(1);
    expect(merged[0].lane).not.toBe("escalating");
  });

  it("homepage: an odds-only signal never leads or features", () => {
    expect(liveSignalQualifiesToLead(lineMove("NBA"))).toBe(false);
    expect(liveSignalQualifiesToLead(signal())).toBe(true);
    const odds = adaptSignalToSituation(lineMove("NBA", { game_id: null }));
    expect(selectHomepageLead([odds], [], [], NOW)).toBeNull();
  });
});

/* ── 3. verification state from evidence ──────────────────────────────────── */

describe("3. verification state is derived from distinct sources and the official flag", () => {
  it("the derivation", () => {
    expect(evidenceVerificationLabel(1, false)).toBe("Reported");
    expect(evidenceVerificationLabel(1, true)).toBe("Verified");
    expect(evidenceVerificationLabel(2, false)).toBe("Verified");
    expect(evidenceVerificationLabel(0, false)).toBe("Source check pending");
  });

  it.each(["breaking", "urgent", "escalated", "Escalating", "verified"])("lead with one source and engine word '%s' reads Reported", (word) => {
    const data = { ...toSituationRowData(boardRow("NBA", signal())), statusLabel: word, escalationState: "escalated" as const };
    for (const flag of [false, true]) {
      for (const presentation of ["default", "story"] as const) {
        const { container } = render(<FeaturedSituation situation={data} presentation={presentation} verificationStateEnabled={flag} />);
        const body = text(container);
        expect(body).not.toMatch(/\b(Breaking|Escalating|Escalated|Urgent|Verified)\b/);
        if (presentation === "default") expect(body).toContain("Reported");
        cleanup();
      }
    }
  });

  it("drawer and homepage overlay with the flag on print the evidence state, not the engine word", () => {
    vi.stubEnv("VITE_VERIFICATION_STATE_HOMEPAGE", "true");
    render(<SignalDetailDrawer open signal={adaptToNFLSignal(lineMove("NFL")) as never} sport="NFL" onClose={() => {}} />);
    expect(document.querySelector("[data-testid='verification-state-word']")?.textContent).toBe("Reported");
    cleanup();
    const overlay = render(
      <EdgeSetterOverlay
        verificationStateEnabled
        data={{ escalationState: "Escalating", verification: { state: "Escalating", basis: "" }, confidence: { current: 92 }, sourceSummary: { count: 1, convergence: "" } } as never}
      />,
    );
    expect(overlay.container.querySelector("[data-verification-word='true']")?.textContent).toBe("Reported");
    expect(confidenceDisplay({ verification: { state: "Escalating" }, sourceSummary: { count: 1 } } as never, true).text).toBe("Reported");
  });
});

/* ── 4. boilerplate and engine rationale ──────────────────────────────────── */

const BANNED = [
  /is being reviewed for team, player/i,
  /Sources checked/i,
  /Source support attached/i,
  /Timing tracked/i,
  /is the lead sports context/i,
  /Betting and market reaction are supporting evidence/i,
  /Reliable source quality is a meaningful contributor/i,
  /Independent confirmation is still limited/i,
  /Validator agreement/i,
  /Confidence building \+\d+/i,
  /under review/i,
  /watch tightening/i,
];

describe("4. no boilerplate and no engine rationale as card copy", () => {
  it("the rationale recogniser covers every sentence the engine writes", () => {
    for (const line of [
      "Reliable source quality is a meaningful contributor.",
      "Independent confirmation is still limited.",
      "Validator agreement is not yet strong enough to close the loop.",
      "Validator agreement is partial",
      "Confidence building +7",
      "Operational attention is warranted because evidence and timing pressure are rising.",
      "The current read depends on a limited evidence set.",
    ]) expect(isEngineRationale(line)).toBe(true);
    expect(isEngineRationale("Rolddy Muñoz — Designated for assignment")).toBe(false);
    expect(withoutEngineRationale("Rolddy Muñoz — Designated for assignment / Independent confirmation is still limited.")).toBe("Rolddy Muñoz — Designated for assignment");
    expect(ENGINE_RATIONALE_PATTERNS.length).toBeGreaterThan(20);
  });

  it.each(LEAGUES)("%s: guard — no banned phrase on any surface, any lineage", (league) => {
    const lineages = [
      canonicalSituationToBoardSituation(canonical({ league })),
      canonicalSituationToBoardSituation(canonical({ league, distinctRealSources: 3 })),
      canonicalSituationToBoardSituation(oddsCanonical(league)),
      boardRow(league, lineMove(league)),
      boardRow(league, signal()),
    ];
    for (const situation of lineages) {
      const body = renderAllSurfaces(situation);
      for (const phrase of BANNED) expect(body, `${situation.id}: ${phrase}`).not.toMatch(phrase);
      for (const pattern of ENGINE_RATIONALE_PATTERNS) expect(body, `${situation.id}: ${pattern}`).not.toMatch(pattern);
    }
  });

  it("the calibration badge prints the report count, not three claims of work", () => {
    const { container } = render(<AgentCalibrationBadge input={{ sourceCount: 1, timingLabel: "x" }} />);
    expect(text(container)).toContain("Single report");
    expect(text(container)).not.toMatch(/checked|attached|tracked|ES Agents/i);
  });
});

/* ── 5. "Confirmed" wording ───────────────────────────────────────────────── */

describe("5. no 'Confirmed' tab, toggle or lane title; lane copy claims nothing", () => {
  it("filter tab and toggle read Status reports in both variants", () => {
    for (const copyVariant of ["legacy", "editorial"] as const) {
      const { container } = render(<BoardPriorityControls copyVariant={copyVariant} onShowConfirmedChange={() => {}} onLaneChange={() => {}} />);
      const body = text(container);
      expect(body).not.toMatch(/Confirmed/);
      expect(body).toMatch(/Status reports/);
      cleanup();
      const lane = render(<SituationLane lane="confirmed" situations={[]} copyVariant={copyVariant} />);
      expect(text(lane.container)).not.toMatch(/Confirmed/);
      cleanup();
    }
    for (const league of LEAGUES) expect(Object.values(getLeagueBoardProfile(league).laneLabels).join(" ")).not.toMatch(/Confirmed/);
  });
});

/* ── 6. ticker ────────────────────────────────────────────────────────────── */

describe("6. the ticker prints what a card on the page says, with its report count", () => {
  it("headline + printed count; no 'watch tightening'; games skipped; capped", () => {
    const stories = [
      toSituationStoryCardData(toSituationRowData(canonicalSituationToBoardSituation(canonical()))),
      toSituationStoryCardData(toSituationRowData(boardRow("NFL", signal()))),
    ];
    const items = buildBoardTickerItems([...stories, { headline: "TOR @ SAS", league: "NBA", row: { kind: "game" } }]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/^MLB: .+ · Single report$/);
    expect(items.join(" ")).not.toMatch(/tightening|ES Agents|tracking/);
  });

  it("the count is the card's printed count, never the engine's sourceCount", () => {
    const story = toSituationStoryCardData(toSituationRowData(canonicalSituationToBoardSituation(canonical({ sourceCount: 3, distinctRealSources: 1 }))));
    expect(buildBoardTickerItems([story])[0]).toMatch(/Single report$/);
  });
});

/* ── 7. slate ─────────────────────────────────────────────────────────────── */

describe("7. slate rows carry a day; other days' finals leave the strip; viewer's zone", () => {
  it("drops a final from another day, keeps today's final and every scheduled game", () => {
    const yesterday = new Date(NOW - 26 * 3_600_000);
    const games = [
      { id: "old", awayTeam: "MEM", homeTeam: "PHI", statusDescription: "Final", gameDate: yesterday },
      { id: "today", awayTeam: "DEN", homeTeam: "PHI", statusDescription: "Scheduled", gameDate: new Date(NOW + 3_600_000) },
      { id: "fri", awayTeam: "SAS", homeTeam: "DAL", statusDescription: "Scheduled", gameDate: new Date(NOW + 50 * 3_600_000) },
      { id: "done", awayTeam: "LAC", homeTeam: "PHX", statusDescription: "Final", gameDate: new Date(NOW) },
    ];
    expect(slateGamesForStrip(games as never, new Date(NOW)).map((g) => g.id)).toEqual(["today", "fri", "done"]);
  });

  it("the pill's time carries the weekday", () => {
    const pill = toLiveGamePillData({ id: "g", awayTeam: "DEN", homeTeam: "PHI", statusDescription: "Scheduled", gameDate: new Date("2026-12-03T00:10:00Z") } as never, 0, "nba");
    expect(pill.period).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2}:\d{2}/);
  });

  it.each([
    ["America/New_York", "Wed 7:10 PM EST"],
    ["Asia/Tokyo", "Thu 9:10 AM GMT+9"],
  ])("kickoff in %s is the viewer's zone, never a hardcoded UTC", (zone, expected) => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try {
      const out = formatKickoff("2026-12-03T00:10:00Z") ?? "";
      expect(out.replace(/ /g, " ")).toBe(expected);
      expect(out).not.toMatch(/UTC/);
    } finally {
      process.env.TZ = before;
    }
  });
});

/* ── 8. timing ────────────────────────────────────────────────────────────── */

describe("8. 'Pre-tip' only inside the window; 'now' is not a move", () => {
  const nbaMove = (gameTime: string) => {
    const ls = lineMove("NBA", { game_id: "g1", signal_time: hoursAgo(4), created_at: hoursAgo(4) });
    const game = { id: "g1", awayTeam: "DEN", homeTeam: "PHI", away_team: "DEN", home_team: "PHI", game_time: gameTime, gameDate: new Date(gameTime), status: "scheduled", league: "NBA" };
    const situation = buildBoardSituations({ league: "NBA", games: [], allGames: [game] as never, signals: [adaptToV2Signal(ls, "NBA")] as never }).find((s) => s.kind === "signal")!;
    return toSituationStoryCardData(toSituationRowData(situation), [game] as never);
  };

  it("two days out: the age, not 'Pre-tip'", () => {
    const story = nbaMove(hoursAhead(48));
    expect(story.timing).toMatch(/^Updated /);
    expect(story.timing).not.toMatch(/Pre-tip/);
  });

  it("two hours before tip: 'Pre-tip market reaction'", () => {
    expect(nbaMove(hoursAhead(2)).timing).toBe("Pre-tip market reaction");
  });

  it("a line with no checkable opener prints the current line, not 'now'", () => {
    const move = resolveMarketMove({ open: 216.5, current: 218.5, openTotal: 214.5, league: "NBA", marketImpact: "total moved 2 up" });
    expect(move?.fromOpener).toBe(false);
    expect(move?.text).toBe("Total 218.5");
    expect(move?.text).not.toMatch(/now/);
  });
});

/* ── 9. roster moves ──────────────────────────────────────────────────────── */

describe("9. a gameless roster move is a status report, tagged as one, printed once", () => {
  const dfa = () => signal({
    id: "dfa", league: "MLB", signal_type: "transaction", headline: "Rolddy Muñoz — Designated for assignment",
    team: "ATL", player: "Rolddy Muñoz", injury_designation: null, sources: [{ name: "MLB StatsAPI", type: "league_api" }],
    signal_time: hoursAgo(2), created_at: hoursAgo(2),
  });

  it("lane and tag", () => {
    const merged = mergeCanonicalWithBoardSituations([], [boardRow("MLB", dfa())]);
    expect(merged[0].lane).toBe("confirmed");
    const story = toSituationStoryCardData(toSituationRowData(merged[0]));
    expect(story.storyType).toBe("Roster move");
    expect(text(render(<SituationStoryCard story={story} />).container)).not.toMatch(/Matchup watch/);
  });

  it("the canonical situation and the signal for the same event are one story", () => {
    const merged = mergeCanonicalWithBoardSituations([canonicalSituationToBoardSituation(canonical())], [boardRow("MLB", dfa())]);
    expect(merged.filter((s) => /Mu.oz/.test(s.title))).toHaveLength(1);
  });
});

/* ── 10. headlines ────────────────────────────────────────────────────────── */

describe("10. an injury headline is built from structured facts", () => {
  it.each([
    ["NFL", "James Neal III (Undisclosed) — OUT", "James Neal III", "HOU"],
    ["NBA", "Cormac Ryan (undisclosed) — Day-to-day", "Cormac Ryan", "MIL"],
  ] as const)("%s: %s", (league, headline, player, team) => {
    const story = toSituationStoryCardData(toSituationRowData(boardRow(league, signal({ headline, player, team, body: "out", injury_designation: league === "NFL" ? "OUT" : "Day-To-Day" }))));
    expect(story.headline).toBe(`${player} injury puts ${team} availability in focus`);
    expect(story.headline).not.toMatch(/\(/);
    // The lead's title goes through featuredCopy, not the card headline: same template.
    const lead = featuredCopy(boardRow(league, signal({ headline, player, team, body: "out", injury_designation: league === "NFL" ? "OUT" : "Day-To-Day" })), league);
    expect(lead.title).toBe(`${player} injury puts ${team} availability in focus`);
  });
});

/* ── 11 + homepage ────────────────────────────────────────────────────────── */

describe("11. homepage: logo alt and ticker", () => {
  it("the logo is 'EdgeSetter' and the ticker asserts no movement", async () => {
    vi.mocked(useAuth).mockReturnValue({ email: null, user: null, isPro: false, authLoading: false, login: vi.fn(), logout: vi.fn() } as never);
    vi.mocked(fetchSignals).mockResolvedValue([lineMove("NBA", { matchup: "Denver Nuggets @ Philadelphia 76ers" }), signal({ id: "inj2", sources: TWO, source_count: 2 })]);
    vi.mocked(fetchLiveGamesForSituations).mockResolvedValue([]);
    render(<LiveIntelligenceHome />);
    await waitFor(() => expect(document.querySelector(".live-intel-ticker")).not.toBeNull());
    const alts = Array.from(document.querySelectorAll("img")).map((img) => img.getAttribute("alt") ?? "");
    expect(alts).not.toContain("EdgeSetter Intelligence Verified");
    const ticker = document.querySelector(".live-intel-ticker")?.textContent ?? "";
    expect(ticker).not.toMatch(/tightening|update active|watch item/);
  });
});
