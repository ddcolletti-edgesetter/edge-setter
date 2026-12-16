/**
 * Story card layout and chips. Invented players and sources only.
 */
import { render, screen, within } from "@testing-library/react";
import { Router } from "wouter";
import { describe, expect, it } from "vitest";
import type { DemoHomeRow } from "@shared/demo-snapshot";
import { buildStoryCard } from "@shared/demo-story";
import { StoryCard } from "../demo/StoryCard";
import { DEMO_TEAM_COLORS, contrast, teamPanelColors, PANEL_FALLBACK } from "../demo/teamTheme";

const WIN = { windowStart: "2026-12-08T11:00:00Z", windowEnd: "2026-12-15T11:00:00Z" };
const WIRE = { id: "x_sample_wire", name: "Sample Wire", handle: "sample_wire", type: "wire" as const };
const ROTO = { id: "rss_rotowire_nfl", name: "RotoWire", handle: null, type: "wire" as const };
const ESPN = { id: "espn", name: "ESPN injury list", handle: null, type: "espn_structured" as const };

const row = (over: Partial<DemoHomeRow>): DemoHomeRow => ({
  id: "x1", kind: "x", playerId: "corin-vale-min", player: "Corin Vale", team: "MIN",
  status: "out", statusLabel: "Out", summary: "Out (knee)", sourceId: WIRE.id, source: WIRE,
  postedAt: "2026-12-09T16:20:00.000Z", spottedAt: "2026-12-09T16:24:00.000Z", link: "https://x.com/sample_wire/status/1",
  lifecycle: "Reported", statusSourceCount: 1, playerSourceCount: 1, ...over,
});
const espnQ = row({ id: "e1", kind: "espn", sourceId: "espn", source: ESPN, status: "questionable", statusLabel: "Questionable",
  summary: "Questionable (knee)", postedAt: null, spottedAt: "2026-12-08T21:00:00.000Z", link: null, lifecycle: null });
const rotoOut = row({ id: "r1", kind: "rss", sourceId: ROTO.id, source: ROTO, postedAt: "2026-12-09T18:00:00.000Z",
  spottedAt: "2026-12-09T18:03:00.000Z", link: "https://example.com/roto/1", lifecycle: "Sources", statusSourceCount: 2, playerSourceCount: 3 });

const renderCard = (rows: DemoHomeRow[], lead = false) =>
  render(<Router base="/demo"><StoryCard card={buildStoryCard(rows, WIN)!} lead={lead} /></Router>);

describe("story card layout", () => {
  it("top to bottom: team panel, headline, description, divider, Who reported it, Status timeline, Also reported by", () => {
    const { container } = renderCard([espnQ, row({}), rotoOut]);
    const parts = [...container.querySelectorAll(
      ".demo-card-panel, .demo-card-headline, .demo-card-desc, .demo-card-divider, [data-testid=demo-card-who], [data-testid=demo-card-timeline], [data-testid=demo-card-also]",
    )].map((e) => (e as HTMLElement).dataset.testid ?? e.className);
    expect(parts).toEqual(["demo-card-panel", "demo-card-headline", "demo-card-description", "demo-card-divider", "demo-card-who", "demo-card-timeline", "demo-card-also"]);
    expect([...container.querySelectorAll(".demo-card-part h4")].map((h) => h.textContent))
      .toEqual(["Who reported it", "Status timeline", "Also reported by"]);
    expect(container.textContent).not.toMatch(/context|coming soon|placeholder/i);
  });

  it("panel: player, team and status pill on the team color; no logo, photo or helmet", () => {
    renderCard([row({})]);
    const panel = screen.getByTestId("demo-card-panel");
    expect(panel.textContent).toBe("Minnesota VikingsCorin ValeOut");
    expect(panel.querySelectorAll("img, svg, picture, video, canvas")).toHaveLength(0);
    const style = screen.getByTestId("demo-story-card").getAttribute("style") ?? "";
    expect(style).toContain(`--card-panel: ${DEMO_TEAM_COLORS.MIN.primary.toUpperCase()}`);
    expect(screen.getByTestId("demo-card-status").textContent).toBe("Out");
  });

  it("panel text reaches 4.5:1 on every team's color; unknown team gets the plain surface", () => {
    for (const code of Object.keys(DEMO_TEAM_COLORS)) {
      const c = teamPanelColors(code);
      expect(contrast(c.background, c.ink), code).toBeGreaterThanOrEqual(4.5);
    }
    // the pill (#050505 fill, #F3F4F6 text) sits on the panel: its own contrast is fixed
    expect(contrast("#050505", "#F3F4F6")).toBeGreaterThanOrEqual(4.5);
    // only a fill that fails both text colors is changed: the Chargers' blue is darkened, hue kept
    expect(teamPanelColors("MIN").background).toBe(DEMO_TEAM_COLORS.MIN.primary.toUpperCase());
    expect(teamPanelColors("LAC").background).not.toBe(DEMO_TEAM_COLORS.LAC.primary.toUpperCase());
    expect(teamPanelColors("XXX")).toBe(PANEL_FALLBACK);
  });

  it("Who reported it: source, type, posted and spotted times, and the original link", () => {
    renderCard([rotoOut]);
    const who = screen.getByTestId("demo-card-who");
    expect(who.querySelector(".demo-meta")?.textContent).toBe("RotoWire · News site · Posted Wed 1:00 PM ET · Spotted 1:03 PM ET");
    const link = within(who).getByTestId("demo-card-original");
    expect(link.textContent).toBe("Read the original at RotoWire ↗");
    expect(link.getAttribute("href")).toBe("https://example.com/roto/1");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    expect(within(who).getByText("RotoWire").getAttribute("href")).toBe("/demo/sources/rss_rotowire_nfl");
    expect(who.textContent).not.toContain("Earliest report"); // one source: nothing to compare
  });

  it("ESPN primary: Seen only, no link out, never Posted", () => {
    renderCard([espnQ]);
    const who = screen.getByTestId("demo-card-who");
    expect(who.querySelector(".demo-meta")?.textContent).toBe("ESPN injury list · ESPN structured · Seen Tue 4:00 PM ET");
    expect(within(who).queryByTestId("demo-card-original")).toBeNull();
    // "Who reported it" is the section label; the row itself never says Posted or reported.
    expect(screen.getByTestId("demo-card-description").textContent).not.toMatch(/Posted|reported/i);
    expect(screen.getByTestId("demo-card-timeline").textContent).not.toMatch(/Posted|reported/i);
    expect(who.querySelector(".demo-meta")?.textContent).not.toMatch(/Posted/);
    expect(screen.queryByTestId("demo-card-chip")).toBeNull();
    expect(screen.queryByTestId("demo-card-also")).toBeNull();
  });

  it("Status timeline: every row oldest first; ESPN \"Seen\", X/RSS \"Posted\"; each row's own chip; ESPN alone has none", () => {
    renderCard([rotoOut, espnQ, row({})]);
    const rows = screen.getAllByTestId("demo-timeline-row");
    expect(rows.map((r) => r.querySelector(".demo-times")?.textContent)).toEqual(["Seen Tue 4:00 PM ET", "Posted Wed 11:20 AM ET", "Posted Wed 1:00 PM ET"]);
    expect(rows.map((r) => r.querySelector(".demo-timeline-src")?.textContent)).toEqual(["ESPN injury list", "@sample_wire", "RotoWire"]);
    expect(rows.map((r) => r.querySelector(".demo-timeline-status")?.textContent)).toEqual(["Questionable", "Out", "Out"]);
    expect(rows.map((r) => r.querySelector("[data-testid=demo-lifecycle]")?.textContent ?? null)).toEqual([null, "Reported", "2 sources"]);
  });

  it("Also reported by: other sources of the current status, by name; primary marked as the earliest report we have", () => {
    renderCard([espnQ, row({}), rotoOut]);
    const also = screen.getByTestId("demo-card-also");
    expect(also.querySelectorAll("li")).toHaveLength(1);
    expect(also.querySelector("li")?.textContent).toBe("RotoWire · News site · Posted Wed 1:00 PM ET · Spotted 1:03 PM ET · Read the original at RotoWire ↗");
    expect(screen.getByTestId("demo-card-who").textContent).toContain("Earliest report we have of this status.");
    expect(screen.getByTestId("demo-card-chip").textContent).toBe("2 sources");
  });

  it("card chip: one source is Reported, never \"1 sources\" or a strength word", () => {
    const { container } = renderCard([row({})]);
    expect(screen.getByTestId("demo-card-chip").textContent).toBe("Reported");
    expect(container.textContent).not.toMatch(/1 sources|verified|strong|corroborat/i);
  });

  it("lead card: larger variant with an h2 headline; grid cards use h3 and link to the player page", () => {
    const lead = renderCard([row({})], true);
    expect(screen.getByTestId("demo-story-card").className).toContain("demo-card-lead");
    expect(screen.getByTestId("demo-card-headline").tagName).toBe("H2");
    lead.unmount();
    renderCard([row({})]);
    expect(screen.getByTestId("demo-card-headline").tagName).toBe("H3");
    expect(screen.getByText("Corin Vale's page").getAttribute("href")).toBe("/demo/players/corin-vale-min");
  });

  it("rendered card text has none of the banned words", () => {
    const { container } = renderCard([espnQ, row({}), rotoOut]);
    const text = (container.textContent ?? "").replace(/likely out|expected to play/gi, " ");
    expect(text).not.toMatch(/\b(?:broke|scoop|exclusive|first|expected|likely|should|will|could|boost|impact|verified|strong|corroborat\w*|independent)\b/i);
  });
});
