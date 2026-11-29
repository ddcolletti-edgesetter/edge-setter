import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { classifyTeamStoryTrigger, explainTeamStoryTrigger, type TeamStoryTriggerInput } from "../team-story-trigger";

/**
 * classifyTeamStoryTrigger: NFL only, measurement only. Word-bounded patterns,
 * with the known false positives pinned as negatives, and a check that nothing
 * in the live path imports the module.
 */

function rss(headline: string, extra: Partial<TeamStoryTriggerInput> = {}): TeamStoryTriggerInput {
  return { league: "NFL", source_id: "rss_nfl_official_news", source_type: "rss", event_type: "transaction", payload: { headline }, ...extra };
}
const triggersOf = (input: TeamStoryTriggerInput) => classifyTeamStoryTrigger(input).map(m => m.trigger);

describe("positive cases, one per trigger", () => {
  const cases: Array<[string, string]> = [
    ["coach_fire", "Jets fire head coach Robert Saleh after 2-3 start"],
    ["coach_fire", "Saints head coach Dennis Allen fired after seventh straight loss"],
    ["coach_fire", "Raiders part ways with offensive coordinator Luke Getsy"],
    ["coach_hire", "Bears hire Ben Johnson as head coach"],
    ["coach_hire", "Kellen Moore named Saints head coach"],
    ["front_office", "Falcons fire general manager Terry Fontenot"],
    ["front_office", "Titans GM Ran Carthon fired after two seasons"],
    ["trade", "Browns traded Amari Cooper to the Bills"],
    ["trade", "Steelers acquire DK Metcalf in a trade with Seattle"],
    ["trade", "Cowboys trade for George Pickens"],
    ["season_ending_injury", "Aidan Hutchinson out for the season with a broken leg"],
    ["season_ending_injury", "Nick Bosa suffers season-ending knee injury"],
    ["season_ending_injury", "Report: Ravens LB has torn ACL"],
    ["suspension", "Rashee Rice suspended six games by the NFL"],
    ["suspension", "NFL hands Jalen Carter a one-game suspension"],
    ["retirement", "Jason Kelce announces retirement after 13 seasons"],
    ["retirement", "Matt Ryan retires as a Falcon"],
  ];
  it.each(cases)("%s: %s", (trigger, headline) => {
    const matches = classifyTeamStoryTrigger(rss(headline));
    const m = matches.find(x => x.trigger === trigger);
    expect(m, JSON.stringify(matches)).toBeDefined();
    expect(m!.evidence).toBe("text_pattern");
    expect(m!.field).toBe("payload.headline");
    expect(m!.pattern).toMatch(/^[a-z_]+$/);
  });

  it("never reads RSS/X notes: a trigger only in the body is no match", () => {
    expect(classifyTeamStoryTrigger(rss("Roster update", { payload: { headline: "Roster update", notes: "The team has suspended CB John Doe indefinitely." } }))).toEqual([]);
    expect(classifyTeamStoryTrigger(rss("x", { payload: { notes: "Jets fire head coach Robert Saleh" } }))).toEqual([]);
  });

  describe("ESPN api notes (transaction description, no headline)", () => {
    const EVERO = "Fired defensive coordinator Ejiro Evero after Week 12.";
    const espnTx = (notes: string): TeamStoryTriggerInput =>
      ({ league: "NFL", source_id: "espn", source_type: "api", event_type: "transaction", payload: { notes, transaction_type: "Fired" } });

    it("an ESPN api row whose notes read 'Fired defensive coordinator …' is coach_fire from payload.notes", () => {
      expect(classifyTeamStoryTrigger(espnTx(EVERO))).toEqual([
        { trigger: "coach_fire", evidence: "text_pattern", field: "payload.notes", pattern: "fire_coach", matched: "Fired defensive coordinator" },
      ]);
    });

    it("the same text only in an RSS row's notes is not detected", () => {
      expect(classifyTeamStoryTrigger(rss("Roster moves", { payload: { headline: "Roster moves", notes: EVERO } }))).toEqual([]);
      expect(classifyTeamStoryTrigger(rss("x", { payload: { notes: EVERO } }))).toEqual([]);
    });

    it("the same text from espn but not the api feed is not detected", () => {
      expect(classifyTeamStoryTrigger({ ...espnTx(EVERO), source_type: "rss" })).toEqual([]);
    });

    it("reserve/suspended and reserve/retired list exclusions still apply to ESPN notes", () => {
      expect(explainTeamStoryTrigger(espnTx("Placed WR Rashee Rice on the reserve/suspended list."))).toEqual({
        matches: [], headline_exclusion: null, rejected: ["suspension"],
      });
      expect(explainTeamStoryTrigger(espnTx("Placed LB Jordan Hicks on the reserve/retired list."))).toEqual({
        matches: [], headline_exclusion: null, rejected: ["retirement"],
      });
    });

    it("non-vacuity: the suspension and retirement patterns do fire on ESPN notes without the list wording", () => {
      expect(triggersOf(espnTx("Rashee Rice suspended six games."))).toEqual(["suspension"]);
      expect(triggersOf(espnTx("LB Jordan Hicks announced his retirement."))).toEqual(["retirement"]);
    });
  });

  it("one event can carry several triggers", () => {
    expect(triggersOf(rss("Panthers fire head coach Frank Reich and general manager Scott Fitterer dismissed"))).toEqual(["coach_fire", "front_office"]);
  });
});

describe("structured evidence (ESPN NFL api only)", () => {
  const espn = (event_type: string, payload: Record<string, unknown>): TeamStoryTriggerInput =>
    ({ league: "NFL", source_id: "espn", source_type: "api", event_type, payload });

  it("ESPN IR designation is season_ending_injury from payload.designation", () => {
    expect(classifyTeamStoryTrigger(espn("injury_update", { designation: "IR", notes: "Placed on injured reserve." }))).toEqual([
      { trigger: "season_ending_injury", evidence: "structured_field", field: "payload.designation", pattern: "espn_nfl_ir", matched: "IR" },
    ]);
  });

  it("ESPN transaction_type Trade is trade from payload.transaction_type", () => {
    expect(classifyTeamStoryTrigger(espn("transaction", { transaction_type: "Trade", notes: "Acquired WR X." }))).toEqual([
      { trigger: "trade", evidence: "structured_field", field: "payload.transaction_type", pattern: "espn_nfl_trade", matched: "Trade" },
    ]);
  });

  it("structured wins over text for the same trigger", () => {
    const m = classifyTeamStoryTrigger(espn("transaction", { transaction_type: "Trade", notes: "Traded to the Bills." }));
    expect(m).toHaveLength(1);
    expect(m[0].evidence).toBe("structured_field");
  });

  it("the same fields from a text source are not structured evidence", () => {
    expect(classifyTeamStoryTrigger(rss("Depth chart notes", { payload: { headline: "Depth chart notes", designation: "IR", transaction_type: "Trade" } }))).toEqual([]);
    expect(classifyTeamStoryTrigger({ ...espn("injury_update", { designation: "OUT" }) })).toEqual([]);
  });
});

describe("known false positives", () => {
  const negatives: Array<[string, string]> = [
    ["fired up", "Jets fired up for head coach's debut at MetLife"],
    ["fired up (no coach)", "Mahomes fired up after comeback win"],
    ["fires back", "Head coach fires back at critics"],
    ["retires the side", "Skubal retires the side in order in the first"],
    ["retires N straight", "Cole retires 10 straight batters"],
    ["retires a number", "Patriots to retire Tom Brady's No. 12"],
    ["retired jersey", "Bears unveil retired jersey ceremony plans"],
    ["sits out", "Saquon Barkley sits out practice with ankle soreness"],
    ["sits out (holdout)", "CeeDee Lamb sits out opener amid contract dispute"],
    ["season opener", "Bijan Robinson ruled out for the season opener"],
    ["trade deadline", "Trade deadline: five Bears who could be moved"],
    ["trade rumors", "Trade rumors swirl around Brandon Aiyuk"],
    ["game suspended", "Game suspended due to lightning in Miami"],
    ["coach of the week", "Ravens' Harbaugh named AFC Coach of the Week"],
    ["plain injury", "Jalen Hurts questionable with knee injury"],
  ];
  it.each(negatives)("%s: %s", (_label, headline) => {
    expect(classifyTeamStoryTrigger(rss(headline))).toEqual([]);
  });

  // Word boundaries: each of these contains a trigger word as a substring.
  const substrings: Array<[string, string]> = [
    ["misfired", "Head coach says the offense misfired all game"],
    ["retirees", "Team honors retirees at halftime"],
    ["suspenders", "Kelce in suspenders on the sideline"],
    ["GMT", "Names announced at 8pm GMT"],
  ];
  it.each(substrings)("word boundary — %s: %s", (_label, headline) => {
    expect(classifyTeamStoryTrigger(rss(headline))).toEqual([]);
  });

  it("the rejections are load-bearing: each negative above has a pattern that would otherwise fire", () => {
    // Without the "fired up" rejection, fire_coach would read "fired up for head coach".
    expect(/\bfire[sd]?\s+(?:\w+\s+){0,3}?head\s+coach\b/i.test("Jets fired up for head coach's debut")).toBe(true);
    expect(/\bretire[sd]?\b/i.test("Skubal retires the side in order")).toBe(true);
    expect(/\bsuspend(?:ed|s)?\b/i.test("Game suspended due to lightning")).toBe(true);
    expect(/\btrade\b/i.test("Trade deadline: five Bears")).toBe(true);
  });
});

describe("census exclusions (second census, 2026-11-28)", () => {
  const negatives: Array<[string, string]> = [
    ["reserve/retired list", "Packers place LB on reserve/retired list"],
    ["reserve / retired list", "Chiefs move OT to Reserve / Retired list"],
    ["reserve/suspended list", "Browns place DE on reserve/suspended list"],
    ["question headline", "Does the Eagles' tush push ever work?"],
    ["question in quotes", "Is it time to bench him for his suspension?\""],
    ["Late for Work", "Late for Work: Ravens LB done for the season, reports say"],
    ["mailbag", "Mailbag: Will the Jets fire head coach after the bye"],
    ["newsletter", "Morning newsletter: Bills traded for a WR"],
    ["ACL intact", "MRI shows Hurts' ACL intact, no season-ending injury"],
    ["ACL in tact", "Report: ACL in tact for Bijan, torn ACL fears eased"],
    ["intact ACL", "Relief in Detroit: intact ACL for Hutchinson, not an ACL tear"],
  ];
  it.each(negatives)("%s: %s", (_label, headline) => {
    expect(classifyTeamStoryTrigger(rss(headline))).toEqual([]);
  });

  it("explain says which exclusion or rejection removed a headline", () => {
    expect(explainTeamStoryTrigger(rss("Late for Work: Ravens LB done for the season"))).toEqual({
      matches: [], headline_exclusion: "newsletter_mailbag", rejected: ["season_ending_injury"],
    });
    expect(explainTeamStoryTrigger(rss("Packers place LB on reserve/retired list"))).toEqual({
      matches: [], headline_exclusion: null, rejected: ["retirement"],
    });
    expect(explainTeamStoryTrigger(rss("Plain practice report"))).toEqual({ matches: [], headline_exclusion: null, rejected: [] });
  });

  it("a headline exclusion does not block structured evidence", () => {
    expect(triggersOf({ league: "NFL", source_id: "espn", source_type: "api", event_type: "injury_update", payload: { designation: "IR", headline: "Does IR ever work?" } })).toEqual(["season_ending_injury"]);
  });

  it("the new rejections are load-bearing", () => {
    expect(triggersOf(rss("Jason Kelce retired after 13 seasons"))).toEqual(["retirement"]);
    expect(triggersOf(rss("NFL suspends Browns DE two games"))).toEqual(["suspension"]);
    expect(triggersOf(rss("Ravens LB has torn ACL"))).toEqual(["season_ending_injury"]);
    expect(triggersOf(rss("Ravens LB out for the season? Not quite"))).toEqual(["season_ending_injury"]);
  });
});

describe("scope", () => {
  it("NBA, MLB and CFB return nothing, even for an obvious trigger", () => {
    for (const league of ["NBA", "MLB", "CFB"]) {
      expect(classifyTeamStoryTrigger(rss("Jets fire head coach Robert Saleh", { league }))).toEqual([]);
      expect(classifyTeamStoryTrigger({ league, source_id: "espn", source_type: "api", event_type: "injury_update", payload: { designation: "IR" } })).toEqual([]);
    }
  });

  it("missing or non-object payload is no match, not a throw", () => {
    expect(classifyTeamStoryTrigger(rss("x", { payload: null }))).toEqual([]);
    expect(classifyTeamStoryTrigger(rss("x", { payload: "Jets fire head coach" }))).toEqual([]);
  });
});

describe("nothing in the live path calls it", () => {
  const ROOT = path.resolve(__dirname, "../../..");
  const SELF = path.join(ROOT, "server/pipeline/team-story-trigger.ts");
  const CENSUS = path.join(ROOT, "server/scripts/team-story-trigger-census.ts");

  function walk(dir: string, out: string[] = []): string[] {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "__tests__" || e.name.startsWith(".")) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out);
      else if (/\.(ts|tsx|js|mjs|cjs)$/.test(e.name) && !/\.test\.(ts|tsx)$/.test(e.name)) out.push(p);
    }
    return out;
  }

  it("only the census script imports team-story-trigger", () => {
    const files = ["server", "client/src", "shared"].flatMap(d => walk(path.join(ROOT, d)));
    expect(files.length).toBeGreaterThan(100); // the scan really covered the tree
    const importers = files
      .filter(f => f !== SELF)
      .filter(f => /team-story-trigger(?!-census)/.test(fs.readFileSync(f, "utf8")))
      .map(f => path.relative(ROOT, f).replace(/\\/g, "/"));
    expect(importers).toEqual(["server/scripts/team-story-trigger-census.ts"]);
    expect(fs.readFileSync(CENSUS, "utf8")).toContain('from "../pipeline/team-story-trigger"');
  });
});
