/**
 * CFB team codes: ESPN's abbreviation, not a slice of the mascot.
 *
 * Prod (2026-12-02) printed "AZT-BSU market move" on the CFB lead. AZT is
 * "Aztecs" cut to three letters: shortCode() mapped 48 schools by hand and
 * sliced every other school's mascot. 16 of those slices name more than one
 * school (HUS: UConn, NIU, Houston Christian). The codes are stored, in
 * games.id / home_team / away_team / spread_team, raw_events.team and the
 * live_signals built from them, so the fix is at the writer.
 *
 * The test runs over every FBS team in the repo's ESPN data
 * (cfb-espn-teams.generated.ts, 136 teams).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { CFB_ESPN_TEAM_BY_ID } from "../cfb-espn-teams.generated";
import { cfbStoredTokenCandidates } from "../cfb-game-tokens";
import { canonicalGameId } from "../canonical-game-id";
import {
  ODDS_API_CFB_NAME_ALIASES,
  cfbEspnCode,
  legacyMascotSlice,
  legacyTeamCode,
  resolveGameTeamCodes,
  teamCode,
} from "../odds-team-codes";

/**
 * The adapter's hand map, read from its source the way
 * scripts/generate-cfb-logo-map.mjs reads it. Importing the adapter would
 * import store.ts, which opens the pipeline database.
 */
function handMap(): Record<string, string> {
  const src = readFileSync(resolve(__dirname, "../adapters/the-odds-api.ts"), "utf8");
  const start = src.indexOf("const NAME_TO_CODE");
  const block = src.slice(start, src.indexOf("};", start));
  return Object.fromEntries([...block.matchAll(/"([^"]+)":\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
}

const HAND = handMap();
const FBS = Object.values(CFB_ESPN_TEAM_BY_ID).filter((team) => team.fbs);

describe("the full FBS slate", () => {
  it("covers 136 teams and the 142-entry hand map (NFL + CFB)", () => {
    expect(FBS).toHaveLength(136);
    expect(Object.keys(HAND).length).toBe(142);
  });

  it("every team's code is its hand-mapped code or ESPN's abbreviation", () => {
    for (const team of FBS) {
      const code = teamCode("CFB", team.name, HAND);
      const espn = team.abbr.toUpperCase().replace(/[^A-Z0-9]/g, "");
      expect([HAND[team.name], espn], team.name).toContain(code);
      expect(code, team.name).toMatch(/^[A-Z0-9]{2,5}$/);
    }
  });

  it("no two FBS teams share a code (16 legacy tokens did)", () => {
    const seen = new Map<string, string>();
    for (const team of FBS) {
      const code = teamCode("CFB", team.name, HAND);
      expect(seen.get(code), `${code}: ${team.name} and ${seen.get(code)}`).toBeUndefined();
      seen.set(code, team.name);
    }
  });

  it("no team the hand map lacks is a mascot slice any more, unless ESPN's abbreviation is that slice", () => {
    for (const team of FBS) {
      if (HAND[team.name]) continue;
      const code = teamCode("CFB", team.name, HAND);
      if (code === legacyMascotSlice(team.name)) expect(cfbEspnCode(team.name), team.name).toBe(code);
    }
  });

  it("settlement can still find every new row: the code is one of the team's lookup tokens", () => {
    // findGameByTeams tries the caller's token, ESPN's abbreviation and the
    // legacy stored token. A code outside that set would never settle.
    for (const team of FBS) {
      const code = teamCode("CFB", team.name, HAND);
      expect(cfbStoredTokenCandidates(team.name), team.name).toContain(code);
      expect(cfbStoredTokenCandidates(team.abbr), team.name).toContain(code);
    }
  });

  it("87 of the 136 change code; the 48 hand-mapped CFB schools do not", () => {
    const changed = FBS.filter((team) => teamCode("CFB", team.name, HAND) !== legacyTeamCode(team.name, HAND));
    expect(changed).toHaveLength(87);
    for (const team of changed) expect(HAND[team.name], team.name).toBeUndefined();
  });
});

describe("the codes prod printed", () => {
  it.each([
    ["San Diego State Aztecs", "AZT", "SDSU"],
    ["Wake Forest Demon Deacons", "DEA", "WAKE"],
    ["Miami Hurricanes", "HUR", "MIA"],
    ["Liberty Flames", "FLA", "LIB"],
    ["Texas Tech Red Raiders", "RAI", "TTU"],
    ["UConn Huskies", "HUS", "CONN"],
    ["Houston Cougars", "COU", "HOU"],
    ["San José State Spartans", "SPA", "SJSU"],
    ["Miami (OH) RedHawks", "RED", "MOH"],
  ])("%s: %s -> %s", (name, legacy, expected) => {
    expect(legacyTeamCode(name, HAND)).toBe(legacy);
    expect(teamCode("CFB", name, HAND)).toBe(expected);
  });

  it.each([
    ["Appalachian State Mountaineers", "MOU", "APP"],
    ["Sam Houston State Bearkats", "BEA", "SHSU"],
    ["Southern Mississippi Golden Eagles", "EAG", "USM"],
    ["UMass Minutemen", "MIN", "MASS"],
  ])("The Odds API's own spelling, seen on prod: %s: %s -> %s", (name, legacy, expected) => {
    expect(legacyTeamCode(name, HAND)).toBe(legacy);
    expect(teamCode("CFB", name, HAND)).toBe(expected);
    // and settlement finds it from ESPN's side
    expect(cfbStoredTokenCandidates(expected)).toContain(expected);
  });

  it("hand-mapped schools keep their codes (Texas A&M stays TAMU, not ESPN's TA&M)", () => {
    expect(teamCode("CFB", "Texas A&M Aggies", HAND)).toBe("TAMU");
    expect(teamCode("CFB", "Boise State Broncos", HAND)).toBe("BSU");
    expect(teamCode("CFB", "Georgia Bulldogs", HAND)).toBe("UGA");
  });

  it("Florida takes ESPN's FLA, the legacy token of Liberty and Kent State", () => {
    // Safe for settlement: ESPN sends Florida as FLA, a direct match, and the
    // legacy Liberty/Kent rows are reached through LIB/KENT -> FLA aliases,
    // which findGameByTeams refuses only when two games on one date share both
    // tokens. The client prints the stored *_team_name before any token.
    expect(teamCode("CFB", "Florida Gators", HAND)).toBe("FLA");
    expect(teamCode("CFB", "Kent State Golden Flashes", HAND)).toBe("KENT");
  });
});

describe("every alias names an FBS team in the repo's ESPN data", () => {
  it.each(Object.entries(ODDS_API_CFB_NAME_ALIASES))("%s -> %s", (_odds, espn) => {
    expect(FBS.map((team) => team.name)).toContain(espn);
  });
});

describe("other leagues and unknown teams", () => {
  it("NFL, NBA and MLB codes are unchanged", () => {
    for (const [league, name] of [["NFL", "Arizona Cardinals"], ["NFL", "Washington Commanders"], ["NBA", "Denver Nuggets"], ["MLB", "New York Yankees"]] as const) {
      expect(teamCode(league, name, HAND)).toBe(legacyTeamCode(name, HAND));
    }
    // A CFB name under another league is not looked up in the CFB data.
    expect(teamCode("NFL", "San Diego State Aztecs", HAND)).toBe("AZT");
  });

  it("a team ESPN's FBS data does not know keeps the legacy slice (FCS opponents)", () => {
    expect(teamCode("CFB", "Imaginary Tech Wombats", HAND)).toBe("WOM");
  });
});

describe("a fixture already stored under its legacy codes is not re-keyed", () => {
  const date = "2026-12-05T20:00:00Z";
  const ids = (codes: { away: string; home: string }) => canonicalGameId("CFB", date, codes.away, codes.home);

  it("keeps the legacy id when a row exists under it", () => {
    const exists = vi.fn((away: string, home: string) => ids({ away, home }) === "CFB_2026_12_05_AZT_BSU");
    const codes = resolveGameTeamCodes("CFB", "San Diego State Aztecs", "Boise State Broncos", HAND, exists);
    expect(codes).toEqual({ away: "AZT", home: "BSU", legacy: true });
    expect(exists).toHaveBeenCalledWith("AZT", "BSU");
  });

  it("mints the new id for a fixture not stored yet", () => {
    const codes = resolveGameTeamCodes("CFB", "San Diego State Aztecs", "Boise State Broncos", HAND, () => false);
    expect(codes).toEqual({ away: "SDSU", home: "BSU", legacy: false });
    expect(ids(codes)).toBe("CFB_2026_12_05_SDSU_BSU");
  });

  it("does not look anything up when neither code changed", () => {
    const exists = vi.fn(() => true);
    expect(resolveGameTeamCodes("CFB", "Boise State Broncos", "Utah Utes", HAND, exists)).toEqual({ away: "BSU", home: "UTAH", legacy: false });
    expect(resolveGameTeamCodes("NFL", "Arizona Cardinals", "Washington Commanders", HAND, exists).legacy).toBe(false);
    expect(exists).not.toHaveBeenCalled();
  });
});
