import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DemoGameView, DemoHomeRow, DemoPlayerView, DemoSourceView, DemoSourcesIndex, DemoTeamView } from "@shared/demo-snapshot";
import DemoApp from "../demo/DemoApp";
import { __clearDemoCache } from "../demo/api";
import { demoPageKind } from "../demo/DemoShell";
import { buildStoryCard, buildStoryCards, pickLeadCard } from "@shared/demo-story";

const meta = { week: 7, windowStart: "2026-10-20T10:00:00Z", windowEnd: "2026-10-27T10:00:00Z", clock: "2026-10-25T15:00:00Z" };
const row = (over: Partial<DemoHomeRow>): DemoHomeRow => ({
  id: "x1", kind: "x", playerId: "jordan-sample-wsh", player: "Jordan Sample", team: "WSH", status: "questionable",
  statusLabel: "Questionable", summary: "Questionable (hamstring)", sourceId: "x_sample_wire",
  postedAt: "2026-10-24T14:02:00.000Z", spottedAt: "2026-10-24T14:05:00.000Z", link: "https://x.com/sample_wire/status/1",
  lifecycle: "Reported", statusSourceCount: 1, playerSourceCount: 1,
  source: { id: "x_sample_wire", name: "Sample Wire", handle: "sample_wire", type: "wire" }, ...over,
});
const espnRow = row({ id: "e1", kind: "espn", sourceId: "espn", postedAt: null, spottedAt: "2026-10-23T19:40:00.000Z", link: null, lifecycle: null,
  source: { id: "espn", name: "ESPN injury list", handle: null, type: "espn_structured" } });
const game = { id: "g1", home: { code: "DAL", name: "Dallas Cowboys" }, away: { code: "WSH", name: "Washington Commanders" }, kickoff: "2026-10-25T17:00:00Z", statusChangeCount: 2 };

const player: DemoPlayerView = { ...meta, player: { id: "jordan-sample-wsh", name: "Jordan Sample", team: { code: "WSH", name: "Washington Commanders" } },
  card: buildStoryCard([row({}), espnRow], meta)!, game, latest: row({}), timeline: [row({}), espnRow], sourceCount: 2 };
/** lead + cards as the server builds them. */
const storyFields = (rows: DemoHomeRow[]) => {
  const cards = buildStoryCards(rows, meta);
  const lead = pickLeadCard(cards);
  return { lead, cards: cards.filter((c) => c !== lead && c.tier < 3) };
};
const team: DemoTeamView = { ...meta, team: { code: "WSH", name: "Washington Commanders" }, game,
  players: [{ playerId: "jordan-sample-wsh", player: "Jordan Sample", team: "WSH", latest: row({}), changeCount: 1 }], rows: [row({})],
  cards: buildStoryCards([row({})], meta) };
/** Two players, one with two rows: two cards, the timeline inside the card, no separate list. */
const twoRows = [
  row({ id: "t1", status: "questionable", statusLabel: "Questionable", postedAt: "2026-10-22T14:00:00.000Z", spottedAt: "2026-10-22T14:03:00.000Z" }),
  row({ id: "t2", status: "out", statusLabel: "Out", summary: "Out (hamstring)", postedAt: "2026-10-24T14:02:00.000Z" }),
  row({ id: "t3", playerId: "rook-ashby-wsh", player: "Rook Ashby", status: "doubtful", statusLabel: "Doubtful", summary: "Doubtful (ankle)" }),
];
const teamTwo: DemoTeamView = { ...team, rows: [twoRows[1], twoRows[2], twoRows[0]],
  players: [{ playerId: "jordan-sample-wsh", player: "Jordan Sample", team: "WSH", latest: twoRows[1], changeCount: 2 },
    { playerId: "rook-ashby-wsh", player: "Rook Ashby", team: "WSH", latest: twoRows[2], changeCount: 1 }],
  cards: buildStoryCards(twoRows, meta) };
const home = { ...meta, games: [game], ...storyFields([row({})]), espnSeen: [], search: { players: [], teams: [] } };
const rotowire = { id: "rss_rotowire_nfl", name: "RotoWire", handle: null, type: "wire" as const };
const rotoRow = row({ id: "r1", kind: "rss", sourceId: rotowire.id, source: rotowire, link: "https://example.com/r1" });
const gameView: DemoGameView = { ...meta, game, sides: [
  { team: { code: "WSH", name: "Washington Commanders" }, players: [{ playerId: "jordan-sample-wsh", player: "Jordan Sample", team: "WSH", latest: rotoRow, changeCount: 1 }], rows: [rotoRow], cards: buildStoryCards([rotoRow], meta) },
  { team: { code: "DAL", name: "Dallas Cowboys" }, players: [], rows: [], cards: [] },
] };
const sourceView: DemoSourceView = { ...meta, source: { ...rotowire, storyCount: 1 }, rows: [rotoRow] };
const sourcesIndex: DemoSourcesIndex = { ...meta, sources: [
  { ...rotowire, storyCount: 1 },
  { id: "x_sample_wire", name: "Sample Wire", handle: "sample_wire", type: "wire", storyCount: 1 },
  { id: "rss_ap_nfl", name: "AP Pro Football", handle: null, type: "wire", storyCount: 1 },
] };

const responses: Record<string, unknown> = {
  "/api/demo/home": home,
  "/api/demo/players/jordan-sample-wsh": player,
  "/api/demo/teams/WSH": team,
  "/api/demo/games/g1": gameView,
  "/api/demo/sources/rss_rotowire_nfl": sourceView,
  "/api/demo/sources": sourcesIndex,
};

let calls: Array<{ url: string; method: string }> = [];
beforeEach(() => {
  __clearDemoCache();
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET" });
    const body = responses[url];
    return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response("{}", { status: 404 });
  }));
  (window as any).plausible = vi.fn();
});
afterEach(() => { vi.unstubAllGlobals(); delete (window as any).plausible; document.head.querySelectorAll('meta[data-demo]').forEach((m) => m.remove()); });

const renderAt = (path: string) => {
  const { hook } = memoryLocation({ path });
  return render(<Router hook={hook}><DemoApp /></Router>);
};

describe("demo pages", () => {
  it("player page: the full story card, then every report this week with full meta", async () => {
    renderAt("/demo/players/jordan-sample-wsh");
    const answer = await screen.findByTestId("demo-answer");
    const card = within(answer).getByTestId("demo-story-card");
    expect(within(card).getByTestId("demo-card-headline").textContent).toBe("Commanders' Jordan Sample questionable");
    expect(within(card).getByTestId("demo-card-description").textContent).toBe(
      "Seen on ESPN's injury list Friday at 3:40 PM ET: Washington's Sample, Questionable (hamstring)."
      + " Same status from @sample_wire (posted Saturday at 10:02 AM ET).");
    expect(within(card).getByTestId("demo-card-chip").textContent).toBe("2 sources");
    expect(within(card).getByTestId("demo-card-who").textContent).toContain("ESPN injury list · ESPN structured · Seen Fri 3:40 PM ET");
    expect(within(within(card).getByTestId("demo-card-who")).queryByTestId("demo-card-original")).toBeNull(); // ESPN rows have no link
    expect(within(within(card).getByTestId("demo-card-also")).getByTestId("demo-card-original").textContent).toBe("Read the original at @sample_wire ↗");
    expect(within(card).getAllByTestId("demo-timeline-row").map((r) => r.textContent))
      .toEqual(["Seen Fri 3:40 PM ETESPN injury listQuestionable", "Posted Sat 10:02 AM ET@sample_wireQuestionableReported"]);
    expect(within(card).getByTestId("demo-card-also").textContent).toContain("@sample_wire · National reporter · Posted Sat 10:02 AM ET · Spotted 10:05 AM ET");
    expect(within(card).queryByText(/'s page$/)).toBeNull(); // no link to itself
    expect(document.querySelector(".demo-kicker a")?.getAttribute("href")).toBe("/demo/teams/WSH");
    expect(screen.getByText(/WSH at DAL/).getAttribute("href")).toBe("/demo/games/g1");
    const rows = screen.getAllByTestId("demo-status-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByTestId("demo-meta").textContent)
      .toBe("@sample_wire · National reporter · Posted Sat 10:02 AM ET · Spotted 10:05 AM ET · View post ↗");
    expect(within(rows[1]).getByTestId("demo-meta").textContent).toBe("ESPN injury list · Seen Fri 3:40 PM ET");
  });

  it("RotoWire is a News site, never Wire, on game, source and sources pages", async () => {
    const game = renderAt("/demo/games/g1");
    await screen.findAllByTestId("demo-story-card");
    expect(game.container.textContent).toContain("RotoWire · News site");
    expect(game.container.textContent).not.toMatch(/\bWire\b/);
    game.unmount();

    const src = renderAt("/demo/sources/rss_rotowire_nfl");
    await screen.findAllByTestId("demo-status-row");
    expect(src.container.querySelector(".demo-kicker")?.textContent).toBe("News site");
    expect(src.container.textContent).not.toMatch(/\bWire\b/);
    src.unmount();

    renderAt("/demo/sources");
    await screen.findByText("RotoWire");
    const labels = [...document.querySelectorAll(".demo-row")].map((r) => r.textContent ?? "");
    expect(labels.find((t) => t.includes("RotoWire"))).toContain("News site");
    expect(labels.find((t) => t.includes("@sample_wire"))).toContain("National reporter");
    expect(labels.find((t) => t.includes("AP Pro Football"))).toContain("Wire"); // a real wire service keeps it
  });

  it("sources page: source type and count are separated, never run together", async () => {
    renderAt("/demo/sources");
    await screen.findByText("RotoWire");
    const metas = [...document.querySelectorAll(".demo-row .demo-meta")].map((m) => m.textContent);
    expect(metas).toEqual(["News site · 1 status change", "National reporter · 1 status change", "Wire · 1 status change"]);
    for (const m of metas) expect(m).not.toMatch(/[a-z]\d/i);
  });

  it("teams, games and source detail pages: no label runs into a number", async () => {
    const src = renderAt("/demo/sources/rss_rotowire_nfl");
    await screen.findAllByTestId("demo-status-row");
    expect(src.container.querySelector(".demo-pagehead .demo-sub")?.textContent).toBe("1 status change in Week 7");
    src.unmount();

    const g = renderAt("/demo/games/g1");
    await screen.findAllByTestId("demo-story-card");
    expect(g.container.querySelector(".demo-sb-count")?.textContent).toBe("2 status changes by Sun, Oct 25, 11:00 AM ET");
    g.unmount();
  });

  it("new statuses (Likely out, Out for season) print their own label and headline; chips unchanged, never Official", async () => {
    const saved = responses["/api/demo/home"];
    responses["/api/demo/home"] = { ...home, ...storyFields([
      row({ id: "x7", status: "likely_out", statusLabel: "Likely out", summary: "Likely out (ankle)" }),
      row({ id: "x8", playerId: "rook-ashby-wsh", player: "Rook Ashby", status: "out_season", statusLabel: "Out for season", summary: "Out for season (knee)",
        postedAt: "2026-10-24T13:00:00.000Z" }),
    ]) };
    try {
      renderAt("/demo");
      const cards = await screen.findAllByTestId("demo-story-card");
      expect(cards.map((c) => within(c).getByTestId("demo-card-status").textContent)).toEqual(["Likely out", "Out for season"]);
      expect(cards.map((c) => within(c).getByTestId("demo-card-headline").textContent))
        .toEqual(["Commanders' Jordan Sample likely out", "Commanders' Rook Ashby out for season"]);
      for (const c of cards) {
        expect(within(c).getByTestId("demo-card-chip").textContent).toBe("Reported");
        expect(c.textContent).not.toMatch(/Official|Verified|Strong|Corroborated/);
      }
    } finally {
      responses["/api/demo/home"] = saved;
    }
  });

  it("banner says Week 14 with its real dates when the snapshot is Week 14", async () => {
    const week14 = { week: 14, windowStart: "2026-12-08T11:00:00Z", windowEnd: "2026-12-15T11:00:00Z", clock: "2026-12-13T16:00:00Z" };
    const saved = responses["/api/demo/home"];
    responses["/api/demo/home"] = { ...home, ...week14 };
    try {
      renderAt("/demo");
      await waitFor(() => expect(screen.getByTestId("demo-banner").textContent).toBe("Replay: real NFL news from Week 14 (Dec 8–14, 2026). Not live."));
      expect(screen.getByText("Showing the week as of Sun, Dec 13, 11:00 AM ET.")).toBeTruthy();
    } finally {
      responses["/api/demo/home"] = saved;
    }
  });

  it("banner on every page; noindex meta while mounted; no write requests", async () => {
    renderAt("/demo/teams/WSH");
    await screen.findAllByTestId("demo-story-card");
    await waitFor(() => expect(screen.getByTestId("demo-banner").textContent).toBe("Replay: real NFL news from Week 7 (Oct 20–26, 2026). Not live."));
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex, nofollow, noarchive");
    expect(calls.every((c) => c.method === "GET" && c.url.startsWith("/api/demo/"))).toBe(true);
  });

  it("team page: one story card per player with the full timeline inside; no Current statuses / Recent changes lists", async () => {
    const saved = responses["/api/demo/teams/WSH"];
    responses["/api/demo/teams/WSH"] = teamTwo;
    try {
      const { container } = renderAt("/demo/teams/WSH");
      const cards = await screen.findAllByTestId("demo-story-card");
      expect(cards.map((c) => c.dataset.player)).toEqual(["jordan-sample-wsh", "rook-ashby-wsh"]);
      expect(within(cards[0]).getAllByTestId("demo-timeline-row").map((r) => r.querySelector(".demo-timeline-status")?.textContent)).toEqual(["Questionable", "Out"]);
      expect(within(cards[1]).getAllByTestId("demo-timeline-row")).toHaveLength(1);
      expect(screen.queryByText("Current statuses")).toBeNull();
      expect(screen.queryByText("Recent changes")).toBeNull();
      expect(screen.queryAllByTestId("demo-status-row")).toHaveLength(0); // no separate list repeating the players
      expect(container.querySelectorAll('[data-player="jordan-sample-wsh"]')).toHaveLength(1);
      expect(screen.getByText("This week's game")).toBeTruthy();
    } finally {
      responses["/api/demo/teams/WSH"] = saved;
    }
  });

  it("Was this clear? sends a Plausible event with demo=true and the page kind, not the id", async () => {
    renderAt("/demo/players/jordan-sample-wsh");
    await screen.findByTestId("demo-answer");
    fireEvent.click(within(screen.getByTestId("demo-clear")).getByText("No"));
    expect((window as any).plausible).toHaveBeenCalledWith("demo_clear", { props: { answer: "no", page: "player", demo: "true" } });
    expect(screen.getByTestId("demo-clear").textContent).toContain("Thanks");
  });

  it("an id not in the replay says so, with a way home", async () => {
    renderAt("/demo/players/nobody");
    expect(await screen.findByText(/not part of this replay week/)).toBeTruthy();
  });

  it("about page: three plain sentences, link home, no speed claim", async () => {
    const { container } = renderAt("/demo/about");
    await screen.findByText(/This is a replay of real stored news from Week 7/);
    expect(screen.getByText("Back to Home").getAttribute("href")).toBe("/demo/");
    expect(container.textContent).not.toMatch(/verified|strong|corroborat|\bahead\b|faster|first to|\bearly\b/i);
    expect(container.textContent).not.toMatch(/how reliable|reliability score|trustworth/i);
  });

  it("page kinds for analytics", () => {
    expect(demoPageKind("/")).toBe("home");
    expect(demoPageKind("/players/x-y")).toBe("player");
    expect(demoPageKind("/games")).toBe("games");
    expect(demoPageKind("/sources/x_a")).toBe("source");
    expect(demoPageKind("/about")).toBe("about");
  });
});
