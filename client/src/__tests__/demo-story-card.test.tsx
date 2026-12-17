/**
 * Story card layout and chips. Invented players and sources only.
 */
import { render, screen, within } from "@testing-library/react";
import { Router } from "wouter";
import { describe, expect, it } from "vitest";
import type { DemoHomeRow } from "@shared/demo-snapshot";
import { buildStoryCard } from "@shared/demo-story";
import { StoryCard } from "../demo/StoryCard";
import { RowList } from "../demo/components";
import fs from "fs";
import path from "path";
import { DEMO_TEAM_COLORS, PANEL_FALLBACK, accentTextFor, contrast, panelInkFails, teamAccent, teamPanelColors } from "../demo/teamTheme";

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
    expect(panel.style.backgroundColor).toBe("rgb(79, 38, 131)"); // #4F2683
    expect(screen.getByTestId("demo-card-status").textContent).toBe("Out");
  });

  const rgbOf = (hex: string) => {
    const h = hex.replace("#", "");
    return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})`;
  };

  it.each(Object.keys(DEMO_TEAM_COLORS))("%s: rendered panel fill is the table's exact primary; its text reaches 4.5:1", (code) => {
    const { unmount } = renderCard([row({ team: code, playerId: `corin-vale-${code.toLowerCase()}` })]);
    const panel = screen.getByTestId("demo-card-panel");
    const primary = DEMO_TEAM_COLORS[code].primary;
    expect(panel.style.backgroundColor).toBe(rgbOf(primary));
    const ink = teamPanelColors(code).ink;
    expect(panel.style.color).toBe(rgbOf(ink));
    expect(contrast(primary, ink)).toBeGreaterThanOrEqual(4.5);
    unmount();
  });

  it("no team's panel fails 4.5:1 (if one ever did, its color would be kept and the team listed here)", () => {
    expect(panelInkFails()).toEqual([]);
  });

  it("panel fill never equals the lightened accent unless the primary already passed as the accent", () => {
    for (const [code, brand] of Object.entries(DEMO_TEAM_COLORS)) {
      const panel = teamPanelColors(code).background;
      const { color, from } = teamAccent(brand);
      if (from !== "primary") {
        expect(panel, code).not.toBe(color.toUpperCase());
        expect(panel, code).not.toBe(accentTextFor(code).toUpperCase());
      } else {
        expect(panel, code).toBe(color.toUpperCase()); // the primary passed on the dark page as it is
      }
    }
  });

  it("panel ink is white, then near-black, then black: the first that reaches 4.5:1", () => {
    expect(teamPanelColors("MIN")).toMatchObject({ background: "#4F2683", ink: "#FFFFFF" });
    expect(teamPanelColors("GB")).toMatchObject({ background: "#203731", ink: "#FFFFFF" });
    expect(teamPanelColors("SEA")).toMatchObject({ background: "#002244", ink: "#FFFFFF" });
    expect(teamPanelColors("CIN")).toMatchObject({ background: "#FB4F14", ink: "#111111" });
    // Chargers powder blue: white 4.3:1, near-black 4.4:1, black 4.9:1. The fill is not darkened.
    expect(teamPanelColors("LAC")).toMatchObject({ background: "#0080C6", ink: "#000000" });
    expect(teamPanelColors("XXX")).toBe(PANEL_FALLBACK);
  });

  it("the stylesheet puts no opacity, filter or overlay on the panel or the scorebug sides", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../demo/demo.css"), "utf8");
    const rules = css.split("\n").filter((l) => /\.demo-(card-panel|card-team|card-player|sb-team|sb-name|sb-code)\b/.test(l) && l.includes("{"));
    expect(rules.length).toBeGreaterThan(0);
    for (const r of rules) expect(r).not.toMatch(/opacity|filter|gradient|mix-blend|background:/);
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

  it("credit line under Who reported it: \"The post credits @handle.\", verbatim; none without a credit", () => {
    const { unmount } = renderCard([row({ credits: ["Fixture_Insider"] })]);
    const who = screen.getByTestId("demo-card-who");
    expect(within(who).getByTestId("demo-card-credit").textContent).toBe("The post credits @Fixture_Insider.");
    unmount();
    renderCard([row({ credits: [] })]);
    expect(screen.queryByTestId("demo-card-credit")).toBeNull();
  });

  it("credit line: none on a row from a snapshot without the field", () => {
    renderCard([rotoOut]);
    expect(screen.queryByTestId("demo-card-credit")).toBeNull();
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

  it.each([
    ["dnp", "Did not practice", "Did not participate"],
    ["full", "Full practice", "Full participant"],
    ["limited", "Limited practice", "Limited participant"],
  ])("display name for %s: pill and timeline show %s as %s; rows elsewhere too", (status, stored, shown) => {
    const before = row({ id: "p0", status: "questionable", statusLabel: "Questionable", summary: "Questionable (knee)", postedAt: "2026-12-08T16:00:00.000Z" });
    const now = row({ id: "p1", status, statusLabel: stored, summary: `${stored} (knee)` });
    const { container, unmount } = renderCard([before, now]);
    expect(screen.getByTestId("demo-card-status").textContent).toBe(shown);
    expect(screen.getAllByTestId("demo-timeline-row").map((r) => r.querySelector(".demo-timeline-status")?.textContent)).toEqual(["Questionable", shown]);
    expect(container.textContent).not.toMatch(/practice/i);
    unmount();
    const list = render(<Router base="/demo"><RowList rows={[now]} /></Router>);
    expect(list.container.querySelector(".demo-status")?.textContent).toBe(`${shown} (knee)`);
    expect(list.container.textContent).not.toContain(stored);
  });

  it("rendered card text has none of the banned words", () => {
    const { container } = renderCard([espnQ, row({}), rotoOut]);
    const text = (container.textContent ?? "").replace(/likely out|expected to play/gi, " ");
    expect(text).not.toMatch(/\b(?:broke|scoop|exclusive|first|expected|likely|should|will|could|boost|impact|verified|strong|corroborat\w*|independent)\b/i);
  });
});
