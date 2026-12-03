import { describe, expect, it } from "vitest";

import { designationSourceBacksVerified, isOfficialInjuryDesignationSource } from "@shared/injury-designation-source";
import { buildLeadCardSlots, officialSourceFlag, verifiedOfficialSourceFlag } from "@/lib/leadCardSlots";
import { adaptSignalToSituation } from "@/lib/intelligenceSituationsApi";
import type { LiveSignal } from "@/lib/signalsApi";
import { hasOfficialSourceEntry } from "@/lib/officialSource";
import { designationAttribution } from "@/lib/injuryDesignation";
import { toSituationStoryCardData } from "@/components/board/boardAdapters";
import { signalHasOfficialSource, signalReplayChain, signalTrustReasons, signalTimingAdvantage } from "@/lib/signalBoardUx";
import { evidenceVerificationLabel, verifiedWordIsBacked } from "@/lib/reportCount";

/**
 * DECIDED 2026-12-03: ESPN's structured injury designation does NOT count as an
 * official source for the word "Verified". A story backed only by it prints
 * "Reported". 2+ distinct sources, or a true team/league official source, still
 * can print "Verified".
 *
 * The ESPN rows below are shaped like prod's (2026-12-03 /api/v2/signals):
 * verdict "confirmed", source "ESPN NFL" / "sports_api", designation source
 * "api:espn:NFL:payload.designation".
 */

const NOW = Date.now();
const iso = (h: number) => new Date(NOW + h * 3_600_000).toISOString();

function liveSignal(over: Partial<LiveSignal> = {}): LiveSignal {
  return {
    id: "s1", league: "NFL", game_id: null, signal_type: "injury_update",
    headline: "T.J. Bass (Knee) — OUT", body: "", action_note: "", why_it_matters: "",
    team: "PHI", player: "T.J. Bass", matchup: null,
    sources: [{ name: "ESPN NFL", type: "sports_api" }], source_count: 1,
    verdict: "confirmed", confidence: 88, confirmation_strength: "Consensus", line_movement: null,
    injury_designation: "OUT", injury_designation_source: "api:espn:NFL:payload.designation",
    lineup_status: null, weather_note: null,
    betting_relevance: true, fantasy_relevance: true, score: 80, score_band: "Strong",
    urgency_label: "WATCH", urgency_reason: "", trust_label: "", score_explanation: "",
    breakdown: { confidenceScore: 88, sourceQualityScore: 0, marketImpactScore: 0, recencyBonus: 0, relevanceScore: 0, contextScore: 0 },
    raw_event_ids: [], signal_time: iso(-2), created_at: iso(-2), updated_at: iso(-2), outcome_id: null,
    ...over,
  } as LiveSignal;
}

/** The board's signal shape (signalsApi's adapted signal). */
function boardSignal(over: Record<string, unknown> = {}) {
  return {
    verdict: "confirmed", status_tag: "confirmed", confirmationStrength: "Consensus",
    sourceLabels: ["ESPN NFL"], sourceTypes: ["sports_api"], sourceCount: 1, source_count: 1,
    confidence: 88, type: "injury",
    ...over,
  } as never;
}

describe("the shared rule", () => {
  it("ESPN's designation is still structured (badge gate) but does not back Verified", () => {
    for (const league of ["NFL", "NBA"]) {
      const src = `api:espn:${league}:payload.designation`;
      expect(isOfficialInjuryDesignationSource(src)).toBe(true);
      expect(designationSourceBacksVerified(src)).toBe(false);
    }
    expect(designationSourceBacksVerified("api:mlb_statsapi:MLB:payload.designation")).toBe(true);
    // balldontlie was dropped from the set the same day: MLB StatsAPI only.
    expect(designationSourceBacksVerified("api:balldontlie:NBA:payload.status")).toBe(false);
    expect(isOfficialInjuryDesignationSource("api:balldontlie:NBA:payload.status")).toBe(true);
    expect(designationSourceBacksVerified(null)).toBe(false);
  });

  it("no ESPN label counts as an official source entry, however it is worded", () => {
    for (const name of ["ESPN NFL", "ESPN", "ESPN Injury Report", "espn official injury report"]) {
      expect(hasOfficialSourceEntry([name], ["sports_api"])).toBe(false);
      expect(hasOfficialSourceEntry([name], ["official"])).toBe(false);
    }
    // Our own polling feeds never count, by type.
    expect(hasOfficialSourceEntry(["Some Injury Report"], ["league_api"])).toBe(false);
  });

  it("a true team/league official source still counts", () => {
    expect(hasOfficialSourceEntry(["Philadelphia Eagles"], ["team_official"])).toBe(true);
    expect(hasOfficialSourceEntry(["NFL Official"], ["official"])).toBe(true);
    expect(hasOfficialSourceEntry(["ESPN NFL", "Eagles official injury report"], ["sports_api", "rss"])).toBe(true);
  });
});

describe("an ESPN-only injury never prints Verified", () => {
  it("homepage lead chip: Reported", () => {
    const s = liveSignal();
    const situation = adaptSignalToSituation(s);
    expect(officialSourceFlag(situation)).toBe(true); // badge/headline gate unchanged
    expect(verifiedOfficialSourceFlag(situation)).toBe(false);
    expect(buildLeadCardSlots(situation, s.headline, [], NOW).kicker.chip).toBe("Reported");
  });

  it("board, card, drawer, CFB tile: no official source, so not backed", () => {
    const sig = boardSignal();
    expect(signalHasOfficialSource(sig)).toBe(false);
    expect(verifiedWordIsBacked(1, signalHasOfficialSource(sig))).toBe(false);
    expect(evidenceVerificationLabel(1, signalHasOfficialSource(sig))).toBe("Reported");
    // Even when the feed is labelled as an injury report.
    expect(signalHasOfficialSource(boardSignal({ sourceLabels: ["ESPN Injury Report"] }))).toBe(false);
  });

  it("the row's replay chain drops the Verified step its stored verdict used to earn", () => {
    expect(signalReplayChain(boardSignal())).not.toContain("Verified");
    expect(signalTrustReasons(boardSignal()).join(" ")).not.toMatch(/confirmed status|consensus/i);
    expect(signalTimingAdvantage(boardSignal())).toBe("single report");
  });
});

describe("a story that earns it still prints Verified", () => {
  it("2+ distinct sources", () => {
    const s = liveSignal({ sources: [{ name: "ESPN NFL", type: "sports_api" }, { name: "Rotowire", type: "rss" }], source_count: 2 } as never);
    expect(buildLeadCardSlots(adaptSignalToSituation(s), s.headline, [], NOW).kicker.chip).toBe("Verified");
    const sig = boardSignal({ sourceLabels: ["ESPN NFL", "Rotowire"], sourceTypes: ["sports_api", "rss"], sourceCount: 2, source_count: 2 });
    expect(signalReplayChain(sig)).toContain("Verified");
  });

  it("a true official team source", () => {
    const sig = boardSignal({ sourceLabels: ["Philadelphia Eagles"], sourceTypes: ["team_official"] });
    expect(signalHasOfficialSource(sig)).toBe(true);
    expect(evidenceVerificationLabel(1, signalHasOfficialSource(sig))).toBe("Verified");
    expect(signalReplayChain(sig)).toContain("Verified");
  });
});

describe("the OUT badge and 'out' headline stay, attributed to the feed", () => {
  it("names ESPN for ESPN NFL/NBA, balldontlie for balldontlie, nobody for MLB StatsAPI or text", () => {
    expect(designationAttribution("api:espn:NFL:payload.designation")).toBe("ESPN");
    expect(designationAttribution("api:espn:NBA:payload.status")).toBe("ESPN");
    expect(designationAttribution("api:balldontlie:NBA:payload.status")).toBe("balldontlie");
    expect(designationAttribution("api:mlb_statsapi:MLB:payload.designation")).toBeNull();
    expect(designationAttribution("rss:rss_espn_nfl:NFL:payload.status")).toBeNull();
    expect(designationAttribution(null)).toBeNull();
  });

  it("homepage lead: the stored 'OUT' headline is kept and said as ESPN's; Status fact credits ESPN", () => {
    const s = liveSignal();
    const slots = buildLeadCardSlots(adaptSignalToSituation(s), s.headline, [], NOW);
    expect(slots.headline).toBe("ESPN: T.J. Bass (Knee) — OUT");
    expect(slots.facts.find((f) => f.label === "Status")).toEqual({ label: "Status", value: "OUT", sub: "ESPN" });
    expect(slots.kicker.chip).toBe("Reported");
  });

  it("homepage lead: a balldontlie OUT is Reported and credits balldontlie", () => {
    const s = liveSignal({ league: "NBA", team: "LAL", player: "LeBron James", headline: "LeBron James (ankle) — OUT", sources: [{ name: "BallDontLie", type: "league_api" }], injury_designation_source: "api:balldontlie:NBA:payload.status" } as never);
    const slots = buildLeadCardSlots(adaptSignalToSituation(s), s.headline, [], NOW);
    expect(slots.headline).toBe("balldontlie: LeBron James (ankle) — OUT");
    expect(slots.kicker.chip).toBe("Reported");
  });

  it("board story card: the badge stays and carries the attribution", () => {
    const story = toSituationStoryCardData({
      id: "r1", kind: "signal", league: "NFL", title: "T.J. Bass (Knee) — OUT", timestamp: iso(-2),
      injuryDesignation: "OUT", injuryDesignationSource: "api:espn:NFL:payload.designation",
    } as never);
    expect(story.injuryDesignation).toBe("OUT");
    expect(story.injuryDesignationAttribution).toBe("ESPN");
    const mlb = toSituationStoryCardData({
      id: "r2", kind: "signal", league: "MLB", title: "Aaron Judge — IL-60", timestamp: iso(-2),
      injuryDesignation: "IL-60", injuryDesignationSource: "api:mlb_statsapi:MLB:payload.designation",
    } as never);
    expect(mlb.injuryDesignationAttribution).toBeUndefined();
  });
});
