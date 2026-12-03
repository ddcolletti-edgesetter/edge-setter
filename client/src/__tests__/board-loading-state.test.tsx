/**
 * /nfl and /cfb printed "0 updates", "ES Agents monitoring — no active
 * signals", "Nothing verified yet", "No key games queued" and a ticker reading
 * "No new reports on this board" for the few seconds the feeds took to answer
 * after page load. That copy claims the board is empty, which nobody knows
 * until an answer arrives.
 *
 * Rule under test: until the signals and situations feeds have both settled,
 * the board shows loading states. The empty copy appears only after a settled
 * empty answer. A failed request is not one: the board stays in its loading
 * state while the hooks retry, and settles only when the retries run out.
 *
 * The real hooks and pages run; only the network is mocked.
 */
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import NFLBoard from "@/pages/NFLBoard";
import CFBBoard from "@/pages/CFBBoard";
import { SignalGateProvider } from "@/context/SignalGate";
import { useAuth } from "@/context/AuthContext";
import { fetchWithTimeout } from "@/lib/fetchWithTimeout";
import { firstLoadRetryDelay } from "@/lib/firstLoadRetry";

vi.mock("@/context/AuthContext", () => ({ useAuth: vi.fn() }));
vi.mock("@/lib/fetchWithTimeout", () => ({ fetchWithTimeout: vi.fn() }));

const mockUseAuth = vi.mocked(useAuth);
const mockFetch = vi.mocked(fetchWithTimeout);

/** Copy that asserts the board (signals + situations) is empty. */
const BOARD_EMPTY_COPY: readonly (string | RegExp)[] = [
  /(?<!\d)0 updates/i,
  /(?<!\d)0 watch items/i,
  "ES Agents monitoring — no active signals",
  "No new reports on this board",
  "Nothing verified yet",
];
/** Copy that asserts the games slate is empty: the game strip's own. */
const GAMES_EMPTY_COPY: readonly (string | RegExp)[] = ["No key games queued", "No live games"];
const EMPTY_COPY = [...BOARD_EMPTY_COPY, ...GAMES_EMPTY_COPY];
const BOARD_LOADING_COPY = ["Loading reports…", "Loading signals…", "Loading the board…", "Loading…"];
const LOADING_COPY = [...BOARD_LOADING_COPY, "Loading games…"];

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

type Feed = "signals" | "situations" | "games";
const EMPTY_BODY: Record<Feed, unknown> = {
  signals: { signals: [] },
  situations: { situations: [] },
  games: { games: [] },
};

function feedOf(url: string): Feed | null {
  if (url.includes("/api/v2/signals")) return "signals";
  if (url.includes("/api/v2/situations")) return "situations";
  if (url.includes("/api/v2/games")) return "games";
  return null;
}

/**
 * Every request to the three feeds waits until the test answers it with
 * `settle(feed, "empty" | "error")`. Requests made after a feed has been
 * settled get that answer at once (the hooks' retries).
 */
function holdFeeds() {
  const waiting: Record<Feed, Array<{ resolve: (r: Response) => void; reject: (e: unknown) => void }>> = {
    signals: [], situations: [], games: [],
  };
  const answer: Partial<Record<Feed, "empty" | "error">> = {};
  const calls: Record<Feed, number> = { signals: 0, situations: 0, games: 0 };
  const reply = (feed: Feed, how: "empty" | "error") =>
    how === "error" ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(jsonResponse(EMPTY_BODY[feed]));

  mockFetch.mockImplementation((input: RequestInfo | URL) => {
    const feed = feedOf(String(input));
    if (!feed) return Promise.resolve(jsonResponse({}));
    calls[feed] += 1;
    const how = answer[feed];
    if (how) return reply(feed, how);
    return new Promise<Response>((resolve, reject) => waiting[feed].push({ resolve, reject }));
  });

  return {
    calls,
    async settle(feed: Feed, how: "empty" | "error") {
      answer[feed] = how;
      const pending = waiting[feed].splice(0);
      await act(async () => {
        for (const p of pending) {
          if (how === "error") p.reject(new TypeError("Failed to fetch"));
          else p.resolve(jsonResponse(EMPTY_BODY[feed]));
        }
      });
    },
  };
}

function renderBoard(Board: () => JSX.Element | null) {
  return render(
    <SignalGateProvider>
      <Board />
    </SignalGateProvider>,
  );
}

const text = () => document.body.textContent ?? "";

function expectNoEmptyCopy(list: readonly (string | RegExp)[] = EMPTY_COPY) {
  const body = text();
  for (const copy of list) {
    if (typeof copy === "string") expect(body).not.toContain(copy);
    else expect(body).not.toMatch(copy);
  }
}

function expectLoadingCopy() {
  const body = text();
  for (const copy of LOADING_COPY) expect(body).toContain(copy);
}

function expectNoLoadingCopy(list: readonly string[] = LOADING_COPY) {
  const body = text();
  for (const copy of list) expect(body).not.toContain(copy);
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

const BOARDS = [
  { name: "NFL", Board: NFLBoard, emptyStatus: /(?<!\d)0 updates/ },
  { name: "CFB", Board: CFBBoard, emptyStatus: /(?<!\d)0 watch items/ },
] as const;

for (const { name, Board, emptyStatus } of BOARDS) {
  describe(`${name} board before its feeds answer`, () => {
    it("shows loading states and none of the empty copy while every feed is in flight", async () => {
      const feeds = holdFeeds();
      renderBoard(Board);
      await waitFor(() => expect(feeds.calls.signals).toBe(1));
      await waitFor(() => expect(feeds.calls.situations).toBe(1));
      expectLoadingCopy();
      expectNoEmptyCopy();
    });

    it("prints the empty copy only once every feed has settled on an empty answer", async () => {
      const feeds = holdFeeds();
      renderBoard(Board);
      await waitFor(() => expect(feeds.calls.situations).toBe(1));

      // Signals answers empty; situations is still out (a cold cache). The
      // board is not settled, so it still claims nothing.
      await feeds.settle("signals", "empty");
      expectNoEmptyCopy();
      expect(text()).toContain("Loading the board…");

      // Games settle empty: the strip may say so; the board still may not.
      await feeds.settle("games", "empty");
      await waitFor(() => expect(text()).not.toContain("Loading games…"));
      expectNoEmptyCopy(BOARD_EMPTY_COPY);
      expect(text()).toContain("Loading the board…");

      await feeds.settle("situations", "empty");
      await waitFor(() => expect(text()).toMatch(emptyStatus));
      expect(text()).toContain("ES Agents monitoring — no active signals");
      expect(text()).toContain("No new reports on this board");
      expectNoLoadingCopy();
    });

    it("stays in its loading state after a failed first request, and settles when the retries run out", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const feeds = holdFeeds();
      renderBoard(Board);
      await waitFor(() => expect(feeds.calls.situations).toBe(1));
      await feeds.settle("games", "empty");
      await feeds.settle("situations", "empty");
      await feeds.settle("signals", "error");

      // A failure says nothing about whether the league is empty.
      expectNoEmptyCopy(BOARD_EMPTY_COPY);
      expect(text()).toContain("Loading reports…");

      // Run out the retries: every one fails.
      for (let attempt = 0; firstLoadRetryDelay(attempt) !== null; attempt += 1) {
        await act(async () => { await vi.advanceTimersByTimeAsync(firstLoadRetryDelay(attempt)! + 50); });
      }
      await waitFor(() => expect(text()).toMatch(emptyStatus));
      expect(text()).toContain("No new reports on this board");
      expectNoLoadingCopy();
    });
  });
}
