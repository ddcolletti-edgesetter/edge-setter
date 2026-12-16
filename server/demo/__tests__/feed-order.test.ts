// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DEMO_CARD_LIMIT, buildDemoHome } from "../routes";
import { demoSourceTypeLabel, type DemoItem, type DemoSnapshot } from "../../../shared/demo-snapshot";

const item = (id: string, spottedAt: string, over: Partial<DemoItem>): DemoItem => ({
  id, kind: "x", playerId: `p-${id}`, player: `P ${id}`, team: "DAL", status: "out", statusLabel: "Out", summary: "Out",
  sourceId: "x_a", postedAt: spottedAt, spottedAt, link: null, lifecycle: "Reported", statusSourceCount: 1, playerSourceCount: 1, ...over,
});
const espn = (id: string, at: string): Partial<DemoItem> => ({ kind: "espn", sourceId: "espn", postedAt: null, lifecycle: null });

// items newest first, as the builder writes them
const items: DemoItem[] = [
  item("e-new", "2026-10-25T14:00:00Z", espn("e-new", "")),
  item("off-new", "2026-10-25T13:00:00Z", { lifecycle: "Official", sourceId: "rss_team" }),
  item("rep-noposted", "2026-10-25T12:30:00Z", { kind: "rss", sourceId: "rss_b", postedAt: null }),
  item("rep-new", "2026-10-25T12:00:00Z", {}),
  item("e-src2", "2026-10-25T11:00:00Z", { ...espn("e-src2", ""), lifecycle: "Sources", statusSourceCount: 2 }),
  item("x-src2", "2026-10-25T10:30:00Z", { playerId: "p-e-src2" }),
  item("off-old", "2026-10-24T13:00:00Z", { lifecycle: "Official", sourceId: "rss_team" }),
  item("rep-old", "2026-10-24T12:00:00Z", {}),
  item("e-old", "2026-10-23T14:00:00Z", espn("e-old", "")),
];
const snapshot: DemoSnapshot = {
  version: 1, league: "NFL", week: 7, windowStart: "2026-10-20T10:00:00Z", windowEnd: "2026-10-27T10:00:00Z",
  clock: "2026-10-25T15:00:00Z", generatedAt: "2026-12-13T00:00:00Z", teams: [], games: [], players: [],
  sources: [
    { id: "x_a", name: "A", handle: "a", type: "wire", storyCount: 1 },
    { id: "rss_b", name: "RotoWire", handle: null, type: "wire", storyCount: 1 },
    { id: "rss_team", name: "Dallas Cowboys Official", handle: null, type: "team_official", storyCount: 1 },
    { id: "espn", name: "ESPN injury list", handle: null, type: "espn_structured", storyCount: 1 },
  ],
  items,
};

describe("home feed order (one story card per player)", () => {
  it("lead = most sources; grid strongest first (posted-time Reported / 2+ sources, then Official, then no posted time); ESPN-only players in their own list", () => {
    const home = buildDemoHome(snapshot);
    // p-e-src2 has 2 sources (x_a, then ESPN): the lead. Each other item is its own player.
    expect(home.lead?.id).toBe("p-e-src2");
    expect(home.cards.map((c) => c.id)).toEqual(["p-rep-new", "p-rep-old", "p-off-new", "p-off-old", "p-rep-noposted"]);
    expect(home.espnSeen.map((r) => r.id)).toEqual(["e-new", "e-old"]);
  });

  it("the grid holds at most 12 cards after the lead; the ESPN list at most 10 rows", () => {
    const many = Array.from({ length: 15 }, (_, i) => item(`r${i}`, `2026-10-25T${String(10 + (i % 4)).padStart(2, "0")}:${String(59 - i).padStart(2, "0")}:00Z`, {}));
    const manyEspn = Array.from({ length: 15 }, (_, i) => item(`e${i}`, "2026-10-25T09:00:00Z", espn("", "")));
    const home = buildDemoHome({ ...snapshot, items: [...many, ...manyEspn] });
    expect(home.lead).not.toBeNull();
    expect(home.cards).toHaveLength(DEMO_CARD_LIMIT);
    expect(home.espnSeen).toHaveLength(10);
  });
});

describe("source type label", () => {
  it.each([
    [{ type: "wire" as const, name: "RotoWire", handle: null }, "News site"],
    [{ type: "wire" as const, name: "ESPN NFL News", handle: null }, "News site"],
    [{ type: "wire" as const, name: "Adam Schefter", handle: "AdamSchefter" }, "National reporter"],
    [{ type: "wire" as const, name: "AP Pro Football", handle: null }, "Wire"],
    [{ type: "wire" as const, name: "Reuters Sports", handle: null }, "Wire"],
    [{ type: "local" as const, name: "Kansas City Star", handle: null }, "Local"],
    [{ type: "team_official" as const, name: "Dallas Cowboys Official", handle: null }, "Team official"],
    [{ type: "espn_structured" as const, name: "ESPN injury list", handle: null }, "ESPN structured"],
  ])("%o → %s", (source, label) => {
    expect(demoSourceTypeLabel(source)).toBe(label);
  });
});
