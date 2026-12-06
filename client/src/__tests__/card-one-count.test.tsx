/**
 * Every count a card prints comes from ONE number: its distinct sources, by
 * the server's source identity rule (lib/sourceIdentity, lib/reportCount).
 *
 * Prod /nba, 2026-12-02: the PHI@ATL Game Windows card printed three counts
 * for one odds feed re-polled:
 * - Source trail "Single report" (distinct sources),
 * - Evidence "12 reports" (evidenceCount: one evidence event per poll),
 * - the Matchup focus line "2 reports / Validator agreement is partial"
 *   (the canonical sourceCount: the feed plus the engine's own snapshots).
 * SAS@DAL read 10; DEN@PHI, CHA@BOS and BKN@OKC read 4.
 *
 * These tests render cards holding 12 odds-feed signals from one feed and
 * check every printed count on the card reads 1 / "Single report".
 */

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render } from "@testing-library/react";

import { adaptToV2Signal, type LiveSignal } from "@/lib/signalsApi";
import { buildBoardSituations, type BoardGameInput, type BoardSituation } from "@/lib/boardSituations";
import { canonicalSituationToBoardSituation } from "@/lib/situationAdapters";
import type { CanonicalSituation } from "@/lib/situationsApi";
import { toSituationRowData, toSituationStoryCardData } from "@/components/board/boardAdapters";
import { SituationStoryCard } from "@/components/board/SituationStoryCard";
import { SituationRow } from "@/components/board/SituationRow";
import { FeaturedSituation } from "@/components/board/FeaturedSituation";
import { BoardSignalRail } from "@/components/BoardSignalRail";
import { buildBoardTickerItems } from "@/components/LiveTicker";

afterEach(cleanup);

const T0 = "2026-12-02T15:00:00.000Z";

// The fixtures are dated around T0, and the board reads ages off the wall
// clock (the signal rail drops rows older than 48h). Pin "now" to an hour
// after T0, before the module-level fixtures below are built, so the file
// does not go red once T0 ages out. Only Date is faked: React's timers run.
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(Date.parse(T0) + 3_600_000));
afterAll(() => vi.useRealTimers());

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

/**
 * Every source/report count printed in `text`, as numbers. "Single report" /
 * "single-source" / "one source" read as 1. Counts of other things ("4 line
 * moves", "18 injuries") are not source counts and are not matched.
 */
function printedCounts(text: string): number[] {
  const out: number[] = [];
  const numeric = /\b(\d+)\s+(?:confirmed\s+)?(?:reports?|report checks?|sources?|evidence events?|events?)\b/gi;
  const single = /\bsingle[- ](?:confirmed )?(?:report|source|wire source)\b|\bone source\b|\bsingle-report\b/gi;
  let m: RegExpExecArray | null;
  while ((m = numeric.exec(text))) out.push(Number(m[1]));
  while ((m = single.exec(text))) out.push(1);
  if (/\bmultiple (?:reports|sources)\b/i.test(text)) out.push(2);
  return out;
}

/** The card's text with a break between text nodes, as a reader sees it. */
function textOf(container: HTMLElement): string {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (walker.nextNode()) parts.push(walker.currentNode.textContent ?? "");
  return parts.join(" | ");
}

function expectEveryCountIsOne(text: string) {
  const counts = printedCounts(text);
  expect(counts.length).toBeGreaterThan(0);
  expect(counts, text).toEqual(counts.map(() => 1));
  expect(text).not.toMatch(/\b(?:12|2) reports?\b/);
}

/* ── 12 odds-feed signals from one feed, on one game ─────────────────────── */

function liveSignal(over: Partial<LiveSignal> = {}): LiveSignal {
  return {
    id: "sig",
    league: "NBA",
    game_id: null,
    signal_type: "line_move",
    headline: "PHI-ATL total moves",
    body: "Total 227.5 → 229.5.",
    action_note: "Watch the line.",
    why_it_matters: "",
    team: "ATL",
    player: null,
    matchup: "PHI @ ATL",
    sources: [],
    source_count: 1,
    verdict: "likely",
    confidence: 88,
    confirmation_strength: "Corroborated",
    line_movement: { open: 227.5, current: 229.5, delta: 2, direction: "up" },
    injury_designation: null,
    lineup_status: null,
    weather_note: null,
    betting_relevance: true,
    fantasy_relevance: false,
    score: 70,
    score_band: "Strong",
    urgency_label: "WATCH",
    urgency_reason: "r",
    trust_label: "Developing",
    score_explanation: "",
    breakdown: { confidenceScore: 1, sourceQualityScore: 1, marketImpactScore: 1, recencyBonus: 1, relevanceScore: 1, contextScore: 1 },
    raw_event_ids: [],
    signal_time: T0,
    created_at: T0,
    updated_at: T0,
    outcome_id: null,
    ...over,
  } as LiveSignal;
}

const PHI_ATL: BoardGameInput = {
  id: "NBA_2026_12_03_PHI_ATL",
  awayTeam: "PHI",
  homeTeam: "ATL",
  gameDate: new Date("2026-12-03T00:30:00.000Z"),
  statusDescription: "Scheduled",
};

// The prod shapes of one odds feed: a keyed sportsbook entry, an older
// unkeyed sportsbook entry, and the processor's fallback merged with a book
// name (["the_odds_api", "DraftKings"]). The per-row source_count is the
// number of books, which is what used to print as "reports".
const BOOKS = ["DraftKings", "FanDuel", "BetMGM", "Caesars"];
const oddsSignals = Array.from({ length: 12 }, (_, i) => {
  const book = BOOKS[i % BOOKS.length];
  const sources = i % 3 === 0
    ? [{ key: "the_odds_api", name: book, type: "sportsbook" }]
    : i % 3 === 1
      ? [{ name: book, type: "sportsbook" }]
      : [{ name: "the_odds_api", type: "api" }, { name: book, type: "sportsbook" }];
  return adaptToV2Signal(liveSignal({
    id: `odds-${i}`,
    game_id: String(PHI_ATL.id),
    sources: sources as LiveSignal["sources"],
    source_count: 1 + (i % 4),
    signal_time: new Date(Date.parse(T0) - i * 600_000).toISOString(),
  }), "NBA");
});

function gameRow(): BoardSituation {
  const situations = buildBoardSituations({ league: "NBA", games: [PHI_ATL], signals: oddsSignals });
  const row = situations.find((s) => s.kind === "game" && String(s.gameId) === String(PHI_ATL.id));
  if (!row) throw new Error("no game row");
  return row;
}

describe("a game card holding 12 signals from one odds feed", () => {
  it("attaches all 12 and counts one source", () => {
    const row = gameRow();
    expect(row.relatedSignalIds).toHaveLength(12);
    expect(row.distinctRealSources).toBe(1);
  });

  it("story card: Source trail, Evidence, Matchup focus and the bar all read 1 / Single report", () => {
    const story = toSituationStoryCardData(toSituationRowData(gameRow()), [PHI_ATL as never]);
    const { container, getByTestId } = render(<SituationStoryCard story={story} />);
    const text = textOf(container);
    expect(text).toContain("Single report");
    expect(getByTestId("story-progress-label").textContent).toBe("Single report");
    expectEveryCountIsOne(text);
  });

  it("board row, both copy variants: every count reads 1", () => {
    for (const copyVariant of ["editorial", "legacy"] as const) {
      const { container } = render(<SituationRow situation={toSituationRowData(gameRow())} copyVariant={copyVariant} />);
      expectEveryCountIsOne(textOf(container));
      cleanup();
    }
  });

  it("featured lead: Evidence strength, Source support and the Reports pill read 1", () => {
    for (const presentation of ["default", "story"] as const) {
      const { container } = render(<FeaturedSituation situation={toSituationRowData(gameRow())} presentation={presentation} league="NBA" />);
      expectEveryCountIsOne(textOf(container));
      cleanup();
    }
  });

  it("signal feed: the row prints its evidence stage (Single source), never 'Strong pattern match'", () => {
    const signalRows = buildBoardSituations({ league: "NBA", games: [], signals: oddsSignals }).filter((s) => s.kind === "signal");
    expect(signalRows.length).toBeGreaterThan(1);
    const { container } = render(<BoardSignalRail situations={signalRows} />);
    const text = textOf(container);
    expect(text).not.toMatch(/pattern match/i);
    expect(text).toContain("Single source");
    expectEveryCountIsOne(text);
  });
});

/* ── the canonical card prod printed: evidenceCount 12, sourceCount 2 ─────── */

function canonical(overrides: Partial<CanonicalSituation> = {}): CanonicalSituation {
  return {
    id: "sit-phi-atl",
    title: "Philadelphia 76ers at Atlanta Hawks total moves 227.5 → 229.5",
    summary: "PHI/ATL: 227.5 → 229.5 — market movement",
    sport: "basketball",
    league: "NBA",
    teams: ["PHI", "ATL"],
    players: [],
    situationType: "market",
    lifecycleState: "developing",
    lifecycleExplanation: "",
    confidence: 66,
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
    timingPressure: "high",
    operationalVisibilityScore: 100,
    lastUpdatedAt: hoursAgo(1),
    firstSeenAt: hoursAgo(70.5),
    evidenceCount: 12, // one odds feed, re-polled
    sourceCount: 2, // that feed + the engine's snapshots
    distinctRealSources: 1,
    latestEvidence: [
      { eventType: "line_move", sourceType: "api", timestamp: hoursAgo(1), confidenceDelta: null, marketImpact: "total moved 2 up", validatorAgreement: "Validator agreement is partial", summary: "PHI/ATL: 227.5 → 229.5 — market movement", replayHash: "h1" },
    ],
    stateHistoryPreview: [],
    // Peak 66 ("Still forming") reached 69h 27m after first seen: prod's
    // "Still forming within 69h 27m".
    confidenceHistoryPreview: [{ previousConfidence: 50, newConfidence: 66, delta: 16, reasons: [], timestamp: new Date(Date.parse(hoursAgo(70.5)) + (69 * 60 + 27) * 60_000).toISOString(), replayHash: "c" }],
    replayHash: "r1",
    ...overrides,
  } as CanonicalSituation;
}

describe("the canonical PHI@ATL card prod printed", () => {
  it("story card prints 1 everywhere: no '12 reports', no '2 reports' on the Matchup focus line", () => {
    const story = toSituationStoryCardData(toSituationRowData(canonicalSituationToBoardSituation(canonical())));
    const { container } = render(<SituationStoryCard story={story} />);
    const text = textOf(container);
    expect(text).toContain("Matchup focus");
    // The engine's validator sentence no longer rides along (#151 item 4).
    expect(text).toContain("Single report");
    expect(text).not.toMatch(/Validator agreement/);
    expectEveryCountIsOne(text);
  });

  it("board row and featured lead print 1 everywhere", () => {
    const row = toSituationRowData(canonicalSituationToBoardSituation(canonical()));
    for (const node of [
      <SituationRow situation={row} copyVariant="editorial" />,
      <SituationRow situation={row} copyVariant="legacy" />,
      <FeaturedSituation situation={row} presentation="default" league="NBA" />,
      <FeaturedSituation situation={row} presentation="story" league="NBA" />,
    ]) {
      const { container } = render(node);
      expectEveryCountIsOne(textOf(container));
      cleanup();
    }
  });

  it("omits 'Still forming within 69h 27m': a journey prints only a level reached, in a clean duration", () => {
    const situation = canonicalSituationToBoardSituation(canonical());
    expect(situation.confidenceJourney).toBeUndefined();
    const story = toSituationStoryCardData(toSituationRowData(situation));
    const { container } = render(<SituationStoryCard story={story} />);
    expect(container.textContent ?? "").not.toMatch(/within \d+h \d+m/);

    // A level that WAS reached after more than a day reads in whole days.
    // Two distinct sources: one source prints no journey at all (#151 item 1).
    const strong = canonicalSituationToBoardSituation(canonical({
      distinctRealSources: 2,
      confidenceHistoryPreview: [{ previousConfidence: 50, newConfidence: 82, delta: 32, reasons: [], timestamp: new Date(Date.parse(hoursAgo(70.5)) + (69 * 60 + 27) * 60_000).toISOString(), replayHash: "c" }],
    }));
    expect(strong.confidenceJourney).toBe("Strong support within 3d");
  });

  it("ticker: one feed + the engine prints the card's one count, not 'N reports tracking market'", () => {
    // The ticker reads the rendered cards (#151 item 6), so its count is the
    // card's printed count by construction.
    const card = (c: CanonicalSituation) => toSituationStoryCardData(toSituationRowData(canonicalSituationToBoardSituation(c)));
    const one = buildBoardTickerItems([card(canonical())]).join(" ");
    expect(one).not.toMatch(/reports tracking/);
    expect(one).toMatch(/Single report$/);
    expect(buildBoardTickerItems([card(canonical({ distinctRealSources: 2 }))]).join(" ")).toMatch(/^NBA: .+ · 2 reports$/);
  });
});
