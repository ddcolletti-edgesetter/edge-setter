/**
 * Edge Setter — the team code the odds adapter stores for a team name.
 *
 * games.home_team / away_team / spread_team, games.id, raw_events.team and
 * every live_signals row built from them carry this code. Before this module
 * the adapter's shortCode() mapped 48 CFB schools by hand and cut every other
 * school's MASCOT word to three letters: "San Diego State Aztecs" -> AZT,
 * "Wake Forest Demon Deacons" -> DEA, "Miami Hurricanes" -> HUR, "Liberty
 * Flames" -> FLA, "Texas Tech Red Raiders" -> RAI, "UConn Huskies" -> HUS. The
 * board printed those ("AZT-BSU market move"), and 16 of the slices are shared
 * by two or more schools (HUS is UConn, NIU and Houston Christian; RAI is
 * Texas Tech and MTSU), so no reader could get the school back.
 *
 * The code is now, in order:
 *   1. the hand map, where it has the name (unchanged, so the 48 schools whose
 *      rows already settle keep their ids: Texas A&M stays TAMU);
 *   2. for CFB, ESPN's own abbreviation from the generated team data
 *      (SDSU, WAKE, MIA, LIB, TTU, HOU, CONN), letters and digits only
 *      ("M-OH" -> MOH);
 *   3. the legacy mascot slice, for a team ESPN's FBS data does not know
 *      (FCS opponents). That is the same token as before, not a new one.
 *
 * The code is part of games.id, so changing it would re-key a game already
 * stored under the old one: a second games row for the same fixture, its
 * opener re-recorded at the current price, and odds_snapshots / outcomes /
 * live_signals left on the old id. resolveGameTeamCodes therefore keeps a game
 * on its legacy codes when a games row already exists under the legacy id. No
 * stored row is rewritten; the bad codes age out with their games.
 */

import type { League } from "./types";
import { cfbTeamFor } from "./cfb-game-tokens";

/** The pre-fix fallback: the last word of the name, first three letters. */
export function legacyMascotSlice(name: string): string {
  return name.split(" ").pop()?.slice(0, 3).toUpperCase() ?? name.slice(0, 3).toUpperCase();
}

/**
 * The Odds API's spelling -> ESPN's displayName, for FBS schools the generated
 * key table cannot resolve. Each one was read off prod games.*_team_name
 * (2026-12-02); without it the school fell back to its mascot slice (MOU, BEA,
 * EAG, MIN, three of them shared with other schools).
 */
export const ODDS_API_CFB_NAME_ALIASES: Readonly<Record<string, string>> = {
  "Appalachian State Mountaineers": "App State Mountaineers",
  "Sam Houston State Bearkats": "Sam Houston Bearkats",
  "Southern Mississippi Golden Eagles": "Southern Miss Golden Eagles",
  "UMass Minutemen": "Massachusetts Minutemen",
};

/** ESPN's abbreviation for a CFB team name, letters and digits only, or null. */
export function cfbEspnCode(name: string): string | null {
  const team = cfbTeamFor(ODDS_API_CFB_NAME_ALIASES[name] ?? name);
  const code = team?.abbr?.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return code ? code : null;
}

/** The pre-fix code: what shortCode() stored before this module existed. */
export function legacyTeamCode(name: string, handMap: Readonly<Record<string, string>>): string {
  return handMap[name] ?? legacyMascotSlice(name);
}

/** The code for one team name. See the module comment for the order. */
export function teamCode(league: League | string, name: string, handMap: Readonly<Record<string, string>>): string {
  const mapped = handMap[name];
  if (mapped) return mapped;
  if (String(league).toUpperCase() === "CFB") {
    const espn = cfbEspnCode(name);
    if (espn) return espn;
  }
  return legacyMascotSlice(name);
}

export interface GameTeamCodes {
  away: string;
  home: string;
  /** True when the game kept its pre-fix codes because a row already exists under them. */
  legacy: boolean;
}

/**
 * Both codes for one fixture. `legacyGameExists(away, home)` answers whether a
 * games row is already stored under the pre-fix codes; when it is, and they
 * differ from the new ones, the fixture keeps them (see the module comment).
 */
export function resolveGameTeamCodes(
  league: League | string,
  awayName: string,
  homeName: string,
  handMap: Readonly<Record<string, string>>,
  legacyGameExists: (awayCode: string, homeCode: string) => boolean,
): GameTeamCodes {
  const away = teamCode(league, awayName, handMap);
  const home = teamCode(league, homeName, handMap);
  const legacyAway = legacyTeamCode(awayName, handMap);
  const legacyHome = legacyTeamCode(homeName, handMap);
  if ((away !== legacyAway || home !== legacyHome) && legacyGameExists(legacyAway, legacyHome)) {
    return { away: legacyAway, home: legacyHome, legacy: true };
  }
  return { away, home, legacy: false };
}
