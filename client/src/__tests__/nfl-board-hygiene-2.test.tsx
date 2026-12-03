/**
 * NFL board hygiene, second pass. Pinned with the prod cards that prompted each
 * rule (edgesetter.net/nfl, captured 2026-12-01):
 *
 *   1. "CAR @ TB 38 back injury puts CAR availability in focus": the games row
 *      NFL_2026_12_01_CAR_TB (final, CAR 38-20) carrying SirVocea Dennis's
 *      pre-kickoff OUT. Game rows were exempt from the final-game filter, and
 *      the headline parser read "CAR @ TB 38" out of "CAR @ TB 38-20" as a
 *      player name.
 *   2. The same card printed "VERIFIED" (progress stage) and "ES Agents
 *      verified" (Timing pill) off four one-wire signals summed.
 *   3. Decks that are a bare designation: "out" (James Neal III, Anthony Lucas,
 *      Jarrian Jones).
 *   4. In-game recaps of a final game printed as the deck (Cody Simon, Walker
 *      Little).
 *   5. "strong pattern match" in the evidence chain on 1-report cards.
 */
import { describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { buildBoardSituations, type BoardGameInput, type BoardSituation } from "@/lib/boardSituations";
import { dropStoriesNoLongerLive, withdrawFinishedInGameDesignations } from "@/lib/boardStoryGame";
import { toSituationRowData, toSituationStoryCardData } from "@/components/board/boardAdapters";
import { SituationStoryCard } from "@/components/board/SituationStoryCard";
import { publicTimingLabel } from "@/lib/storyLanguage";

const NOW = Date.parse("2026-12-01T09:00:00Z");
const iso = (s: string) => new Date(s).toISOString();

/** The prod games row, verbatim apart from the fields the board does not read. */
const CAR_TB = {
  id: "NFL_2026_12_01_CAR_TB",
  league: "NFL",
  home_team: "TB",
  away_team: "CAR",
  game_time: "2026-12-01T01:15:00Z",
  status: "final",
  home_score: 20,
  away_score: 38,
  home_team_name: "Tampa Bay Buccaneers",
  away_team_name: "Carolina Panthers",
} as BoardGameInput;

/** The prod signal the game row carried (d48134e9), as the NFL adapter hands it over. */
function dennis(overrides: Record<string, unknown> = {}) {
  return {
    id: "d48134e9",
    type: "injury",
    team: "TB",
    player: "SirVocea Dennis",
    headline: "SirVocea Dennis (Back) — OUT",
    detail: "inactive",
    verdict: "confirmed",
    confidence: 84,
    source_count: 1,
    injuryDesignation: "OUT",
    injuryDesignationSource: "api:espn:NFL:payload.designation",
    timestamp: "9h ago",
    isoTimestamp: iso("2026-12-01T00:08:30Z"),
    ...overrides,
  };
}

const teammates = [1, 2, 3].map((n) => dennis({ id: `tb-${n}`, player: `Player ${n}`, headline: `Player ${n} (Knee) — OUT` }));

function board(games: BoardGameInput[], signals: object[]) {
  return buildBoardSituations({ league: "NFL", games, signals: signals as never[], allGames: games });
}

const storyOf = (situation: BoardSituation) => toSituationStoryCardData(toSituationRowData(situation), []);

const cardText = (situation: BoardSituation) => {
  const { container } = render(<SituationStoryCard story={storyOf(situation)} />);
  const text = container.textContent ?? "";
  cleanup();
  return text;
};

/* ── 1. final game row ───────────────────────────────────────────────────── */

describe("1. a game row stops carrying a story once its game is final", () => {
  it("drops the prod CAR @ TB row, and the Dennis signal row with it", () => {
    const all = board([CAR_TB], [dennis(), ...teammates]);
    const gameRow = all.find((s) => s.kind === "game")!;
    expect(gameRow.id).toBe("game-NFL_2026_12_01_CAR_TB");
    expect(gameRow.relatedSignalIds.length).toBe(4);
    const live = dropStoriesNoLongerLive(all, [CAR_TB], { kickoffTrusted: true, now: NOW });
    expect(live.map((s) => s.id)).toEqual([]);
  });

  it("keeps a final game row that carries no story — it is the score", () => {
    const all = board([CAR_TB], []);
    const live = dropStoriesNoLongerLive(all, [CAR_TB], { kickoffTrusted: true, now: NOW });
    expect(live.map((s) => s.id)).toEqual(["game-NFL_2026_12_01_CAR_TB"]);
  });

  it("keeps a game row with a story while the game is live or scheduled", () => {
    for (const status of ["in_progress", "scheduled"]) {
      const g = { ...CAR_TB, status, game_time: "2026-12-01T10:00:00Z" } as BoardGameInput;
      const live = dropStoriesNoLongerLive(board([g], [dennis({ isoTimestamp: iso("2026-12-01T08:00:00Z") })]), [g], { kickoffTrusted: true, now: NOW });
      expect(live.some((s) => s.kind === "game")).toBe(true);
    }
  });
});

describe("1. no score number in a headline", () => {
  it("does not read 'CAR @ TB 38' out of the title as a player", () => {
    const gameRow = board([CAR_TB], [dennis(), ...teammates]).find((s) => s.kind === "game")!;
    expect(gameRow.title).toBe("CAR @ TB 38-20");
    const story = storyOf(gameRow);
    expect(story.headline).not.toMatch(/\d/);
    expect(story.headline).not.toMatch(/CAR @ TB 38|in focus/);
  });

  it("strips the score from a live game row's headline", () => {
    const g = { ...CAR_TB, status: "in_progress", home_score: 7, away_score: 14 } as BoardGameInput;
    const story = storyOf(board([g], []).find((s) => s.kind === "game")!);
    expect(story.headline).not.toMatch(/\d/);
    expect(story.headline).toMatch(/Carolina Panthers @ Tampa Bay Buccaneers|CAR @ TB/);
  });

  it("still names the player on an ordinary injury signal", () => {
    const row = board([], [dennis({ team: "TB" })]).find((s) => s.kind === "signal")!;
    expect(storyOf(row).headline).toBe("SirVocea Dennis back injury puts TB availability in focus");
  });

  it("leaves a market move's numbers alone", () => {
    const row = board([], [{
      id: "lm-1", type: "line_move", team: "CAR", opponent: "TB", matchup: "CAR @ TB",
      headline: "CAR @ TB total moves 41.5 → 43.5", detail: "Total 41.5 → 43.5",
      lineMovement: { open: 41.5, current: 43.5, market: "total" }, source_count: 1, confidence: 70,
      isoTimestamp: iso("2026-11-30T20:00:00Z"),
    }]).find((s) => s.kind === "signal")!;
    const headline = storyOf(row).headline;
    if (/\d/.test(headline)) expect(headline).toMatch(/41\.5|43\.5/);
  });
});

/* ── 2. verification wording ─────────────────────────────────────────────── */

describe("2. no 'Verified' / 'ES Agents verified' on the card", () => {
  it("prints no verification on the prod CAR @ TB row", () => {
    const gameRow = board([CAR_TB], [dennis(), ...teammates]).find((s) => s.kind === "game")!;
    const story = storyOf(gameRow);
    // Four rows, each one report with no source names: one source as far as
    // anyone can tell, not four (see distinctSignalSources). Item 4
    // (2026-12-03): the timing stage is an age or absent (a game row has no
    // last-changed time), never an evidence stage like "single report".
    expect(story.row.timingStageLabel ?? "").not.toMatch(/report|verified/i);
    expect(story.timing ?? "").not.toMatch(/verified/i);
    const text = cardText(gameRow);
    expect(text).not.toMatch(/verified/i);
    expect(text).not.toContain("4 reports");
  });

  it("prints no verification on two reports with no independence flag", () => {
    const two = board([], [dennis({ source_count: 2 })]).find((s) => s.kind === "signal")!;
    const story = storyOf(two);
    // Item 4: an age ("Updated 2d ago") or nothing, not "2 Reports".
    for (const value of [story.row.timingStageLabel, story.timing]) {
      if (value !== undefined) expect(value).toMatch(/^Updated /);
    }
    expect(JSON.stringify(story)).not.toMatch(/ES Agents verified/);
    expect(cardText(two)).not.toMatch(/verified/i);
  });

  it("no longer passes the phrase through publicTimingLabel", () => {
    expect(publicTimingLabel("ES Agents verified")).not.toMatch(/verified/i);
  });
});

/* ── 3. bare designation deck ────────────────────────────────────────────── */

describe("3. a bare designation is not a deck", () => {
  for (const note of ["out", "inactive", "Out.", "questionable"]) {
    it(`omits the deck "${note}"`, () => {
      const row = board([], [dennis({ detail: note, team: "LAR", player: "James Neal III", headline: "James Neal III (Ankle) — OUT" })])
        .find((s) => s.kind === "signal")!;
      const story = storyOf(row);
      expect(story.dek).toBeUndefined();
      expect(story.whatHappened ?? "").not.toMatch(/^\s*(out|inactive|questionable)\.?\s*$/i);
    });
  }

  it("keeps a specific deck", () => {
    const row = board([], [dennis({ detail: "Dennis was ruled out Friday with a back injury." })]).find((s) => s.kind === "signal")!;
    const story = storyOf(row);
    // Printed once: as the deck, or as What happened when the deck is deduped against it.
    expect(story.dek ?? story.whatHappened).toBe("Dennis was ruled out Friday with a back injury.");
  });
});

/* ── 4. recap of a final game ────────────────────────────────────────────── */

const SIMON =
  "Simon exited the second quarter of Sunday's contest after sustaining a shoulder injury. The linebacker will not return for the second half of Sunday's game, leaving another linebacker to fulfill his special teams obligations.";

describe("4. an in-game recap of a final game is not the deck", () => {
  const simon = () => board([], [dennis({
    id: "sig-simon", team: "ARI", player: "Cody Simon", headline: "Cody Simon (Shoulder) — OUT", detail: SIMON,
    // Prod's template sentence; without one the recap also fills "Why it matters".
    why_it_matters: "Cody Simon is a confirmed scratch — direct market impact expected.",
    verdict: "likely",
    isoTimestamp: iso("2026-11-30T23:00:00Z"),
  })]).find((s) => s.kind === "signal")!;
  const wshAri = (status: string) => ({
    id: "WSH@ARI", league: "NFL", away_team: "WSH", home_team: "ARI", status, game_time: "2026-11-29T21:00:00Z",
  }) as BoardGameInput;

  it("omits the recap once that game is final", () => {
    const [after] = withdrawFinishedInGameDesignations([simon()], [wshAri("final")]);
    expect(after.recapOfFinishedGame).toBe(true);
    const story = storyOf(after);
    expect(story.dek).toBeUndefined();
    expect(cardText(after)).not.toContain("Simon exited");
  });

  it("keeps it while that game is unfinished, and when no game is known", () => {
    const [during] = withdrawFinishedInGameDesignations([simon()], [wshAri("in_progress")]);
    expect(storyOf(during).dek).toContain("Simon exited the second quarter");
    expect(storyOf(simon()).dek).toContain("Simon exited the second quarter");
  });
});

/* ── 5. fallbackConfidenceStage ──────────────────────────────────────────── */

describe("5. 'strong support' needs more than one report (never 'pattern match')", () => {
  const confidenceStep = (s: BoardSituation) =>
    toSituationRowData(s).evidenceChain?.find((step) => step.label === "Confidence")?.value;

  it("says 'forming' on a 1-report row at confidence 84", () => {
    const row = board([], [dennis()]).find((s) => s.kind === "signal")!;
    expect(row.sourceCount).toBe(1);
    expect(toSituationRowData(row).confidenceMovementLabel).toBe("forming");
    expect(confidenceStep(row)).toBe("forming");
  });

  it("says 'strong support' at two reports", () => {
    const row = board([], [dennis({ source_count: 2 })]).find((s) => s.kind === "signal")!;
    expect(toSituationRowData(row).confidenceMovementLabel).toBe("strong support");
  });
});
