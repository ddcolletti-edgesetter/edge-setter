import { describe, expect, it } from "vitest";
import { buildTickerItems } from "@/pages/LiveIntelligenceHome";
import { adaptSignalToSituation } from "@/lib/intelligenceSituationsApi";
import type { LiveSignal } from "@/lib/signalsApi";

/**
 * Homepage ticker line moves: "CFB: ROC @ BUL 4.5 → 7.5" named neither the
 * market nor how many reports stood behind it. They now carry spread/total
 * (decided the boards' way) and the boards' " · Single report" suffix.
 */
const NOW = Date.now();
const iso = (h: number) => new Date(NOW + h * 3_600_000).toISOString();

function lineMove(over: Partial<LiveSignal> = {}): LiveSignal {
  return {
    id: "lm1", league: "CFB", game_id: "CFB_ROC_BUL", signal_type: "line_move",
    headline: "ROC: +4.5 → +7.5", body: "", action_note: "", why_it_matters: "",
    team: "ROC", player: null, matchup: "ROC @ BUL",
    sources: [{ name: "DraftKings", type: "sportsbook", key: "the_odds_api" }, { name: "FanDuel", type: "sportsbook", key: "the_odds_api" }], source_count: 2,
    verdict: "likely", confidence: 60, confirmation_strength: "Developing",
    line_movement: { open: 4.5, current: 7.5, delta: 3, direction: "up" },
    injury_designation: null, lineup_status: null, weather_note: null,
    betting_relevance: true, fantasy_relevance: false, score: 60, score_band: "Watch",
    urgency_label: "WATCH", urgency_reason: "", trust_label: "", score_explanation: "",
    breakdown: { confidenceScore: 60, sourceQualityScore: 0, marketImpactScore: 0, recencyBonus: 0, relevanceScore: 0, contextScore: 0 },
    raw_event_ids: [], signal_time: iso(-1), created_at: iso(-1), updated_at: iso(-1), outcome_id: null,
    ...over,
  } as LiveSignal;
}

const game = { id: "CFB_ROC_BUL", league: "CFB", away_team: "ROC", home_team: "BUL", open_spread: 4.5, open_total: 44.5 } as never;

describe("homepage ticker market lines", () => {
  it("spread: market type, both numbers, and the distinct report count (odds feed = one source)", () => {
    const items = buildTickerItems({ situations: [adaptSignalToSituation(lineMove())], games: [], gamesTable: [game] });
    expect(items).toEqual(["CFB: ROC @ BUL spread ROC +4.5 → +7.5 · Single report"]);
  });

  it("total", () => {
    const s = lineMove({ line_movement: { open: 44.5, current: 48, delta: 3.5, direction: "up" } } as never);
    const items = buildTickerItems({ situations: [adaptSignalToSituation(s)], games: [], gamesTable: [game] });
    expect(items).toEqual(["CFB: ROC @ BUL total 44.5 → 48 · Single report"]);
  });

  it("a move it cannot place in spread or total is left out, not printed bare", () => {
    // NBA, between the magnitude bands (spread <= 40, total >= 60), no opener.
    const s = lineMove({ league: "NBA", game_id: null, line_movement: { open: 45, current: 50, delta: 5, direction: "up" } } as never);
    const items = buildTickerItems({ situations: [adaptSignalToSituation(s)], games: [], gamesTable: [] });
    for (const item of items) expect(item).not.toMatch(/→/);
  });

  it("no ticker line prints a move without its market word", () => {
    const items = buildTickerItems({ situations: [adaptSignalToSituation(lineMove())], games: [], gamesTable: [game] });
    for (const item of items.filter((i) => i.includes("→"))) expect(item).toMatch(/ (spread|total) /);
  });
});
