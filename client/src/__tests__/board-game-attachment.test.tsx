/**
 * Wrong-game attachment and inflated source counts on game cards.
 *
 * Before this, every surface that hung signals on a game card matched on team
 * tokens alone and never read the signal's game_id. On prod (2026-12-02):
 * - a PHI @ ATL line move sat on the ATL @ NYK card, which read "10 sources"
 *   with two line moves from a different game in it;
 * - the homepage put a Mavericks injury ("Marcus Sasser") on the SAS @ MIL
 *   game window, because its matcher found "sas" inside "Sasser";
 * - a game row's source count was a SUM of its signals' counts, so five
 *   one-source rows from one feed read "5 sources" and filled the bar.
 *
 * Rule under test: lib/signalGameAttachment. Count under test:
 * distinctSignalSources. Card wording: SituationStoryCard.
 */

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { adaptToV2Signal, type LiveSignal } from "@/lib/signalsApi";
import { buildBoardSituations, distinctSignalSources, type BoardGameInput, type BoardSituation } from "@/lib/boardSituations";
import { attachedGameIndex, boardGameView, boardSignalView, countSignalsForGame } from "@/lib/signalGameAttachment";
import { adaptSignalToSituation, situationsForGames, type LiveGameSituation } from "@/lib/intelligenceSituationsApi";
import { buildHomepageStoryModel } from "@/pages/LiveIntelligenceHome";
import { toSituationRowData, toSituationStoryCardData } from "@/components/board/boardAdapters";
import { SituationStoryCard } from "@/components/board/SituationStoryCard";

const T0 = "2026-12-02T15:00:00.000Z";

function liveSignal(over: Partial<LiveSignal> = {}): LiveSignal {
  return {
    id: "sig",
    league: "NBA",
    game_id: null,
    signal_type: "injury_update",
    headline: "Trae Young (ankle) — OUT",
    body: "Young will miss tonight's game.",
    action_note: "Watch the line.",
    why_it_matters: "Starter availability moves this number.",
    team: "ATL",
    player: "Trae Young",
    matchup: null,
    sources: [{ name: "ESPN", type: "league_api" }],
    source_count: 1,
    verdict: "likely",
    confidence: 70,
    confirmation_strength: "Corroborated",
    line_movement: null,
    injury_designation: "OUT",
    lineup_status: null,
    weather_note: null,
    betting_relevance: true,
    fantasy_relevance: true,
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

const board = (ls: LiveSignal) => adaptToV2Signal(ls, "NBA");

function game(id: string, away: string, home: string, start: string): BoardGameInput {
  return { id, awayTeam: away, homeTeam: home, gameDate: new Date(start), statusDescription: "Scheduled" };
}

// Tonight and tomorrow night: both inside a 36h NBA lead window from T0.
const ATL_NYK = game("NBA_2026_12_02_ATL_NYK", "ATL", "NYK", "2026-12-03T00:30:00.000Z");
const PHI_ATL = game("NBA_2026_12_03_PHI_ATL", "PHI", "ATL", "2026-12-04T00:30:00.000Z");
const BOS_DET = game("NBA_2026_12_02_BOS_DET", "BOS", "DET", "2026-12-03T00:00:00.000Z");
const SAS_MIL = game("NBA_2026_12_02_SAS_MIL", "SAS", "MIL", "2026-12-03T01:00:00.000Z");
const SAS_DAL = game("NBA_2026_12_05_SAS_DAL", "SAS", "DAL", "2026-12-06T00:30:00.000Z");

function gameRow(situations: BoardSituation[], g: BoardGameInput) {
  const row = situations.find((s) => s.kind === "game" && s.gameId === g.id);
  if (!row) throw new Error(`no game row for ${String(g.id)}`);
  return row;
}

const attached = (row: BoardSituation) => row.relatedSignalIds.map(String);

describe("which game a signal belongs to", () => {
  it("(a) a null-game_id ATL signal with two ATL games on the board attaches to neither", () => {
    const sig = board(liveSignal({ id: "atl-injury" }));
    const situations = buildBoardSituations({ league: "NBA", games: [ATL_NYK, PHI_ATL, BOS_DET], signals: [sig] });

    expect(attached(gameRow(situations, ATL_NYK))).toEqual([]);
    expect(attached(gameRow(situations, PHI_ATL))).toEqual([]);
    // The story itself is still on the board, as its own card.
    expect(situations.some((s) => s.kind === "signal" && s.id === "signal-atl-injury")).toBe(true);
  });

  it("(b) the same signal with one ATL game on the board attaches to it", () => {
    const sig = board(liveSignal({ id: "atl-injury" }));
    const situations = buildBoardSituations({ league: "NBA", games: [ATL_NYK, BOS_DET], signals: [sig] });

    expect(attached(gameRow(situations, ATL_NYK))).toEqual(["atl-injury"]);
    expect(attached(gameRow(situations, BOS_DET))).toEqual([]);
  });

  it("(b') ...but not when the signal's time is outside that game's window", () => {
    // A week before tip-off is outside the 36h NBA lead window.
    const sig = board(liveSignal({ id: "atl-old", signal_time: "2026-11-25T15:00:00.000Z", created_at: "2026-11-25T15:00:00.000Z" }));
    const situations = buildBoardSituations({ league: "NBA", games: [ATL_NYK, BOS_DET], signals: [sig] });
    expect(attached(gameRow(situations, ATL_NYK))).toEqual([]);
  });

  it("(c) a signal with game_id for game A never attaches to game B, even when team tokens match", () => {
    const sig = board(liveSignal({ id: "atl-a", game_id: String(ATL_NYK.id), team: "ATL", matchup: "ATL @ NYK" }));
    const situations = buildBoardSituations({ league: "NBA", games: [ATL_NYK, PHI_ATL], signals: [sig] });

    expect(attached(gameRow(situations, ATL_NYK))).toEqual(["atl-a"]);
    expect(attached(gameRow(situations, PHI_ATL))).toEqual([]);

    // And with game A off the slate, it attaches to nothing rather than to B.
    const offSlate = buildBoardSituations({ league: "NBA", games: [PHI_ATL], signals: [sig] });
    expect(attached(gameRow(offSlate, PHI_ATL))).toEqual([]);
  });

  it("(d) the PHI @ ATL line move does not appear on ATL @ NYK", () => {
    const lineMove = (id: string, gameId: string | null) => board(liveSignal({
      id,
      game_id: gameId,
      signal_type: "line_move",
      headline: "ATL: -3.5 → -5 — market movement",
      team: "ATL",
      player: null,
      matchup: "PHI @ ATL",
      injury_designation: null,
      sources: [{ name: "DraftKings", type: "sportsbook" }],
      line_movement: { open: -3.5, current: -5, delta: -1.5, direction: "down" } as LiveSignal["line_movement"],
    }));
    // With its game_id (prod's shape) and without one (team + opponent pair).
    const signals = [lineMove("phi-atl-move", String(PHI_ATL.id)), lineMove("phi-atl-move-nogid", null)];

    for (const games of [[ATL_NYK, PHI_ATL], [ATL_NYK]]) {
      const situations = buildBoardSituations({ league: "NBA", games, signals });
      expect(attached(gameRow(situations, ATL_NYK))).toEqual([]);
    }
    const both = buildBoardSituations({ league: "NBA", games: [ATL_NYK, PHI_ATL], signals });
    expect(attached(gameRow(both, PHI_ATL)).sort()).toEqual(["phi-atl-move", "phi-atl-move-nogid"]);

    // The live pill count follows the same rule.
    const slate = [ATL_NYK, PHI_ATL];
    expect(countSignalsForGame(ATL_NYK, signals, slate, "NBA")).toBe(0);
    expect(countSignalsForGame(PHI_ATL, signals, slate, "NBA")).toBe(2);
  });

  it("(e) a Mavericks signal never attaches to SAS @ MIL — board, pills and homepage", () => {
    // Prod's row: team DAL, no game_id, and a player whose surname starts "Sas".
    const mavs = liveSignal({ id: "mavs-sasser", team: "DAL", player: "Marcus Sasser", headline: "Marcus Sasser (undisclosed) — OUT", body: "Sasser is out." });
    const slate = [SAS_MIL, BOS_DET];

    const situations = buildBoardSituations({ league: "NBA", games: slate, signals: [board(mavs)] });
    expect(attached(gameRow(situations, SAS_MIL))).toEqual([]);
    expect(countSignalsForGame(SAS_MIL, [board(mavs)], slate, "NBA")).toBe(0);

    // Homepage: the game windows' count and the game card's story.
    const rows = [
      { id: String(SAS_MIL.id), away_team: "SAS", home_team: "MIL", game_time: "2026-12-03T01:00:00.000Z" },
      { id: String(SAS_DAL.id), away_team: "SAS", home_team: "DAL", game_time: "2026-12-06T00:30:00.000Z" },
    ];
    const mavsSituation = adaptSignalToSituation(mavs);
    expect(situationsForGames([mavsSituation], rows, "NBA")[0]).toEqual([]);

    const homeGames: LiveGameSituation[] = [{
      id: String(SAS_MIL.id), league: "NBA", awayTeam: "SAS", homeTeam: "MIL", gameTime: "2026-12-03T01:00:00.000Z",
      status: "Scheduled", awayScore: null, homeScore: null, activeSituations: 0, topEscalation: null,
    }];
    const model = (situations: ReturnType<typeof adaptSignalToSituation>[]) => buildHomepageStoryModel({
      activeLeague: "NBA", featured: null, editorialSituation: null, games: homeGames, loading: false,
      pressure: {} as never, situations,
    });
    expect(model([mavsSituation]).games[0].situation).toBeUndefined();

    // Control: a Spurs story does reach the SAS @ MIL card, so the test above
    // is not passing because nothing ever attaches.
    const spurs = adaptSignalToSituation(liveSignal({ id: "spurs", team: "SAS", player: "Devin Vassell", headline: "Devin Vassell (hip) — OUT", body: "Vassell is out." }));
    expect(model([spurs]).games[0].situation?.id).toBe("spurs");
  });

  it("a two-team signal never attaches on one shared team", () => {
    const view = boardSignalView({ team: "ATL", opponent: "PHI", isoTimestamp: T0 });
    expect(attachedGameIndex(view, [boardGameView(ATL_NYK)], "NBA")).toBe(-1);
    expect(attachedGameIndex(view, [boardGameView(ATL_NYK), boardGameView(PHI_ATL)], "NBA")).toBe(1);
  });

  it("matches whole tokens only", () => {
    const view = boardSignalView({ team: "SA", isoTimestamp: T0 });
    expect(attachedGameIndex(view, [boardGameView(SAS_MIL)], "NBA")).toBe(-1);
  });
});

describe("source count = distinct sources", () => {
  const espnRow = (i: number) => board(liveSignal({ id: `espn-${i}`, player: `Player ${i}`, headline: `Player ${i} (ankle) — OUT`, sources: [{ name: "ESPN", type: "league_api" }], source_count: 1 }));

  it("(f) five one-source signals from the same source read as 1 source", () => {
    const signals = [1, 2, 3, 4, 5].map(espnRow);
    expect(distinctSignalSources(signals)).toBe(1);

    const situations = buildBoardSituations({ league: "NBA", games: [ATL_NYK], signals });
    const row = gameRow(situations, ATL_NYK);
    expect(row.relatedSignalIds).toHaveLength(5);
    expect(row.sourceCount).toBe(1);
    expect(row.distinctRealSources).toBe(1);
  });

  // Same identity rule as the server's evidence merge (PR #147): the odds
  // feed is one source whichever bookmaker each of its rows names.
  const oddsMove = (id: string, book: string, market: "spread" | "total", extra: Partial<LiveSignal> = {}) => board(liveSignal({
    id,
    game_id: String(ATL_NYK.id),
    signal_type: "line_move",
    headline: `ATL: ${market} move`,
    player: null,
    matchup: "ATL @ NYK",
    injury_designation: null,
    sources: [{ name: book, type: "sportsbook" }],
    line_movement: { open: -3.5, current: -5, delta: -1.5, direction: "down" } as LiveSignal["line_movement"],
    ...extra,
  }));

  it("(h) a FanDuel line move and a DraftKings line move on one game read as 1 source", () => {
    const signals = [oddsMove("fd", "FanDuel", "spread"), oddsMove("dk", "DraftKings", "total")];
    expect(distinctSignalSources(signals)).toBe(1);
    const row = gameRow(buildBoardSituations({ league: "NBA", games: [ATL_NYK], signals }), ATL_NYK);
    expect(row.relatedSignalIds).toHaveLength(2);
    expect(row.sourceCount).toBe(1);
    expect(row.distinctRealSources).toBe(1);
  });

  it("(h') prod's shapes are the same feed too: the server's 'the_odds_api' fallback and an explicit key", () => {
    const fallback = oddsMove("open", "the_odds_api", "spread", { sources: [{ name: "the_odds_api", type: "api" }] });
    const keyed = oddsMove("keyed", "Pinnacle", "total", { sources: [{ key: "the_odds_api", name: "Pinnacle", type: "sportsbook" }] });
    // One row carrying two bookmaker names (pre-#147 merge) is one source as well.
    const twoBooks = oddsMove("two", "DraftKings", "spread", { sources: [{ name: "DraftKings", type: "sportsbook" }, { name: "FanDuel", type: "sportsbook" }] });
    expect(distinctSignalSources([fallback, keyed, twoBooks, oddsMove("fd", "FanDuel", "spread")])).toBe(1);
  });

  it("(i) FanDuel plus a real second outlet reads as 2", () => {
    const signals = [oddsMove("fd", "FanDuel", "spread"), board(liveSignal({ id: "espn-inj", game_id: String(ATL_NYK.id) }))];
    expect(distinctSignalSources(signals)).toBe(2);
    const row = gameRow(buildBoardSituations({ league: "NBA", games: [ATL_NYK], signals }), ATL_NYK);
    expect(row.sourceCount).toBe(2);
    expect(row.distinctRealSources).toBe(2);
  });

  it("names are compared whole, as on the server: ESPN and ESPN NFL are two keys", () => {
    const signals = [espnRow(1), board(liveSignal({ id: "espn-nfl", sources: [{ name: "ESPN NFL", type: "league_api" }] }))];
    expect(distinctSignalSources(signals)).toBe(2);
  });

  it("(g) two distinct sources read as 2", () => {
    const signals = [espnRow(1), espnRow(2), board(liveSignal({ id: "dk", player: "Other", headline: "Other (knee) — OUT", sources: [{ name: "DraftKings", type: "sportsbook" }] }))];
    expect(distinctSignalSources(signals)).toBe(2);

    const situations = buildBoardSituations({ league: "NBA", games: [ATL_NYK], signals });
    const row = gameRow(situations, ATL_NYK);
    expect(row.sourceCount).toBe(2);
    expect(row.distinctRealSources).toBe(2);
  });

  it("a signal row counts its own distinct names, not its server count", () => {
    const sig = board(liveSignal({ id: "dup", sources: [{ name: "ESPN", type: "a" }, { name: "espn", type: "b" }], source_count: 2 }));
    const row = buildBoardSituations({ league: "NBA", games: [], signals: [sig] }).find((s) => s.kind === "signal")!;
    expect(row.sourceCount).toBe(1);
  });
});

describe("single-report card wording", () => {
  function renderCard(situation: BoardSituation) {
    const row = toSituationRowData(situation);
    render(<SituationStoryCard story={toSituationStoryCardData(row)} />);
  }

  it("a game card on five rows from one feed prints a single report and a partial bar, never Verified", () => {
    const signals = [1, 2, 3, 4, 5].map((i) => board(liveSignal({
      id: `c-${i}`, player: `Player ${i}`, headline: `Player ${i} (ankle) — OUT`, verdict: "confirmed",
    })));
    const situations = buildBoardSituations({ league: "NBA", games: [ATL_NYK], signals });
    renderCard(gameRow(situations, ATL_NYK));

    const bar = screen.getByTestId("story-progress");
    expect(Number(bar.getAttribute("data-filled"))).toBeLessThanOrEqual(2);
    expect(screen.getByTestId("story-progress-label").textContent).toBe("Single report");
    expect(document.body.textContent).toContain("Source trailSingle report");
    expect(document.body.textContent).not.toMatch(/\bVerified\b|Consensus forming|5 report/i);
  });

  it("a signal without source names is taken at its own count; several such, at the largest, never the sum", () => {
    const unnamed = (id: string, n: number) => ({ id, headline: id, team: "ATL", sources: n });
    expect(distinctSignalSources([unnamed("u1", 2)])).toBe(2);
    expect(distinctSignalSources([unnamed("u1", 1), unnamed("u2", 1), unnamed("u3", 1)])).toBe(1);
  });
});
