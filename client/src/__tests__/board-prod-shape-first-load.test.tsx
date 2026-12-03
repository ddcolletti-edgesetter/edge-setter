/**
 * Prod 2026-12-03, after the #151/#152 deploys: /nfl and /cfb printed
 * "0 updates", "ES Agents monitoring — no active signals" and a ticker reading
 * "No new reports on this board", while /api/v2/signals served 50 rows each.
 *
 * Cause: useLeagueSignals ended its "first load" on a failed or empty answer
 * (a request during the deploy restart). Every later answer, from a poll or
 * the Refresh button, was queued as "pending", and the NFL and CFB boards never
 * render pending, so the board stayed empty for the rest of the visit.
 *
 * These tests run the real hooks against fixtures shaped like the prod
 * payloads (see fixtures/prodBoardShape), mocking only the network.
 */
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import NFLBoard from "@/pages/NFLBoard";
import CFBBoard from "@/pages/CFBBoard";
import MLBBoard from "@/pages/MLBBoard";
import { SignalGateProvider } from "@/context/SignalGate";
import { useAuth } from "@/context/AuthContext";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";
import { FIRST_LOAD_RETRY_BASE_MS as RETRY_BASE_MS } from "@/lib/firstLoadRetry";
import { INJURED_PLAYERS, prodCfbPayload, prodMlbPayload, prodNflPayload } from "./fixtures/prodBoardShape";

vi.mock("@/context/AuthContext", () => ({ useAuth: vi.fn() }));
vi.mock("@/lib/fetchWithTimeout", () => ({ fetchWithTimeout: vi.fn() }));

const mockUseAuth = vi.mocked(useAuth);
const mockFetch = vi.mocked(fetchWithTimeout);

// The command bar prints "<n> updates" right after the board title, so no .
// The adapters dedupe repeated rows, so the count is not the raw row count.
const SOME_UPDATES = /(?<!\d)[1-9]\d* updates/i;
const ZERO_UPDATES = /(?<!\d)0 updates/i;
/** A specific odds move: the "→" of a move line, or its headline verb. */
const ODDS_MOVE = /→|spread moves|total moves|— market movement/i;
const QUIET_FEED = "ES Agents monitoring — no active signals";
const QUIET_TICKER = "No new reports on this board";

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: new Headers({ "Content-Type": "application/json" }),
  } as unknown as Response;
}

type Payload = { games: unknown[]; signals: unknown[] };

/**
 * Serve `payload` by URL. `firstSignals` decides what the first
 * /api/v2/signals request gets: the payload, a network error, or an empty list.
 * The first /api/v2/situations request fails the same way when it is not "ok".
 */
function serve(payload: Payload, firstSignals: "ok" | "error" | "empty" = "ok") {
  const seen = { signals: 0, situations: 0 };
  mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/v2/signals")) {
      const first = seen.signals++ === 0;
      if (first && firstSignals === "error") throw new TypeError("Failed to fetch");
      if (first && firstSignals === "empty") return jsonResponse({ signals: [] });
      return jsonResponse({ signals: payload.signals });
    }
    if (url.includes("/api/v2/situations")) {
      const first = seen.situations++ === 0;
      if (first && firstSignals === "error") throw new TypeError("Failed to fetch");
      return jsonResponse({ situations: [] });
    }
    if (url.includes("/api/v2/games")) return jsonResponse({ games: payload.games });
    return jsonResponse({});
  });
  return seen;
}

function renderBoard(Board: () => JSX.Element | null) {
  return render(
    <SignalGateProvider>
      <Board />
    </SignalGateProvider>,
  );
}

const text = () => document.body.textContent ?? "";
const leadText = () =>
  Array.from(document.querySelectorAll('[class*="board-featured-situation"]'))
    .map((el) => el.textContent ?? "")
    .join(" ");

function expectPopulatedBoard(minCards: number) {
  const body = text();
  expect(body).not.toMatch(ZERO_UPDATES);
  expect(body).not.toContain(QUIET_FEED);
  expect(body).not.toContain(QUIET_TICKER);
  // Story cards: every printed card carries its report count.
  const counts = body.match(/Single report|\d+ reports/g) ?? [];
  expect(counts.length).toBeGreaterThanOrEqual(minCards);
}

beforeEach(() => {
  mockUseAuth.mockReturnValue({
    email: "subscriber@example.com",
    user: null,
    isPro: true,
    authLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  } as any);
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("NFL board with prod-shaped data (42 line moves on 10 games, 8 gameless injuries)", () => {
  it("renders stories, a signal feed and a ticker, and leads with an injury, not an odds move", async () => {
    serve(prodNflPayload());
    renderBoard(NFLBoard);
    await waitFor(() => expect(text()).toMatch(SOME_UPDATES), { timeout: 4000 });
    expectPopulatedBoard(5);
    const lead = leadText();
    expect(INJURED_PLAYERS.some((player) => lead.includes(player))).toBe(true);
    expect(lead).not.toMatch(ODDS_MOVE);
    // Gameless injuries still print as stories, not only as the lead.
    expect(INJURED_PLAYERS.filter((player) => text().includes(player)).length).toBeGreaterThan(1);
    // Odds moves stay on the board as rows.
    expect(text()).toMatch(/spread moves|total moves|market movement|→/);
  });

  for (const mode of ["error", "empty"] as const) {
    it(`recovers when the first signals request is ${mode === "error" ? "a network error" : "an empty answer"} (deploy restart)`, async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const seen = serve(prodNflPayload(), mode);
      renderBoard(NFLBoard);
      await waitFor(() => expect(seen.signals).toBe(1));
      // A failed first request leaves the board loading (no settled answer);
      // an empty one settles it at "0 updates". See board-loading-state.
      await waitFor(() => expect(text()).toMatch(mode === "error" ? /Loading…/ : ZERO_UPDATES));
      expect(text()).not.toMatch(mode === "error" ? ZERO_UPDATES : /Loading…/);
      await act(async () => { await vi.advanceTimersByTimeAsync(RETRY_BASE_MS + 100); });
      await waitFor(() => expect(text()).toMatch(SOME_UPDATES), { timeout: 4000 });
      expect(seen.signals).toBe(2);
      expectPopulatedBoard(5);
    });
  }
});

describe("CFB board with prod-shaped data", () => {
  it("renders stories and leads with an injury when one exists", async () => {
    serve(prodCfbPayload({ injuries: true }));
    renderBoard(CFBBoard);
    await waitFor(() => expect(text()).toMatch(SOME_UPDATES), { timeout: 4000 });
    expectPopulatedBoard(5);
    const lead = leadText();
    expect(INJURED_PLAYERS.some((player) => lead.includes(player))).toBe(true);
    expect(lead).not.toMatch(ODDS_MOVE);
  });

  it("with line moves only (as on prod), the moves still print as rows, the feed and ticker are populated, and none leads", async () => {
    serve(prodCfbPayload({ injuries: false }));
    renderBoard(CFBBoard);
    await waitFor(() => expect(text()).toMatch(SOME_UPDATES), { timeout: 4000 });
    expectPopulatedBoard(5);
    // No story qualifies to lead, so the lead slot shows the quiet lead copy.
    expect(leadText()).not.toMatch(ODDS_MOVE);
    expect(leadText()).toContain("This week's CFB watch");
    expect(text()).toMatch(/→/);
  });

  it("recovers when the first signals request fails (deploy restart)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const seen = serve(prodCfbPayload({ injuries: true }), "error");
    renderBoard(CFBBoard);
    await waitFor(() => expect(seen.signals).toBe(1));
    await waitFor(() => expect(text()).not.toMatch(SOME_UPDATES));
    await act(async () => { await vi.advanceTimersByTimeAsync(RETRY_BASE_MS + 100); });
    await waitFor(() => expect(text()).toMatch(SOME_UPDATES), { timeout: 4000 });
    expect(seen.signals).toBe(2);
    expectPopulatedBoard(5);
  });
});

describe("MLB board with prod-shaped data (gameless transactions and injuries)", () => {
  it("renders stories, a signal feed and a ticker", async () => {
    serve(prodMlbPayload());
    renderBoard(MLBBoard);
    // Not "ticker not quiet": while loading, the ticker reads "Loading reports…".
    await waitFor(() => expect((text().match(/Single report|\d+ reports/g) ?? []).length).toBeGreaterThanOrEqual(5), { timeout: 4000 });
    expectPopulatedBoard(5);
    expect(leadText()).not.toMatch(ODDS_MOVE);
  });

  it("recovers when the first signals request fails, though the MLB board does not poll", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const seen = serve(prodMlbPayload(), "error");
    renderBoard(MLBBoard);
    await waitFor(() => expect(seen.signals).toBe(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(RETRY_BASE_MS + 100); });
    await waitFor(() => expect((text().match(/Single report|\d+ reports/g) ?? []).length).toBeGreaterThanOrEqual(5), { timeout: 4000 });
    expect(seen.signals).toBe(2);
    expectPopulatedBoard(5);
  });
});
