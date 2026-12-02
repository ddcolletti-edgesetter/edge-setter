import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import NFLBoard from "@/pages/NFLBoard";
import { SignalGateProvider } from "@/context/SignalGate";
import { useAuth } from "@/context/AuthContext";
import { useNFLSignals } from "@/hooks/useSignals";
import { useCanonicalSituations } from "@/lib/situationsApi";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";

vi.mock("@/context/AuthContext", () => ({
  useAuth: vi.fn(),
}));

vi.mock("@/hooks/useSignals", () => ({
  useNFLSignals: vi.fn(),
}));

vi.mock("@/lib/situationsApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/situationsApi")>();
  return {
    ...actual,
    useCanonicalSituations: vi.fn(),
  };
});

vi.mock("@/lib/fetchWithTimeout", () => ({
  fetchWithTimeout: vi.fn(),
}));

const mockUseAuth = vi.mocked(useAuth);
const mockUseNFLSignals = vi.mocked(useNFLSignals);
const mockUseCanonicalSituations = vi.mocked(useCanonicalSituations);
const mockFetchWithTimeout = vi.mocked(fetchWithTimeout);

function nflSignal(overrides: Record<string, unknown> = {}) {
  return {
    id: "nfl-story-1",
    type: "injury",
    player: "Christian McCaffrey",
    team: "SF",
    opponent: "DAL",
    headline: "McCaffrey availability update stays on NFL watch",
    detail: "A practice participation change is being reviewed as offseason context before any game-week impact is attached.",
    why_it_matters: "Role, depth chart, and practice availability can shift team preparation when source support changes.",
    action_takeaway: "Watch official participation updates and whether this connects to a real game-week window.",
    verdict: "review",
    confidence: 76,
    sources: 3,
    source_count: 3,
    timestamp: "12m ago",
    tags: ["injury", "SF", "DAL"],
    _stub: true,
    ...overrides,
  };
}

describe("NFL board render regressions", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("renders NFL as story cards without old game-strip or dashboard labels", async () => {
    mockUseAuth.mockReturnValue({
      email: "subscriber@example.com",
      user: null,
      isPro: true,
      authLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });
    mockUseNFLSignals.mockReturnValue({
      signals: [
        nflSignal({ id: "nfl-story-1" }),
        nflSignal({ id: "nfl-story-2" }),
        nflSignal({ id: "nfl-story-3" }),
        nflSignal({ id: "nfl-story-4" }),
      ],
      loading: false,
      isLive: false,
      error: null,
      refresh: vi.fn(),
    } as any);
    mockUseCanonicalSituations.mockReturnValue({
      situations: [],
      loading: false,
      error: null,
      refresh: vi.fn(),
    } as any);
    mockFetchWithTimeout.mockResolvedValue({
      json: async () => ({
        games: [
          {
            id: "nfl-game-1",
            home_team: "DAL",
            away_team: "SF",
            status: "scheduled",
            signals: 4,
            // Later today, not this instant: an NFL story whose game has
            // kicked off leaves the board (see dropStoriesNoLongerLive).
            game_time: new Date(Date.now() + 3 * 3_600_000).toISOString(),
          },
        ],
      }),
    } as Response);

    render(
      <SignalGateProvider>
        <NFLBoard />
      </SignalGateProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("NFL Story Board")).toBeInTheDocument();
    });

    const text = document.body.textContent ?? "";
    expect(text).toContain("What happened");
    expect(text).toContain("Why it matters");
    // These stub signals carry no open question of their own, so there is no
    // "Watch next" tile. It used to print the timing stage word there
    // ("Early market reaction", "Reported out", "ES Agents verified"), which
    // the TIMING pill already shows.
    expect(text).not.toContain("Watch next");
    expect(text).not.toMatch(/Reported out/i);
    expect(text).toContain("Games stay quiet unless a story attaches");
    expect(text).not.toContain("source-backed");
    expect(text).toContain("Story watch 4");
    expect(text).toContain("Status notes 4");
    expect(text).not.toContain("Verified notes");
    expect(text).not.toContain("Evidence review");
    expect(text).not.toContain("source check complete");
    expect(text).not.toContain("timing check complete");
    expect(text).not.toContain("Alert 4");
    expect(text).not.toContain("Confirmed 4");
    expect(text).not.toContain("ConfidenceEvidenceTimingMarket ReactionOpen Story");
  });
});
