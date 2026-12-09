import { describe, expect, it } from "vitest";
import { confidenceInputFromRawEvent, eventHasOfficialSource, isOfficialSourceEntry } from "../situations-adapter";
import { computeSituationConfidence } from "../situations-confidence";
import { explainConfidenceFactors } from "../situations-api";
import type { LiveSignal, RawEvent } from "../types";

/**
 * official_confirmation is credited only when one of the event's sources is official (team, league,
 * MLB StatsAPI). Regression case: the LAC "coaching firing" story (sit_acae22718d0aca921cc05726) was
 * reported by Rapoport, Schefter and Breer on X. No official source, yet it carried
 * official_confirmation = 24 and "Official confirmation is now part of the evidence set", because the
 * processor marks every transaction verdict "confirmed".
 */

const OFFICIAL_SENTENCE = "Official confirmation is now part of the evidence set.";

function insiderEvent(handle: string, name: string, i: number): RawEvent {
  return {
    id: `raw_lac_${i}`,
    source_id: `x_${handle.toLowerCase()}`,
    source_type: "x",
    league: "NFL",
    game_id: null,
    team: "LAC",
    player: null,
    event_type: "transaction",
    payload: {
      headline: "Chargers fire head coach",
      transaction_type: "coaching firing",
      author: name,
      author_handle: handle,
      source_tier: "tier1",
      confirmation: "Corroborated",
      verdict: "confirmed",
      source_types: ["x", "social"],
      source_labels: [`${name} (@${handle})`],
      source_count: 1,
      sources: [{ id: `x_${handle.toLowerCase()}`, name, type: "social" }],
    },
    processed: false,
    processed_at: null,
    created_at: "2026-12-08T15:00:00.000Z",
    received_at: `2026-12-08T15:0${i}:00.000Z`,
  };
}

/** What handleTransaction produces for any transaction, whoever reported it. */
function transactionSignal(raw: RawEvent, confirmation = "Corroborated"): LiveSignal {
  const p = raw.payload as any;
  return {
    id: `sig_${raw.id}`,
    headline: "LAC — coaching firing",
    body: "",
    confidence: 92,
    verdict: "confirmed",
    confirmation_strength: confirmation,
    source_count: 1,
    sources: p.sources ?? [],
    betting_relevance: true,
  } as unknown as LiveSignal;
}

const LAC_INSIDERS = [
  insiderEvent("RapSheet", "Ian Rapoport", 1),
  insiderEvent("AdamSchefter", "Adam Schefter", 2),
  insiderEvent("AlbertBreer", "Albert Breer", 3),
];

describe("official_confirmation needs an official source", () => {
  it("LAC case: three insiders, no official source → official_confirmation 0 and no official sentence", () => {
    for (const raw of LAC_INSIDERS) {
      const input = confidenceInputFromRawEvent(raw, transactionSignal(raw));
      expect(input.official_confirmation).toBe(0);
      const confidence = computeSituationConfidence(input);
      expect(confidence.factors.official_confirmation).toBe(0);
      expect(confidence.reasoning).not.toContain("Official confirmation materially supports the situation");
      const trail = [{ source_id: raw.source_id, source_name: (raw.payload as any).author as string }];
      const explained = explainConfidenceFactors(confidence.factors, [], {
        officialSourceInEvidence: trail.some((entry) => isOfficialSourceEntry(entry.source_id, entry.source_name)),
      });
      expect(explained.whyConfidenceIncreased).not.toContain(OFFICIAL_SENTENCE);
    }
  });

  it("a Consensus label is not an official source either", () => {
    const raw = LAC_INSIDERS[0];
    expect(confidenceInputFromRawEvent(raw, transactionSignal(raw, "Consensus")).official_confirmation).toBe(0);
  });

  it("an old row that still carries the factor prints no official sentence without an official source", () => {
    const stored = computeSituationConfidence({
      ...confidenceInputFromRawEvent(LAC_INSIDERS[0], transactionSignal(LAC_INSIDERS[0])),
      official_confirmation: 12,
    });
    expect(stored.factors.official_confirmation).toBe(24);
    const trail = LAC_INSIDERS.map((raw) => ({ source_id: raw.source_id, source_name: (raw.payload as any).author as string }));
    const officialSourceInEvidence = trail.some((entry) => isOfficialSourceEntry(entry.source_id, entry.source_name));
    expect(officialSourceInEvidence).toBe(false);
    expect(explainConfidenceFactors(stored.factors, [], { officialSourceInEvidence }).whyConfidenceIncreased)
      .not.toContain(OFFICIAL_SENTENCE);
    expect(explainConfidenceFactors(stored.factors, [], { officialSourceInEvidence: true }).whyConfidenceIncreased)
      .toContain(OFFICIAL_SENTENCE);
  });

  it("a team official feed counts", () => {
    const raw: RawEvent = {
      ...LAC_INSIDERS[0],
      id: "raw_official",
      source_id: "rss_chiefs_official",
      source_type: "rss",
      payload: {
        headline: "Chiefs place player on injured reserve",
        source_types: ["rss"],
        source_labels: ["Kansas City Chiefs Official"],
        sources: [{ id: "rss_chiefs_official", name: "Kansas City Chiefs Official", type: "rss" }],
      },
    };
    const input = confidenceInputFromRawEvent(raw, transactionSignal(raw));
    expect(input.official_confirmation).toBeGreaterThan(0);
    const factors = computeSituationConfidence(input).factors;
    expect(explainConfidenceFactors(factors, [], {
      officialSourceInEvidence: isOfficialSourceEntry(raw.source_id, "Kansas City Chiefs Official"),
    }).whyConfidenceIncreased).toContain(OFFICIAL_SENTENCE);
  });

  it("MLB StatsAPI counts", () => {
    const raw: RawEvent = {
      ...LAC_INSIDERS[0],
      source_id: "mlb_statsapi",
      league: "MLB",
      payload: { source_types: ["league_api", "transaction"], sources: [{ name: "MLB StatsAPI", type: "league_api" }] },
    };
    expect(eventHasOfficialSource(raw)).toBe(true);
    expect(isOfficialSourceEntry("mlb_statsapi", "MLB StatsAPI")).toBe(true);
  });

  it("ESPN does not count, whatever its feed type", () => {
    for (const type of ["league_api", "sports_api"]) {
      const raw: RawEvent = {
        ...LAC_INSIDERS[0],
        source_id: "espn_nfl",
        payload: { source_types: [type], source_labels: ["ESPN"], sources: [{ name: "ESPN", type }], confirmation: "Consensus" },
      };
      expect(confidenceInputFromRawEvent(raw, transactionSignal(raw, "Consensus")).official_confirmation).toBe(0);
    }
    expect(isOfficialSourceEntry("rss_espn_official", "ESPN Official")).toBe(false);
  });
});
