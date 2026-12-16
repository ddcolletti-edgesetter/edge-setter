import fs from "fs";
import path from "path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NFL_TEAM_NAMES, type DemoHomeRow, type DemoTeamView } from "@shared/demo-snapshot";
import { buildStoryCard } from "@shared/demo-story";
import DemoApp from "../demo/DemoApp";
import { __clearDemoCache } from "../demo/api";
import {
  DEFAULT_ACCENT, DEMO_BG, DEMO_TEAM_COLORS, MIN_CONTRAST, NEUTRAL_MAX_SATURATION, TEAM_STORAGE_KEY, accentFor, contrast, isNeutral, readTeamPick,
  saturation, teamAccent, writeTeamPick, accentTextFor, DEMO_SURFACE_MAX,
} from "../demo/teamTheme";

describe("team colors: contrast on the dark base", () => {
  it("the table has exactly the 32 teams the demo knows", () => {
    expect(Object.keys(DEMO_TEAM_COLORS).sort()).toEqual(Object.keys(NFL_TEAM_NAMES).sort());
    for (const b of Object.values(DEMO_TEAM_COLORS)) {
      expect(b.primary).toMatch(/^#[0-9A-F]{6}$/i);
      expect(b.secondary).toMatch(/^#[0-9A-F]{6}$/i);
    }
  });

  it.each(Object.keys(NFL_TEAM_NAMES))("%s accent reaches 4.5:1 on #050505 and is not white, silver or gray", (code) => {
    const brand = DEMO_TEAM_COLORS[code];
    const { color, from } = teamAccent(brand);
    expect(contrast(color, DEMO_BG)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(saturation(color)).toBeGreaterThanOrEqual(NEUTRAL_MAX_SATURATION);
    // the rule: a hued primary that passes, else a hued secondary that passes, else lightened, else (no hue at all) default
    const ok = (c: string) => !isNeutral(c) && contrast(c, DEMO_BG) >= MIN_CONTRAST;
    const anyHue = !isNeutral(brand.primary) || !isNeutral(brand.secondary);
    expect(from).toBe(ok(brand.primary) ? "primary" : ok(brand.secondary) ? "secondary" : anyHue ? "lightened" : "default");
  });

  it.each([null, ...Object.keys(NFL_TEAM_NAMES)])("%s accent as text reaches 4.5:1 on the lightest card surface too, same hue family", (code) => {
    const text = accentTextFor(code);
    expect(contrast(text, DEMO_SURFACE_MAX)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(contrast(text, DEMO_BG)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(isNeutral(text)).toBe(false);
  });

  it("a neutral that passes is never used: the hued primary is lightened instead", () => {
    // Jets: green fails, white passes → lightened green, not white
    const jets = teamAccent(DEMO_TEAM_COLORS.NYJ);
    expect(jets.from).toBe("lightened");
    expect(isNeutral(jets.color)).toBe(false);
    expect(jets.color).not.toBe("#FFFFFF");
    // Colts: navy fails, silver passes → lightened navy
    expect(teamAccent(DEMO_TEAM_COLORS.IND).from).toBe("lightened");
    // Raiders: black and silver, no hue at all → the demo's default gold
    expect(teamAccent(DEMO_TEAM_COLORS.LV)).toEqual({ color: DEFAULT_ACCENT, from: "default" });
  });

  it("the default gold passes too", () => {
    expect(contrast(DEFAULT_ACCENT, DEMO_BG)).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });
});

describe("team pick storage", () => {
  afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

  it("round-trips a valid code and ignores junk", () => {
    writeTeamPick("GB");
    expect(localStorage.getItem(TEAM_STORAGE_KEY)).toBe("GB");
    expect(readTeamPick()).toBe("GB");
    localStorage.setItem(TEAM_STORAGE_KEY, "FLA");
    expect(readTeamPick()).toBeNull();
    writeTeamPick(null);
    expect(localStorage.getItem(TEAM_STORAGE_KEY)).toBeNull();
  });

  it("storage that throws is no pick, never a crash", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    expect(readTeamPick()).toBeNull();
    expect(() => writeTeamPick("GB")).not.toThrow();
  });
});

/* ── in the app ─────────────────────────────────────────────────────────── */

const meta = { week: 7, windowStart: "2026-10-20T10:00:00Z", windowEnd: "2026-10-27T10:00:00Z", clock: "2026-10-25T15:00:00Z" };
const row = (over: Partial<DemoHomeRow>): DemoHomeRow => ({
  id: "x1", kind: "x", playerId: "jordan-sample-gb", player: "Jordan Sample", team: "GB", status: "questionable",
  statusLabel: "Questionable", summary: "Questionable (hamstring)", sourceId: "x_a",
  postedAt: "2026-10-24T14:02:00.000Z", spottedAt: "2026-10-24T14:05:00.000Z", link: "https://x.com/a/status/1",
  lifecycle: "Reported", statusSourceCount: 1, playerSourceCount: 1,
  source: { id: "x_a", name: "A", handle: "a", type: "wire" }, ...over,
});
const leagueRow = row({ id: "l1", playerId: "casey-mock-dal", player: "Casey Mock", team: "DAL", lifecycle: "Official" });
const home = { ...meta, games: [], lead: buildStoryCard([leagueRow], meta), cards: [], espnSeen: [], search: { players: [], teams: [] } };
const gbView: DemoTeamView = { ...meta, team: { code: "GB", name: "Green Bay Packers" }, game: null,
  players: [{ playerId: "jordan-sample-gb", player: "Jordan Sample", team: "GB", latest: row({}), changeCount: 1 }], rows: [row({})],
  cards: buildStoryCard([row({})], meta) ? [buildStoryCard([row({})], meta)!] : [] };
const seaView: DemoTeamView = { ...meta, team: { code: "SEA", name: "Seattle Seahawks" }, game: null, players: [], rows: [], cards: [] };
const responses: Record<string, unknown> = { "/api/demo/home": home, "/api/demo/teams/GB": gbView, "/api/demo/teams/SEA": seaView };

beforeEach(() => {
  __clearDemoCache();
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const body = responses[url];
    return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response("{}", { status: 404 });
  }));
  (window as any).plausible = vi.fn();
});
afterEach(() => { vi.unstubAllGlobals(); delete (window as any).plausible; localStorage.clear(); document.head.querySelectorAll("meta[data-demo]").forEach((m) => m.remove()); });

const renderHome = () => {
  const { hook } = memoryLocation({ path: "/demo/" });
  return render(<Router hook={hook}><DemoApp /></Router>);
};
const accentOf = () => screen.getByTestId("demo-root").style.getPropertyValue("--d-accent");

describe("pick your team", () => {
  it("default, no pick: gold accent, league feed titled as before, no Your team", async () => {
    renderHome();
    await screen.findByText("Casey Mock");
    expect(accentOf()).toBe(DEFAULT_ACCENT);
    expect(screen.getByTestId("demo-root").dataset.team).toBe("league");
    expect(screen.getByText("Latest status changes")).toBeTruthy();
    expect(screen.queryByTestId("demo-your-team")).toBeNull();
    expect(within(screen.getByTestId("demo-picker")).getByLabelText("Pick your team")).toBeTruthy();
    const options = [...(screen.getByTestId("demo-team-select") as HTMLSelectElement).options].map((o) => o.textContent);
    expect(options).toHaveLength(33); // league view + 32 teams by plain name
    expect(options).toContain("Green Bay Packers");
  });

  it("a pick re-themes, shows Your team first, persists, and sends only the team code", async () => {
    const first = renderHome();
    await screen.findByText("Casey Mock");
    fireEvent.change(screen.getByTestId("demo-team-select"), { target: { value: "GB" } });
    expect(accentOf()).toBe(accentFor("GB"));
    expect(localStorage.getItem(TEAM_STORAGE_KEY)).toBe("GB");
    expect((window as any).plausible).toHaveBeenCalledWith("demo_team_pick", { props: { team: "GB", demo: "true" } });
    const yours = await screen.findByTestId("demo-your-team");
    await within(yours).findByText("Jordan Sample");
    expect(within(yours).getByText("Your team: Green Bay Packers")).toBeTruthy();
    expect(screen.getByText("Around the league")).toBeTruthy();
    // Your team comes before the league feed
    const order = [...document.querySelectorAll("[data-testid=demo-your-team], #demo-latest")].map((e) => e.id || "yours");
    expect(order).toEqual(["yours", "demo-latest"]);
    first.unmount();

    // reload: the pick is read back
    renderHome();
    expect(accentOf()).toBe(accentFor("GB"));
    expect(screen.getByText("Green Bay Packers")).toBeTruthy();
    // change team, then back to the league view
    fireEvent.click(screen.getByText("Change team"));
    fireEvent.change(screen.getByTestId("demo-team-select"), { target: { value: "SEA" } });
    expect(localStorage.getItem(TEAM_STORAGE_KEY)).toBe("SEA");
    fireEvent.click(screen.getByText("Back to league view"));
    expect(localStorage.getItem(TEAM_STORAGE_KEY)).toBeNull();
    expect(accentOf()).toBe(DEFAULT_ACCENT);
    expect(screen.queryByTestId("demo-your-team")).toBeNull();
  });

  it("a team with no rows says so and keeps the league feed; nothing invented", async () => {
    localStorage.setItem(TEAM_STORAGE_KEY, "SEA");
    renderHome();
    expect(await screen.findByTestId("demo-team-empty")).toBeTruthy();
    expect(screen.getByTestId("demo-team-empty").textContent).toBe("No status changes this week.");
    expect(within(screen.getByTestId("demo-your-team")).queryAllByTestId("demo-status-row")).toHaveLength(0);
    await screen.findByText("Casey Mock");
    expect(screen.getByText("Around the league")).toBeTruthy();
  });

  it("a team not in the replay at all (404) is the same empty state", async () => {
    localStorage.setItem(TEAM_STORAGE_KEY, "NYJ");
    renderHome();
    expect((await screen.findByTestId("demo-team-empty")).textContent).toBe("No status changes this week.");
  });

  it("status chips keep their meaning colors; honesty words never appear", async () => {
    localStorage.setItem(TEAM_STORAGE_KEY, "GB");
    const { container } = renderHome();
    await screen.findByText("Casey Mock");
    for (const chip of [...screen.getAllByTestId("demo-lifecycle"), ...screen.getAllByTestId("demo-card-chip")]) expect(chip.getAttribute("style")).toBeNull();
    const css = fs.readFileSync(path.resolve(__dirname, "../demo/demo.css"), "utf8");
    const chipRules = css.split("\n").filter((l) => l.startsWith(".demo-chip"));
    expect(chipRules.length).toBeGreaterThan(0);
    expect(chipRules.join("\n")).not.toContain("--d-accent");
    await waitFor(() => expect(container.textContent).not.toMatch(/verified|strong|corroborat/i));
  });
});
