import { fireEvent, render, screen, within } from "@testing-library/react";
import { Router } from "wouter";
import { describe, expect, it } from "vitest";
import type { DemoHomeResponse, DemoHomeRow } from "@shared/demo-snapshot";
import { buildStoryCards, pickLeadCard } from "@shared/demo-story";
import { DemoHomeView, PURPOSE_LINE, teamOptionLabel } from "../demo/DemoHome";
import { RowList } from "../demo/components";

const row = (over: Partial<DemoHomeRow>): DemoHomeRow => ({
  id: "r1", kind: "x", playerId: "alex-fixture-dal", player: "Alex Fixture", team: "DAL",
  status: "questionable", statusLabel: "Questionable", summary: "Questionable (ankle)",
  sourceId: "x_sample_wire", postedAt: "2026-10-24T14:02:00.000Z", spottedAt: "2026-10-24T14:05:00.000Z",
  link: "https://x.com/sample_wire/status/1", lifecycle: "Reported", statusSourceCount: 1, playerSourceCount: 1,
  source: { id: "x_sample_wire", name: "Sample Wire", handle: "sample_wire", type: "wire" },
  ...over,
});

const WIN = { windowStart: "2026-10-20T10:00:00Z", windowEnd: "2026-10-27T10:00:00Z" };
/** lead + cards the way the server builds them, from rows. */
const storyFields = (rows: DemoHomeRow[]) => {
  const cards = buildStoryCards(rows, WIN);
  const lead = pickLeadCard(cards);
  return { lead, cards: cards.filter((c) => c !== lead && c.tier < 3) };
};

const data = (over: Partial<DemoHomeResponse> = {}): DemoHomeResponse => ({
  week: 7, windowStart: "2026-10-20T10:00:00Z", windowEnd: "2026-10-27T10:00:00Z", clock: "2026-10-25T15:00:00Z",
  games: [{ id: "g1", home: { code: "DAL", name: "Dallas Cowboys" }, away: { code: "WSH", name: "Washington Commanders" }, kickoff: "2026-10-25T17:00:00Z", statusChangeCount: 2 }],
  ...storyFields([row({})]),
  espnSeen: [
    row({ id: "e1", kind: "espn", sourceId: "espn", postedAt: null, spottedAt: "2026-10-22T20:12:00.000Z", link: null, lifecycle: null,
      summary: "Out (knee)", status: "out", statusLabel: "Out", playerId: "jordan-sample-wsh", player: "Jordan Sample", team: "WSH",
      source: { id: "espn", name: "ESPN injury list", handle: null, type: "espn_structured" } }),
  ],
  search: { players: [{ id: "alex-fixture-dal", name: "Alex Fixture", team: "DAL" }], teams: [{ code: "DAL", name: "Dallas Cowboys" }] },
  teamsWithChanges: ["DAL", "WSH"],
  ...over,
});

const renderView = (d: DemoHomeResponse) => render(<Router base="/demo"><DemoHomeView data={d} /></Router>);

describe("demo first screen", () => {
  it("purpose line names the source type, never a reliability claim (the demo has no reliability score)", () => {
    const { container } = renderView(data());
    expect(PURPOSE_LINE).toBe("NFL news with who reported it, when, and what kind of source it is.");
    expect(container.textContent).not.toMatch(/reliab|how reliable|trustworth|credib/i);
  });

  it("team picker: teams with no rows in the snapshot say so; teams with rows do not", () => {
    renderView(data({ teamsWithChanges: ["DAL", "WSH"] }));
    const options = [...(screen.getByTestId("demo-team-select") as HTMLSelectElement).options];
    const text = (code: string) => options.find((o) => o.value === code)?.textContent;
    expect(options).toHaveLength(33);
    expect(text("")).toBe("League view (all teams)");
    expect(text("DAL")).toBe("Dallas Cowboys");
    expect(text("WSH")).toBe("Washington Commanders");
    expect(text("BUF")).toBe("Buffalo Bills (no changes this week)");
    expect(options.filter((o) => o.textContent?.endsWith("(no changes this week)"))).toHaveLength(30);
  });

  it("team picker labels follow the snapshot, not a fixed list", () => {
    renderView(data({ teamsWithChanges: ["BUF"] }));
    const byCode = (code: string) => [...(screen.getByTestId("demo-team-select") as HTMLSelectElement).options].find((o) => o.value === code)?.textContent;
    expect(byCode("BUF")).toBe("Buffalo Bills");
    expect(byCode("DAL")).toBe("Dallas Cowboys (no changes this week)");
  });

  it("team picker: without the list from the server, no team is labelled (never guessed)", () => {
    renderView(data({ teamsWithChanges: undefined as unknown as string[] }));
    const options = [...(screen.getByTestId("demo-team-select") as HTMLSelectElement).options];
    expect(options.some((o) => o.textContent?.includes("no changes"))).toBe(false);
    expect(teamOptionLabel("Buffalo Bills", "BUF", null)).toBe("Buffalo Bills");
  });

  it("purpose line, the one job, and no speed claim", () => {
    const { container } = renderView(data());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(PURPOSE_LINE);
    expect(screen.getByLabelText("Is my player playing Sunday?")).toBeTruthy();
    expect(screen.getByPlaceholderText("Find a player or team")).toBeTruthy();
    expect(container.textContent).not.toMatch(/\bahead\b|\bfaster\b|\bfirst to\b|\bbefore the wire\b|\bearly\b|minutes? (?:before|ahead)/i);
  });

  const renderRows = (rows: DemoHomeRow[]) => render(<Router base="/demo"><RowList rows={rows} /></Router>);

  it("X row (team pages, full timeline): Reported chip, one meta line with source, type, Posted and Spotted, link out", () => {
    renderRows([row({})]);
    const r = screen.getAllByTestId("demo-status-row")[0];
    expect(within(r).getByTestId("demo-lifecycle").textContent).toBe("Reported");
    expect(within(r).getByTestId("demo-times").textContent).toBe("Posted Sat 10:02 AM ET · Spotted 10:05 AM ET");
    expect(within(r).getByTestId("demo-meta").textContent)
      .toBe("@sample_wire · National reporter · Posted Sat 10:02 AM ET · Spotted 10:05 AM ET · View post ↗");
    expect(within(r).getByText("@sample_wire").closest("a")?.getAttribute("href")).toBe("/demo/sources/x_sample_wire");
    expect(within(r).queryByText("Wire")).toBeNull();
    expect(within(r).getByText("View post ↗").getAttribute("href")).toBe("https://x.com/sample_wire/status/1");
    expect(within(r).getByText("Alex Fixture").getAttribute("href")).toBe("/demo/players/alex-fixture-dal");
    expect(within(r).getByText("DAL").getAttribute("href")).toBe("/demo/teams/DAL");
  });

  it("ESPN row: one short line, source name once, Seen only, no chip, no count, no link out", () => {
    renderView(data());
    const r = within(screen.getByTestId("demo-espn-seen")).getAllByTestId("demo-status-row")[0];
    expect(within(r).getByTestId("demo-meta").textContent).toBe("ESPN injury list · Seen Thu 4:12 PM ET");
    expect(within(r).queryByTestId("demo-lifecycle")).toBeNull();
    expect(r.textContent).not.toMatch(/Posted|ESPN structured|1 source|View/);
  });

  it("two or more sources print \"N sources\", never Corroborated, Verified or Strong", () => {
    const { container } = renderRows([row({ lifecycle: "Sources", statusSourceCount: 3, playerSourceCount: 3 }), row({ id: "o", lifecycle: "Official" })]);
    const chips = screen.getAllByTestId("demo-lifecycle").map((c) => c.textContent);
    expect(chips).toEqual(["3 sources", "Official"]);
    expect(container.textContent).not.toMatch(/verified|strong|corroborat/i);
  });

  it("\"N sources\" shows once, and only for 2 or more", () => {
    renderRows([
      row({ id: "a", statusSourceCount: 1 }),
      row({ id: "b", lifecycle: "Sources", statusSourceCount: 2 }),
      row({ id: "c", lifecycle: "Official", statusSourceCount: 3 }),
    ]);
    const [a, b, c] = screen.getAllByTestId("demo-status-row");
    expect(a.textContent).not.toMatch(/\bsources?\b/);
    expect(b.textContent?.match(/2 sources/g)).toHaveLength(1); // the chip, not the meta line again
    expect(within(c).getByTestId("demo-meta").textContent).toContain("· 3 sources");
  });

  it("X/RSS with no posted time says Spotted only, never \"posted time unknown\"", () => {
    renderRows([row({ kind: "rss", postedAt: null, source: { id: "rss_rotowire_nfl", name: "RotoWire", handle: null, type: "wire" }, sourceId: "rss_rotowire_nfl" })]);
    expect(screen.getByTestId("demo-meta").textContent).toBe("RotoWire · News site · Spotted Sat 10:05 AM ET · View article ↗");
  });

  it("feed: story cards first, ESPN-only players as compact rows in their own list under them", () => {
    const { container } = renderView(data());
    const headings = [...container.querySelectorAll("#demo-latest, #demo-espn-seen")].map((h) => h.textContent);
    expect(headings).toEqual(["Latest status changes", "Also seen on ESPN's injury list"]);
    expect(screen.getAllByTestId("demo-story-card")).toHaveLength(1);
    const compact = screen.getAllByTestId("demo-status-row");
    expect(compact.map((r) => within(r).getByTestId("demo-meta").textContent?.split(" · ")[0])).toEqual(["ESPN injury list"]);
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
    renderView(data({ lead: null, cards: [], espnSeen: [], games: [], search: { players: [], teams: [] } }));
    expect(screen.queryByText("Latest status changes")).toBeNull();
    expect(screen.queryByText(/Week 7 games/)).toBeNull();
    expect(screen.queryByPlaceholderText("Find a player or team")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
  });
});
