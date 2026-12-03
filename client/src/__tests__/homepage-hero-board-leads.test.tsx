import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import LiveIntelligenceHome from "@/pages/LiveIntelligenceHome";
import { useAuth } from "@/context/AuthContext";
import { fetchSignals, type LiveSignal } from "@/lib/signalsApi";
import {
  adaptSignalToSituation,
  fetchGamesTable,
  fetchLiveGamesForSituations,
  type GamesTableRow,
} from "@/lib/intelligenceSituationsApi";
import {
  HOMEPAGE_LEAGUE_WEIGHT,
  boardLeadTitle,
  selectBoardLeadLinks,
  selectHomepageHero,
} from "@/lib/homepageBoardLeads";

/**
 * The homepage hero is the best of the four board leads (2026-12-03 brief):
 * freshness, a boost for a game starting within 6h, and a league weight
 * (HOMEPAGE_LEAGUE_WEIGHT). A story under 6h wins outright. The evidence rule
 * and the chips are unchanged; the text is the board's own lead title.
 */

vi.mock("@/context/AuthContext", () => ({ useAuth: vi.fn() }));
vi.mock("@/lib/signalsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/signalsApi")>()),
  fetchSignals: vi.fn(),
}));
vi.mock("@/lib/intelligenceSituationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/intelligenceSituationsApi")>()),
  fetchGamesTable: vi.fn(),
  fetchLiveGamesForSituations: vi.fn(),
}));

const NOW = Date.now();
const iso = (offsetHours: number) => new Date(NOW + offsetHours * 3_600_000).toISOString();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** A single-source (non-odds) injury story, `hours` old. */
function story(id: string, league: string, team: string, player: string, hours: number, over: Partial<LiveSignal> = {}): LiveSignal {
  return {
    id,
    league,
    game_id: null,
    signal_type: "injury_update",
    headline: `${player} (hamstring) — Questionable`,
    body: `${player} is questionable with a hamstring injury.`,
    action_note: null,
    why_it_matters: null,
    team,
    player,
    matchup: null,
    sources: [{ name: "Rotowire", type: "rss" }],
    source_count: 1,
    verdict: "developing",
    confidence: 70,
    confirmation_strength: "Developing",
    line_movement: null,
    injury_designation: "Questionable",
    lineup_status: null,
    weather_note: null,
    betting_relevance: true,
    fantasy_relevance: true,
    score: 70,
    score_band: "Watchlist",
    urgency_label: "WATCH",
    urgency_reason: null,
    trust_label: "Developing",
    score_explanation: null,
    breakdown: { confidenceScore: 70, sourceQualityScore: 60, marketImpactScore: 40, recencyBonus: 10, relevanceScore: 70, contextScore: 60 },
    raw_event_ids: [],
    signal_time: iso(-hours),
    created_at: iso(-hours),
    updated_at: iso(-hours),
    outcome_id: null,
    ...over,
  } as LiveSignal;
}

function game(id: string, league: string, away: string, home: string, startsInHours: number): GamesTableRow {
  return { id, league, away_team: away, home_team: home, game_time: iso(startsInHours), status: "scheduled", home_score: null, away_score: null };
}

const hero = (signals: LiveSignal[], table: GamesTableRow[]) =>
  selectHomepageHero(selectBoardLeadLinks(signals.map(adaptSignalToSituation), table, NOW), table, NOW);

describe("HOMEPAGE_LEAGUE_WEIGHT", () => {
  it("defaults: NFL 1.2, CFB 1.1, NBA 1.0, MLB 0.8", () => {
    expect(HOMEPAGE_LEAGUE_WEIGHT).toEqual({ NFL: 1.2, CFB: 1.1, NBA: 1.0, MLB: 0.8 });
  });
});

describe("homepage hero: best of the four board leads", () => {
  const tonight = [game("kc-den", "NFL", "KC", "DEN", 3), game("dal-lal", "NBA", "DAL", "LAL", 3)];

  it("an NFL story 20h old with a game tonight beats an NBA story 13h old with a game tonight", () => {
    const nfl = story("nfl-20h", "NFL", "KC", "Rashee Rice", 20);
    const nba = story("nba-13h", "NBA", "DAL", "Kyrie Irving", 13);
    const pick = hero([nba, nfl], tonight);
    expect(pick?.situation.id).toBe("nfl-20h");
    expect(pick?.gameSoon).toBe(true);
  });

  it("the league weight is not unlimited: a 23h NFL story loses to a 7h NBA story", () => {
    const pick = hero([story("nfl-23h", "NFL", "KC", "Rashee Rice", 23), story("nba-7h", "NBA", "DAL", "Kyrie Irving", 7)], tonight);
    expect(pick?.situation.id).toBe("nba-7h");
  });

  it("a game starting within 6h is a boost: the same two stories without NFL's game tonight go to NBA", () => {
    const pick = hero(
      [story("nfl-15h", "NFL", "KC", "Rashee Rice", 15), story("nba-13h", "NBA", "DAL", "Kyrie Irving", 13)],
      [game("kc-den", "NFL", "KC", "DEN", 40), game("dal-lal", "NBA", "DAL", "LAL", 3)],
    );
    expect(pick?.situation.id).toBe("nba-13h");
  });

  it.each([
    ["MLB", "NYY", "Aaron Judge"],
    ["NBA", "DAL", "Kyrie Irving"],
    ["CFB", "MIA", "Carson Beck"],
    ["NFL", "KC", "Rashee Rice"],
  ])("a fresh (<6h) %s story wins outright over an older NFL story with a game tonight", (league, team, player) => {
    const older = story("nfl-old", "NFL", "BUF", "Josh Allen", 7);
    const fresh = story("fresh", league, team, player, 5.5);
    const pick = hero([older, fresh], [game("buf-mia", "NFL", "BUF", "MIA", 2)]);
    expect(pick?.situation.id).toBe("fresh");
  });

  it("if no NFL story qualifies, NBA leads", () => {
    // NFL: fresher, but odds-only (never leads) and a game that is final.
    const oddsOnly = story("nfl-odds", "NFL", "KC", "", 1, {
      signal_type: "line_move", player: null, injury_designation: null, headline: "KC: -3 → -4.5",
      sources: [{ name: "DraftKings", type: "sportsbook" }, { name: "FanDuel", type: "sportsbook" }], source_count: 2,
      line_movement: { open: -3, current: -4.5, delta: -1.5, direction: "down" }, line_move_first_received_at: iso(-1),
    } as Partial<LiveSignal>);
    const finished = story("nfl-final", "NFL", "BUF", "Josh Allen", 2);
    const nba = story("nba-13h", "NBA", "DAL", "Kyrie Irving", 13);
    const table = [
      { ...game("buf-mia", "NFL", "BUF", "MIA", -1.5), status: "final", home_score: 20, away_score: 17 },
      game("dal-lal", "NBA", "DAL", "LAL", 3),
    ];
    const pick = hero([oddsOnly, finished, nba], table);
    expect(pick?.league).toBe("NBA");
    expect(pick?.situation.id).toBe("nba-13h");
  });

  it("an odds-only story never leads, even alone and fresh", () => {
    const oddsOnly = story("nfl-odds", "NFL", "KC", "", 1, {
      signal_type: "line_move", player: null, injury_designation: null, headline: "KC: -3 → -4.5",
      sources: [{ name: "DraftKings", type: "sportsbook" }, { name: "FanDuel", type: "sportsbook" }], source_count: 2,
      line_movement: { open: -3, current: -4.5, delta: -1.5, direction: "down" }, line_move_first_received_at: iso(-1),
    } as Partial<LiveSignal>);
    expect(hero([oddsOnly], [])).toBeNull();
  });

  it("a board lead 24h or older on the homepage clock never leads", () => {
    expect(hero([story("nfl-30h", "NFL", "KC", "Rashee Rice", 30)], tonight)).toBeNull();
  });
});

describe("homepage hero render", () => {
  const renderHome = async (signals: LiveSignal[], table: GamesTableRow[]) => {
    vi.mocked(useAuth).mockReturnValue({ email: null, user: null, isPro: false, authLoading: false, login: vi.fn(), logout: vi.fn() } as never);
    vi.mocked(fetchSignals).mockResolvedValue(signals);
    vi.mocked(fetchGamesTable).mockImplementation(async (league) => table.filter((row) => row.league === league));
    vi.mocked(fetchLiveGamesForSituations).mockResolvedValue([]);
    render(<LiveIntelligenceHome />);
    await waitFor(() => expect(fetchLiveGamesForSituations).toHaveBeenCalled());
  };

  it("prints the board lead's own title with the same chips, and logs a click by league", async () => {
    const plausible = vi.fn();
    window.plausible = plausible as never;
    const nfl = story("nfl-20h", "NFL", "KC", "Rashee Rice", 20);
    const table = [game("kc-den", "NFL", "KC", "DEN", 3)];
    try {
      await renderHome([nfl], table);
      await waitFor(() => expect(screen.getByText("Lead story")).toBeInTheDocument());
      const card = screen.getByTestId("homepage-lead-card");
      // The NFL board's own lead title for this row (featuredCopy), not the
      // homepage's separate rule-1 headline.
      expect(boardLeadTitle(adaptSignalToSituation(nfl), table)).toBe("Rashee Rice hamstring injury puts KC availability in focus");
      expect(card.textContent).toContain("Rashee Rice hamstring injury puts KC availability in focus");
      expect(card.querySelector("[data-slot='state-chip']")?.textContent).toBe("Reported");
      expect(card.querySelector("[data-slot='age']")?.textContent).toBe("20 hours old");

      fireEvent.click(card.querySelector("[data-slot='button']") as Element);
      expect(plausible).toHaveBeenCalledWith("homepage_hero_click", { props: { league: "NFL" } });
    } finally {
      delete window.plausible;
    }
  });
});
