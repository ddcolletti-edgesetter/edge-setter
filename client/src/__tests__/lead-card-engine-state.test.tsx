/**
 * The NFL board's lead on prod (2026-12-10): "Saquon Barkley injury" (PHI),
 * first posted Dec 9 by Philadelphia Inquirer Eagles. Its entire body was the
 * line "official update".
 *
 * Path: lifecycleState "official" → timingStageLabel "official confirmation"
 * → relatedWatchItems → cleanStoryLine → publicStoryText ("official
 * confirmation" → "official update") → story.relatedItems. The lead block hid
 * the other item ("2 reports") as an evidence phrase, and the Timing pill read
 * "Confirmed update", so "official update" was all that was left.
 *
 *  1. Engine state (lifecycle/timing stage words, confidence reasons, the
 *     pipeline's "PHI: injury update" category line) never prints as story
 *     text on any card.
 *  2. A story whose card has no line of fact (who, what or status) is demoted
 *     below every story that has one. Scoring and lifecycle are untouched.
 *
 * The fixture is the prod record's shape and values (trimmed: hashes and the
 * calibration fields the board does not read are omitted).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render } from "@testing-library/react";

import { canonicalSituationToBoardSituation } from "@/lib/situationAdapters";
import { selectFeaturedSituation as selectFromPool, type BoardSituation } from "@/lib/boardSituations";
import { selectFeaturedSituation } from "@/lib/leadRanker";
import {
  situationHasStoryFact,
  storyCardHasFact,
  toSituationRowData,
  toSituationStoryCardData,
} from "@/components/board/boardAdapters";
import { FeaturedSituation } from "@/components/board/FeaturedSituation";
import { SituationStoryCard } from "@/components/board/SituationStoryCard";
import { isEngineStateText, withoutEngineState } from "@/lib/engineRationale";
import type { CanonicalSituation } from "@/lib/situationsApi";

const NOW = Date.parse("2026-12-10T02:00:00.000Z");

function barkley(over: Partial<CanonicalSituation> = {}): CanonicalSituation {
  return {
    id: "sit_412d1ef4e44b485991347d90",
    title: "Saquon Barkley injury",
    summary: "PHI: injury update",
    sport: "football",
    league: "NFL",
    teams: ["PHI"],
    players: ["Saquon Barkley"],
    situationType: "injury",
    lifecycleState: "official",
    lifecycleExplanation: "An official source or resolution has closed the verification loop.",
    confidence: 100,
    confidenceLabel: "very high",
    confidenceFactors: {
      scores: { contradiction_penalty: 0, freshness: 10, independent_confirmations: 10, market_alignment: 0, official_confirmation: 24, source_reliability: 19.58, validator_agreement: 7 },
      whyConfidenceIncreased: ["Confidence increased by 42 points as newer evidence strengthened the read."],
      whyConfidenceDecreased: [],
      evidenceThatMattersMost: ["Official confirmation is now part of the evidence set."],
      whatRemainsUncertain: ["Validator agreement is not yet strong enough to close the loop."],
    },
    severity: "high",
    escalationScore: 83,
    timingPressure: "low",
    operationalVisibilityScore: 93,
    lastUpdatedAt: "2026-12-09T22:28:55.411Z",
    firstSeenAt: "2026-12-04T21:15:01.789Z",
    evidenceCount: 4,
    sourceCount: 3,
    distinctRealSources: 2,
    latestEvidence: [
      { eventType: "injury_update", sourceType: "rss", timestamp: "2026-12-09T22:28:55.411Z", confidenceDelta: 42, marketImpact: null, validatorAgreement: "Validator agreement is partial", summary: "PHI: injury update", replayHash: "a" },
      { eventType: "snapshot_created", sourceType: null, timestamp: "2026-12-09T22:28:55.411Z", confidenceDelta: null, marketImpact: null, validatorAgreement: null, summary: "snapshot_created", replayHash: "b" },
      { eventType: "snapshot_created", sourceType: null, timestamp: "2026-12-09T22:13:56.736Z", confidenceDelta: null, marketImpact: null, validatorAgreement: null, summary: "snapshot_created", replayHash: "c" },
      { eventType: "injury_update", sourceType: "rss", timestamp: "2026-12-09T22:13:56.736Z", confidenceDelta: 0, marketImpact: null, validatorAgreement: "Validator agreement is partial", summary: "PHI: injury update", replayHash: "d" },
    ],
    stateHistoryPreview: [
      { previousState: "emerging", newState: "official", reason: "Official confirmation moved situation to earned finality", timestamp: "2026-12-09T22:28:55.411Z", replayHash: "e" },
      { previousState: "emerging", newState: "emerging", reason: "Lifecycle advanced to emerging from evidence count and explainable confidence", timestamp: "2026-12-09T22:13:56.736Z", replayHash: "f" },
    ],
    confidenceHistoryPreview: [
      { previousConfidence: 29, newConfidence: 71, delta: 42, reasons: ["Official confirmation materially supports the situation", "Independent confirmations show convergence beyond a single source"], timestamp: "2026-12-09T22:28:55.411Z", replayHash: "g" },
    ],
    replayHash: "r",
    sourceTrail: [
      { source_id: "rss_inquirer_eagles", source_name: "Philadelphia Inquirer Eagles", source_published_at: "2026-12-09T22:10:54.000Z", spotted_at: "2026-12-09T22:13:56.736Z", older_post: false },
      { source_id: "rss_eagles_official", source_name: "Philadelphia Eagles Official", source_published_at: "2026-12-09T22:19:33.000Z", spotted_at: "2026-12-09T22:28:55.411Z", older_post: false },
    ],
    source_published_at: "2026-12-09T22:10:54.000Z",
    source_published_by: "rss_inquirer_eagles",
    source_published_name: "Philadelphia Inquirer Eagles",
    latest_published_at: "2026-12-09T22:19:33.000Z",
    ...over,
  } as CanonicalSituation;
}

/** A story with a fact: the same shape, a lower confidence, and a summary that says something. */
function goedert(over: Partial<CanonicalSituation> = {}): CanonicalSituation {
  return barkley({
    id: "sit_goedert",
    title: "Dallas Goedert injury",
    summary: "Goedert did not practice Wednesday with a shoulder injury and is not expected to play Sunday.",
    players: ["Dallas Goedert"],
    // An active story (an emerging one sits in the background lane, which
    // never leads whatever its card says).
    lifecycleState: "escalating",
    confidence: 71,
    ...over,
  });
}

const board = (c: CanonicalSituation): BoardSituation => canonicalSituationToBoardSituation(c);
const card = (c: CanonicalSituation) => toSituationStoryCardData(toSituationRowData(board(c)));
const storyLines = (c: ReturnType<typeof card>) =>
  [c.dek, c.whatHappened, c.whyItMatters, c.watchNext, ...(c.relatedItems ?? [])].filter((line): line is string => Boolean(line));

// The fixtures are dated 2026-12-09/10, and the board adapter ages stories
// against the real clock (isStaleBoardSituation in lib/situationAdapters), so
// pin it to NOW or the stories go stale and nothing can lead.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("engine state never prints as story text", () => {
  it.each([
    "official update",
    "Official confirmation",
    "official confirmation.",
    "public confirmation",
    "Confirmed update",
    "Market moving",
    "Official confirmation materially supports the situation",
    "Independent confirmations show convergence beyond a single source",
    "Confidence remains low and watch-only",
    "Official confirmation moved situation to earned finality",
    "Lifecycle advanced to emerging from evidence count and explainable confidence",
    "An official source or resolution has closed the verification loop.",
    "Validator agreement is partial",
    "PHI: injury update",
    "Eyioma Uwazurike — injury report",
  ])("%s is engine state and is removed whole", (line) => {
    expect(isEngineStateText(line)).toBe(true);
    expect(withoutEngineState(line)).toBeUndefined();
  });

  it("keeps the fact and drops the engine sentence beside it", () => {
    const mixed = "Barkley left practice with an ankle injury. Official confirmation materially supports the situation.";
    expect(withoutEngineState(mixed)).toBe("Barkley left practice with an ankle injury.");
  });

  it.each([
    "Barkley left practice with an ankle injury.",
    "The Eagles say the update on Barkley is official: he will play Sunday.",
    "PHI: -3.5 → -2.5",
    "Jaxon Smith-Njigba injury: limited in practice with a hamstring strain.",
    "Dallas Goedert (Shoulder) — OUT",
  ])("%s is story text and is left alone", (line) => {
    expect(isEngineStateText(line)).toBe(false);
    expect(withoutEngineState(line)).toBe(line);
  });

  it("the Barkley lead card has no engine-state line (it printed \"official update\")", () => {
    const c = card(barkley());
    expect(c.relatedItems).not.toContain("official update");
    for (const line of storyLines(c)) expect(isEngineStateText(line), line).toBe(false);
  });

  it("the lead block does not render \"official update\" for the Barkley record", () => {
    const row = toSituationRowData(board(barkley()));
    const { container } = render(<FeaturedSituation situation={row} presentation="story" league="NFL" />);
    expect(container.textContent ?? "").not.toMatch(/official update/i);
    expect(container.textContent ?? "").toContain("Saquon Barkley");
  });

  it.each(["official", "confirmed", "emerging", "escalating", "cooling"] as const)(
    "no story line is engine state on a %s card, on the card and as rendered",
    (lifecycleState) => {
      for (const c of [barkley({ lifecycleState }), goedert({ lifecycleState })]) {
        const data = card(c);
        for (const line of storyLines(data)) expect(isEngineStateText(line), `${lifecycleState}: ${line}`).toBe(false);
        const { container } = render(<SituationStoryCard story={data} />);
        expect(container.textContent ?? "").not.toMatch(/official update|official confirmation|materially supports|convergence beyond|PHI: injury update/i);
        cleanup();
      }
    },
  );
});

describe("a lead needs a line of fact", () => {
  it("the Barkley card has no fact; a card with a real summary does", () => {
    expect(storyCardHasFact(card(barkley()))).toBe(false);
    expect(situationHasStoryFact(board(barkley()))).toBe(false);
    expect(storyCardHasFact(card(goedert()))).toBe(true);
  });

  it("a status the card may print is a fact on its own", () => {
    const c = card(barkley());
    expect(storyCardHasFact({ ...c, injuryDesignation: "Out" })).toBe(true);
  });

  it("a report count, a bare designation or the headline again is not a fact", () => {
    const c = card(barkley());
    expect(storyCardHasFact({ ...c, relatedItems: ["2 reports"], whatHappened: undefined, dek: undefined })).toBe(false);
    expect(storyCardHasFact({ ...c, relatedItems: [], whatHappened: "out", dek: undefined })).toBe(false);
    expect(storyCardHasFact({ ...c, relatedItems: [], whatHappened: "Saquon Barkley injury", dek: undefined })).toBe(false);
  });

  it("a factless story is demoted below a story with a fact, even at higher confidence", () => {
    const pool = [board(barkley()), board(goedert())];
    expect(pool[0].confidence).toBeGreaterThan(pool[1].confidence);
    expect(selectFeaturedSituation(pool, NOW)?.id).toBe("canonical-sit_goedert");
  });

  it("ranking is otherwise unchanged: without the fact gate the higher-confidence story still wins", () => {
    const pool = [board(barkley()), board(goedert())];
    expect(selectFromPool(pool, NOW)?.id).toBe("canonical-sit_412d1ef4e44b485991347d90");
  });

  it("demoted, not removed: with no factual story the factless one still leads", () => {
    expect(selectFeaturedSituation([board(barkley())], NOW)?.id).toBe("canonical-sit_412d1ef4e44b485991347d90");
  });

  it("among factual stories the existing rank decides", () => {
    const higher = goedert({ id: "sit_higher", confidence: 90, players: ["A.J. Brown"], title: "A.J. Brown injury", summary: "Brown was limited in practice Wednesday with a knee issue." });
    const pool = [board(barkley()), board(goedert()), board(higher)];
    expect(selectFeaturedSituation(pool, NOW)?.id).toBe("canonical-sit_higher");
  });
});
