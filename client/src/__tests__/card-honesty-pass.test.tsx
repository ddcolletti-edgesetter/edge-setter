/**
 * Card honesty pass (follow-up to #174):
 *   1. dates on any Posted/Spotted time not today   -> lib/__tests__/sourceTiming.test.ts
 *   2. stale posts: age from publish time, no "Developing", out of Stories to Watch
 *   3. plain headlines: no "<TEAM> operator note", no "Player (<TEAM>)", no internal terms
 *   4. story page source trail: engine rows hidden, one line per source, count == lines
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { buildBoardSituations, selectFeaturedSituation, type BoardSituation } from "@/lib/boardSituations";
import { boardSituationQualifiesToLead } from "@/lib/leadEligibility";
import {
  canonicalSituationToBoardSituation,
  isStaleBoardSituation,
  mergeCanonicalWithBoardSituations,
} from "@/lib/situationAdapters";
import { isCoachingLabelOperatorNote, isUntitledOperatorNote } from "@/lib/boardStoryGame";
import { plainStoryTitle } from "@/lib/plainTitle";
import type { CanonicalSituation } from "@/lib/situationsApi";
import { toSituationRowData, toSituationStoryCardData } from "@/components/board/boardAdapters";
import { SituationStoryCard } from "@/components/board/SituationStoryCard";

vi.mock("@/lib/situationsApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/situationsApi")>();
  return { ...actual, useCanonicalSituation: vi.fn() };
});
// The page shell needs auth; the trail under test does not.
vi.mock("@/components/V2Shell", () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
import { useCanonicalSituation } from "@/lib/situationsApi";
import StoryDetail from "@/pages/StoryDetail";

const NOW = Date.parse("2026-12-09T18:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const daysAgo = (d: number) => hoursAgo(d * 24);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function canonical(overrides: Partial<CanonicalSituation> = {}): CanonicalSituation {
  return {
    id: "sit-1",
    title: "Josh Allen injury",
    summary: "Josh Allen (ankle) — Questionable",
    sport: "football",
    league: "NFL",
    teams: ["BUF"],
    players: ["Josh Allen"],
    situationType: "injury",
    lifecycleState: "developing",
    lifecycleExplanation: "",
    confidence: 70,
    confidenceLabel: "medium",
    confidenceFactors: {
      scores: { source_reliability: 18, independent_confirmations: 18, market_alignment: 0, validator_agreement: 7, official_confirmation: 0, freshness: 10, contradiction_penalty: 0 },
      whyConfidenceIncreased: [],
      whyConfidenceDecreased: [],
      evidenceThatMattersMost: [],
      whatRemainsUncertain: [],
    },
    severity: "high",
    escalationScore: 90,
    timingPressure: "high",
    operationalVisibilityScore: 95,
    lastUpdatedAt: hoursAgo(1),
    firstSeenAt: hoursAgo(2),
    evidenceCount: 3,
    sourceCount: 3,
    distinctRealSources: 2,
    latestEvidence: [
      { eventType: "injury_update", sourceType: "scrape", timestamp: hoursAgo(1), confidenceDelta: null, marketImpact: null, validatorAgreement: null, summary: "Josh Allen (ankle) — Questionable", replayHash: "e1" },
      { eventType: "snapshot_created", sourceType: null, timestamp: hoursAgo(1), confidenceDelta: null, marketImpact: null, validatorAgreement: null, summary: "snapshot_created", replayHash: "e2" },
    ],
    stateHistoryPreview: [],
    confidenceHistoryPreview: [],
    replayHash: "r1",
    source_published_at: hoursAgo(2),
    source_published_by: "x_adamschefter",
    source_published_name: "@AdamSchefter",
    spotted_at: hoursAgo(1.9),
    latest_published_at: hoursAgo(2),
    older_post: false,
    sourceTrail: [
      { source_id: "x_adamschefter", source_name: "@AdamSchefter", source_published_at: hoursAgo(2), spotted_at: hoursAgo(1.9), older_post: false },
      { source_id: "espn", source_name: "ESPN", source_published_at: null, spotted_at: hoursAgo(1), older_post: false },
    ],
    ...overrides,
  } as CanonicalSituation;
}

const cardText = (situation: BoardSituation) =>
  render(<SituationStoryCard story={toSituationStoryCardData(toSituationRowData(situation), [])} />).container.textContent ?? "";

/* ── 2. stale posts ──────────────────────────────────────────────────────── */

describe("2. a story whose NEWEST post is more than 48h old", () => {
  // Re-ingested today (lastUpdatedAt 1h ago), but its only post is 112 days old.
  const stale = canonical({ id: "sit-stale", source_published_at: daysAgo(112), latest_published_at: daysAgo(112), older_post: true });

  it("old post + fresh post: NOT stale (the newest post decides)", () => {
    const mixed = canonical({ id: "sit-mixed", source_published_at: daysAgo(112), latest_published_at: hoursAgo(3), older_post: true });
    const row = canonicalSituationToBoardSituation(mixed);
    expect(isStaleBoardSituation(row)).toBe(false);
    expect(row.statusLabel).not.toBe("Older post");
    expect(boardSituationQualifiesToLead(row)).toBe(true);
    // The Posted line still shows the earliest post, unchanged.
    expect(cardText(row)).toMatch(/Posted [A-Z][a-z]{2} \d{1,2}, /);
  });

  it("only old posts: stale", () => {
    const old = canonical({ id: "sit-old", source_published_at: daysAgo(10), latest_published_at: daysAgo(3) });
    const row = canonicalSituationToBoardSituation(old);
    expect(isStaleBoardSituation(row)).toBe(true);
    // The age is the newest post's.
    expect(row.timeLabel).toBe("Posted 3d ago");
  });

  it("no publish time: never stale", () => {
    const none = canonical({ id: "sit-none", source_published_at: null, latest_published_at: null, source_published_by: null, source_published_name: null });
    expect(isStaleBoardSituation(canonicalSituationToBoardSituation(none))).toBe(false);
    // An older server that sends no latest_published_at at all: never stale either.
    const older = canonical({ id: "sit-older-server", source_published_at: daysAgo(112), latest_published_at: undefined });
    expect(isStaleBoardSituation(canonicalSituationToBoardSituation(older))).toBe(false);
  });

  it("prints its age from the publish time, not our ingest time", () => {
    const row = canonicalSituationToBoardSituation(stale);
    expect(row.timeLabel).toBe("Posted 112d ago");
    const text = cardText(row);
    expect(text).toContain("Posted 112d ago");
    expect(text).not.toMatch(/\b1h ago\b/);
  });

  it("never reads 'Developing'", () => {
    const row = canonicalSituationToBoardSituation(stale);
    expect(row.statusLabel).toBe("Older post");
    expect(cardText(row)).not.toMatch(/developing/i);
  });

  it("leaves Stories to Watch for the background lane and cannot lead", () => {
    const row = canonicalSituationToBoardSituation(stale);
    expect(isStaleBoardSituation(row)).toBe(true);
    expect(boardSituationQualifiesToLead(row)).toBe(false);
    const fresh = canonicalSituationToBoardSituation(canonical({ id: "sit-fresh" }));
    const merged = mergeCanonicalWithBoardSituations([{ ...row, lane: "escalating" }, { ...fresh, lane: "escalating" }], []);
    expect(merged.find((s) => s.id === row.id)?.lane).toBe("background");
    expect(merged.find((s) => s.id === fresh.id)?.lane).toBe("escalating");
    // Still on the board (reachable through the lane filters), just not featured.
    expect(merged.map((s) => s.id)).toContain(row.id);
    expect(selectFeaturedSituation(merged, NOW)?.id).toBe(fresh.id);
  });

  it("leaves a fresh post alone, and a stale-at-48h boundary post too", () => {
    expect(isStaleBoardSituation(canonicalSituationToBoardSituation(canonical({ latest_published_at: hoursAgo(48) })))).toBe(false);
    expect(isStaleBoardSituation(canonicalSituationToBoardSituation(canonical({ latest_published_at: null })))).toBe(false);
  });
});

/* ── 3. headlines ────────────────────────────────────────────────────────── */

const INTERNAL = /operator|validator|snapshot_created|scrape/i;

describe("3. plain headlines", () => {
  it("rewrites the stored shapes", () => {
    expect(plainStoryTitle("LAC operator note", "LAC — coaching firing")).toBe("LAC: coaching firing");
    expect(plainStoryTitle("LAC operator note", "Player (LAC) — coaching firing")).toBe("LAC: coaching firing");
    expect(plainStoryTitle("LAC operator note", "")).toBe("LAC: team news");
    expect(plainStoryTitle("Player (LAC) — coaching firing")).toBe("LAC: coaching firing");
    expect(plainStoryTitle("Team (PHI) — eligibility ruling: cleared to play")).toBe("PHI: eligibility ruling: cleared to play");
    expect(plainStoryTitle("LAC — coaching firing")).toBe("LAC: coaching firing");
    // A real name is left alone.
    expect(plainStoryTitle("Josh Allen injury")).toBe("Josh Allen injury");
    expect(plainStoryTitle("Brendan Sorsby (TTU) — eligibility ruling")).toBe("Brendan Sorsby (TTU) — eligibility ruling");
  });

  it("a canonical operator note card reads '<TEAM>: <event>', with no internal term", () => {
    const note = canonicalSituationToBoardSituation(canonical({
      id: "sit-note", title: "LAC operator note", summary: "LAC — coaching firing", teams: ["LAC"], players: [],
      situationType: "operator_note", source_published_at: null, source_published_by: null, source_published_name: null, sourceTrail: [],
    }));
    const story = toSituationStoryCardData(toSituationRowData(note), []);
    expect(story.headline).toBe("LAC: coaching firing");
    expect(cardText(note)).not.toMatch(INTERNAL);
  });

  it("a signal titled 'Player (LAC) — coaching firing' reads 'LAC: coaching firing'", () => {
    const [row] = buildBoardSituations({
      league: "NFL", games: [], allGames: [],
      signals: [{ id: "sig-1", type: "transaction", team: "LAC", player: null, headline: "Player (LAC) — coaching firing", detail: "", verdict: "likely", confidence: 70, source_count: 1, timestamp: "1h ago", isoTimestamp: hoursAgo(1) }] as never[],
    }).filter((s) => s.kind === "signal");
    const story = toSituationStoryCardData(toSituationRowData(row), []);
    expect(story.headline).toBe("LAC: coaching firing");
    expect(story.headline).not.toMatch(/Player \(/);
  });

  it("the hide rules still see the stored operator-note shapes", () => {
    const untitled = canonicalSituationToBoardSituation(canonical({ title: "operator note", teams: [], players: [], situationType: "operator_note", summary: "" }));
    expect(isUntitledOperatorNote(untitled)).toBe(true);
    const label = canonicalSituationToBoardSituation(canonical({ title: "DEN operator note", teams: ["DEN"], players: [], situationType: "operator_note", summary: "DEN — coaching change" }));
    expect(isCoachingLabelOperatorNote(label)).toBe(true);
    // The server's new plain title for the same note.
    const plain = canonicalSituationToBoardSituation(canonical({ title: "DEN: coaching change", teams: ["DEN"], players: [], situationType: "operator_note", summary: "DEN: coaching change" }));
    expect(isCoachingLabelOperatorNote(plain)).toBe(true);
  });
});

/* ── 4. story page source trail ──────────────────────────────────────────── */

describe("4. story page source trail", () => {
  function renderStory(situation: CanonicalSituation) {
    vi.mocked(useCanonicalSituation).mockReturnValue({ situation, loading: false, notFound: false, error: null, refresh: vi.fn() } as never);
    return render(<StoryDetail params={{ id: situation.id }} />).container;
  }

  it("one line per real source with its Posted and Spotted times; the count equals the lines", () => {
    const page = renderStory(canonical());
    const lines = [...page.querySelectorAll('[data-testid="source-trail-line"]')].map((el) => el.textContent ?? "");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^@AdamSchefter/);
    expect(lines[0]).toMatch(/Posted \d{1,2}:\d{2}\s?[AP]M/);
    expect(lines[0]).toMatch(/Spotted by ES \d{1,2}:\d{2}\s?[AP]M/);
    expect(lines[1]).toMatch(/^ESPN/);
    expect(lines[1]).not.toMatch(/Posted/);
    expect(lines[1]).toMatch(/Spotted by ES/);
    const trail = page.querySelector('[data-testid="source-trail"]')?.textContent ?? "";
    expect(trail).toContain("2 reports");
  });

  it("prints no engine row and no internal term", () => {
    const page = renderStory(canonical({
      title: "LAC operator note", summary: "LAC — coaching firing", teams: ["LAC"], players: [], situationType: "operator_note",
    }));
    const text = page.textContent ?? "";
    expect(text).not.toMatch(INTERNAL);
    expect(text).toContain("LAC: coaching firing");
    expect(text).toContain("Team news");
  });
});
