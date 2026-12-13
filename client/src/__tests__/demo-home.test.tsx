import { fireEvent, render, screen, within } from "@testing-library/react";
import { Router } from "wouter";
import { describe, expect, it } from "vitest";
import type { DemoHomeResponse, DemoHomeRow } from "@shared/demo-snapshot";
import { DemoHomeView, PURPOSE_LINE } from "../demo/DemoHome";

const row = (over: Partial<DemoHomeRow>): DemoHomeRow => ({
  id: "r1", kind: "x", playerId: "alex-fixture-dal", player: "Alex Fixture", team: "DAL",
  status: "questionable", statusLabel: "Questionable", summary: "Questionable (ankle)",
  sourceId: "x_sample_wire", postedAt: "2026-10-24T14:02:00.000Z", spottedAt: "2026-10-24T14:05:00.000Z",
  link: "https://x.com/sample_wire/status/1", lifecycle: "Reported", statusSourceCount: 1, playerSourceCount: 1,
  source: { id: "x_sample_wire", name: "Sample Wire", handle: "sample_wire", type: "wire" },
  ...over,
});

const data = (over: Partial<DemoHomeResponse> = {}): DemoHomeResponse => ({
  week: 7, windowStart: "2026-10-20T10:00:00Z", windowEnd: "2026-10-27T10:00:00Z", clock: "2026-10-25T15:00:00Z",
  games: [{ id: "g1", home: { code: "DAL", name: "Dallas Cowboys" }, away: { code: "WSH", name: "Washington Commanders" }, kickoff: "2026-10-25T17:00:00Z", statusChangeCount: 2 }],
  latest: [
    row({}),
    row({ id: "e1", kind: "espn", sourceId: "espn", postedAt: null, spottedAt: "2026-10-22T20:12:00.000Z", link: null, lifecycle: null,
      summary: "Out (knee)", status: "out", statusLabel: "Out", playerId: "jordan-sample-wsh", player: "Jordan Sample", team: "WSH",
      source: { id: "espn", name: "ESPN injury list", handle: null, type: "espn_structured" } }),
  ],
  search: { players: [{ id: "alex-fixture-dal", name: "Alex Fixture", team: "DAL" }], teams: [{ code: "DAL", name: "Dallas Cowboys" }] },
  ...over,
});

const renderView = (d: DemoHomeResponse) => render(<Router base="/demo"><DemoHomeView data={d} /></Router>);

describe("demo first screen", () => {
  it("purpose line, the one job, and no speed claim", () => {
    const { container } = renderView(data());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(PURPOSE_LINE);
    expect(screen.getByLabelText("Is my player playing Sunday?")).toBeTruthy();
    expect(screen.getByPlaceholderText("Find a player or team")).toBeTruthy();
    expect(container.textContent).not.toMatch(/\bahead\b|\bfaster\b|\bfirst to\b|\bbefore the wire\b|\bearly\b|minutes? (?:before|ahead)/i);
  });

  it("X row: Reported chip, Posted and Spotted, source with handle and type, link out", () => {
    renderView(data());
    const r = screen.getAllByTestId("demo-status-row")[0];
    expect(within(r).getByTestId("demo-lifecycle").textContent).toBe("Reported");
    expect(within(r).getByTestId("demo-times").textContent).toMatch(/^Posted Sat 10:02 AM ET · Spotted 10:05 AM ET$/);
    expect(within(r).getByText("@sample_wire").closest("a")?.getAttribute("href")).toBe("/demo/sources/x_sample_wire");
    expect(within(r).getByText("Wire")).toBeTruthy();
    expect(within(r).getByText("View post ↗").getAttribute("href")).toBe("https://x.com/sample_wire/status/1");
    expect(within(r).getByText("Alex Fixture").getAttribute("href")).toBe("/demo/players/alex-fixture-dal");
    expect(within(r).getByText("DAL").getAttribute("href")).toBe("/demo/teams/DAL");
  });

  it("ESPN row: Seen only, no Posted, no chip, no link out", () => {
    renderView(data());
    const r = screen.getAllByTestId("demo-status-row")[1];
    expect(within(r).getByTestId("demo-times").textContent).toBe("Seen Thu 4:12 PM ET");
    expect(within(r).queryByTestId("demo-lifecycle")).toBeNull();
    expect(within(r).queryByText(/View/)).toBeNull();
    expect(within(r).getByText("ESPN structured")).toBeTruthy();
  });

  it("two or more sources print \"N sources\", never Corroborated, Verified or Strong", () => {
    const { container } = renderView(data({ latest: [row({ lifecycle: "Sources", statusSourceCount: 3, playerSourceCount: 3 }), row({ id: "o", lifecycle: "Official" })] }));
    const chips = screen.getAllByTestId("demo-lifecycle").map((c) => c.textContent);
    expect(chips).toEqual(["3 sources", "Official"]);
    expect(container.textContent).not.toMatch(/verified|strong|corroborat/i);
  });

  it("single-source rows say 1 source", () => {
    renderView(data());
    expect(within(screen.getAllByTestId("demo-status-row")[0]).getByText("1 source")).toBeTruthy();
  });

  it("game card links to the game page and shows kickoff and change count", () => {
    renderView(data());
    const card = screen.getByTestId("demo-game-card");
    expect(card.getAttribute("href")).toBe("/demo/games/g1");
    expect(card.textContent).toContain("WSH at DAL");
    expect(card.textContent).toContain("Sun 1:00 PM ET");
    expect(card.textContent).toContain("2 status changes");
  });

  it("search finds players and teams and links to their pages", () => {
    renderView(data());
    const input = screen.getByPlaceholderText("Find a player or team");
    fireEvent.change(input, { target: { value: "alex" } });
    const results = screen.getByTestId("demo-search-results");
    expect(within(results).getByText("Alex Fixture").closest("a")?.getAttribute("href")).toBe("/demo/players/alex-fixture-dal");
    fireEvent.change(input, { target: { value: "dallas" } });
    expect(within(screen.getByTestId("demo-search-results")).getByText("Dallas Cowboys").closest("a")?.getAttribute("href")).toBe("/demo/teams/DAL");
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(screen.queryByTestId("demo-search-results")).toBeNull();
  });

  it("modules with no data are not rendered", () => {
    renderView(data({ latest: [], games: [], search: { players: [], teams: [] } }));
    expect(screen.queryByText("Latest status changes")).toBeNull();
    expect(screen.queryByText(/Week 7 games/)).toBeNull();
    expect(screen.queryByPlaceholderText("Find a player or team")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
  });
});
