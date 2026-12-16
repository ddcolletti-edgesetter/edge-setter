// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildDemoSnapshot, validPostedAt, type BuildDemoSnapshotInput, type DemoNewsRow } from "../build-snapshot";
import { explainStatusForPlayer, statusFromText } from "../status-from-text";
import { demoChipLabel } from "../../../shared/demo-snapshot";

const WINDOW = { week: 7, windowStart: "2026-10-20T10:00:00Z", windowEnd: "2026-10-27T10:00:00Z", clock: "2026-10-25T15:00:00Z", generatedAt: "2026-12-12T00:00:00Z" };

const game = (id: string, home: string, away: string, t: string, created = "2026-10-15T00:00:00Z") =>
  ({ id, home_team: home, away_team: away, home_team_name: null, away_team_name: null, game_time: t, created_at: created });
const espn = (id: string, player: string, team: string, at: string, designation: string, body_part: string | null = null) =>
  ({ id, player, team, received_at: at, designation, body_part });
const x = (id: string, handle: string, player: string | null, team: string | null, at: string, text: string, published_at: string | null = at, extra: Record<string, unknown> = {}): DemoNewsRow =>
  ({ id, source_id: `x_${handle.toLowerCase()}`, team, player, player_candidate: null, received_at: at,
     payload: { notes: text, headline: text.slice(0, 200), published_at, author: `Name of ${handle}`, author_handle: handle, source_url: `https://x.com/${handle}/status/${id}`, ...extra } });
const rss = (id: string, label: string, sourceName: string, player: string, team: string, at: string, headline: string, published_at: string | null = at): DemoNewsRow =>
  ({ id, source_id: `rss_${label}`, team, player, player_candidate: null, received_at: at,
     payload: { headline, notes: "description text that must never be copied", published_at, source_url: `https://example.com/${id}`, source_labels: [sourceName], sources: [{ id: `rss_${label}`, name: sourceName, type: "rss" }] } });

const build = (over: Partial<BuildDemoSnapshotInput>) =>
  buildDemoSnapshot({ ...WINDOW, games: [], espnRows: [], newsRows: [], ...over });

describe("statusFromText", () => {
  it.each([
    ["Cowboys QB Dak Prescott has been ruled out for Sunday", "out"],
    ["Prescott is not expected to play Sunday", "out"],
    ["Prescott (ankle) is questionable for Sunday", "questionable"],
    ["Prescott is expected to play Sunday", "expected"],
    ["Prescott was placed on injured reserve", "ir"],
    ["Prescott was limited in practice Thursday", "limited"],
    ["Prescott is listed as doubtful", "doubtful"],
  ])("%s → %s", (text, key) => {
    expect(statusFromText(text)?.key).toBe(key);
  });

  describe("negation and in-game wording", () => {
    it.each([
      // self-negated phrases that ARE a status
      ["Prescott will not play Sunday", "out"],
      ["Prescott won't play vs. Washington", "out"],
      ["Prescott is not expected to play", "out"],
      ["Prescott isn't expected to play Sunday", "out"],
      ["Prescott is not going to play", "out"],
      ["Prescott did not practice Thursday", "dnp"],
      ["Prescott didn't practice again", "dnp"],
    ])("%s → %s", (text, key) => {
      expect(statusFromText(text)?.key).toBe(key);
    });

    it.each([
      // a negated status is no status: never read "not ruled out" as Out
      "Prescott has not been ruled out for Sunday",
      "Prescott was not ruled out",
      "Prescott is no longer questionable",
      "Prescott is not listed as doubtful",
      "Prescott won't be placed on injured reserve",
      "Prescott has not been activated from IR",
      "Prescott isn't questionable this week",
      "Prescott was not limited in practice",
      "Prescott is unlikely to be inactive",
      "Prescott is not on the injury report",
      "Prescott is unlikely to play",
      // two statuses, one positive one negated
      "Prescott questionable but expected to play",
      // in-game designations are about a game being played, not Sunday's status
      "Prescott is questionable to return with an ankle injury",
      "Prescott has been ruled out for the rest of the game",
      "Prescott will not return",
    ])("%s → null", (text) => {
      expect(statusFromText(text)).toBeNull();
    });

    it("designated to return is Designated to return (not Activated), and not an in-game status", () => {
      expect(statusFromText("Prescott designated to return from IR")?.key).toBe("designated_return");
    });
  });

  it("two different game statuses → null (left out, never guessed)", () => {
    expect(statusFromText("Prescott questionable; teammate Lamb ruled out")).toBeNull();
  });
  it("no status words → null", () => {
    expect(statusFromText("Prescott talks about the offense")).toBeNull();
  });
  it("a game status beats a practice status", () => {
    expect(statusFromText("Prescott was limited in practice and is questionable")?.key).toBe("questionable");
  });
});

describe("multi-player headlines (regression: the wrong status went to the wrong player)", () => {
  const EVANS_KIRK = "49ers Rule Out Mike Evans; Christian Kirk Questionable";
  const FRANKLIN = "Packers rule out Zaire Franklin, list four questionable";
  const known = ["Mike Evans", "Christian Kirk", "Zaire Franklin", "Jordan Love"];

  it("present tense: rule(s) out is Out, activate(s) … from IR is Activated", () => {
    expect(statusFromText("Packers rule out Zaire Franklin")?.key).toBe("out");
    expect(statusFromText("Shanahan rules out Mike Evans for Sunday")?.key).toBe("out");
    expect(statusFromText("Bears activate WR Rome Odunze from injured reserve")?.key).toBe("activated");
    expect(statusFromText("Bears activates Rome Odunze off IR")?.key).toBe("activated");
    expect(statusFromText("Coach will not rule out Mike Evans")).toBeNull(); // negated
  });

  it(`"${EVANS_KIRK}": Evans Out, Kirk Questionable`, () => {
    expect(explainStatusForPlayer(EVANS_KIRK, "Mike Evans", known).status?.key).toBe("out");
    expect(explainStatusForPlayer(EVANS_KIRK, "Christian Kirk", known).status?.key).toBe("questionable");
    // a player the headline does not name gets nothing from it
    expect(explainStatusForPlayer(EVANS_KIRK, "Brock Purdy", known)).toEqual({ status: null, reason: "multi_player", phrase: null });
  });

  it(`"${FRANKLIN}": Franklin Out, never Questionable`, () => {
    expect(explainStatusForPlayer(FRANKLIN, "Zaire Franklin", known).status?.key).toBe("out");
    expect(explainStatusForPlayer(FRANKLIN, "Zaire Franklin", []).status?.key).toBe("out"); // "list four" is other players
    expect(explainStatusForPlayer(FRANKLIN, "Jordan Love", known)).toEqual({ status: null, reason: "multi_player", phrase: null });
  });

  it("a status phrase not next to the player's name in a multi-player text is dropped", () => {
    expect(explainStatusForPlayer("Mike Evans, Christian Kirk both questionable", "Mike Evans", known).reason).toBe("multi_player");
    expect(explainStatusForPlayer("Mike Evans (hamstring) is listed as doubtful; Christian Kirk practiced", "Mike Evans", known).status?.key).toBe("doubtful");
    expect(explainStatusForPlayer("49ers place Mike Evans on IR, sign Christian Kirk", "Mike Evans", known).status?.key).toBe("ir");
    expect(explainStatusForPlayer("49ers place Mike Evans on IR, sign Christian Kirk", "Christian Kirk", known).reason).toBe("multi_player");
  });

  it("a text naming one player reads as before", () => {
    expect(explainStatusForPlayer("Prescott was limited in practice and is questionable", "Dak Prescott", known).status?.key).toBe("questionable");
    expect(explainStatusForPlayer("Prescott questionable but expected to play", "Dak Prescott", known).reason).toBe("conflicting");
  });

  it("builder: each player in the 49ers headline gets his own status", () => {
    const s = build({
      newsRows: [
        rss("r1", "pft", "ProFootballTalk", "Mike Evans", "SF", "2026-10-23T12:00:00Z", EVANS_KIRK),
        rss("r2", "pft", "ProFootballTalk", "Christian Kirk", "SF", "2026-10-23T12:00:00Z", EVANS_KIRK),
        rss("r3", "pft", "ProFootballTalk", "Zaire Franklin", "GB", "2026-10-23T13:00:00Z", FRANKLIN),
      ],
    });
    expect(Object.fromEntries(s.items.map((i) => [i.player, i.status]))).toEqual({ "Mike Evans": "out", "Christian Kirk": "questionable", "Zaire Franklin": "out" });
  });
});

describe("validPostedAt", () => {
  it("keeps the stored string unchanged", () => {
    expect(validPostedAt("Sat, 24 Oct 2026 14:02:11 GMT", "2026-10-24T14:05:00.000Z")).toBe("Sat, 24 Oct 2026 14:02:11 GMT");
  });
  it("date-only, unparseable and future-dated are null", () => {
    expect(validPostedAt("2026-10-24", "2026-10-24T14:05:00Z")).toBeNull();
    expect(validPostedAt("soon", "2026-10-24T14:05:00Z")).toBeNull();
    expect(validPostedAt("2026-10-24T15:00:00Z", "2026-10-24T14:05:00Z")).toBeNull();
  });
});

describe("buildDemoSnapshot", () => {
  it("drops every row after the clock, and posts published after it", () => {
    const s = build({
      espnRows: [espn("e1", "Dak Prescott", "DAL", "2026-10-25T15:00:01Z", "OUT")],
      newsRows: [x("x1", "AdamSchefter", "Dak Prescott", "DAL", "2026-10-25T16:00:00Z", "Prescott ruled out")],
    });
    expect(s.items).toEqual([]);
  });

  it("ESPN: only a changed designation is a status change; first listing counts; it prints Seen only", () => {
    const s = build({
      espnRows: [
        espn("e0", "Dak Prescott", "DAL", "2026-10-15T12:00:00Z", "Questionable"), // before window: listed already
        espn("e1", "Dak Prescott", "DAL", "2026-10-21T12:00:00Z", "Questionable"), // first in window, not new: no change
        espn("e2", "Dak Prescott", "DAL", "2026-10-23T12:00:00Z", "OUT", "Ankle"),
        espn("e3", "CeeDee Lamb", "DAL", "2026-10-22T12:00:00Z", "Doubtful"),
      ],
    });
    expect(s.items.map((i) => i.id)).toEqual(["e2", "e3"]);
    const e2 = s.items[0];
    expect(e2).toMatchObject({ kind: "espn", postedAt: null, spottedAt: "2026-10-23T12:00:00Z", link: null, lifecycle: null, summary: "Out (ankle)" });
    expect(s.sources.find((x) => x.id === "espn")?.type).toBe("espn_structured");
  });

  it("X: Reported, posted and spotted times unchanged, our summary only, link out", () => {
    const text = "Cowboys QB Dak Prescott (ankle) is questionable for Sunday, per source";
    const s = build({ newsRows: [x("x1", "AdamSchefter", "Dak Prescott", "DAL", "2026-10-24T14:05:00.000Z", text, "2026-10-24T14:02:11.000Z")] });
    const item = s.items[0];
    expect(item).toMatchObject({
      kind: "x", lifecycle: "Reported", postedAt: "2026-10-24T14:02:11.000Z", spottedAt: "2026-10-24T14:05:00.000Z",
      summary: "Questionable (ankle)", link: "https://x.com/AdamSchefter/status/x1", playerSourceCount: 1,
    });
    expect(JSON.stringify(s)).not.toContain("per source");
    expect(s.sources[0]).toMatchObject({ id: "x_adamschefter", handle: "AdamSchefter", type: "wire" });
  });

  it("RSS: no headline or description text in the snapshot", () => {
    const s = build({ newsRows: [rss("r1", "profootballtalk", "Pro Football Talk", "Dak Prescott", "DAL", "2026-10-24T14:05:00Z", "Dak Prescott ruled out vs. Commanders")] });
    expect(s.items[0]).toMatchObject({ kind: "rss", status: "out", lifecycle: "Reported" });
    const json = JSON.stringify(s);
    expect(json).not.toContain("vs. Commanders");
    expect(json).not.toContain("must never be copied");
  });

  it("a short post or headline is never copied into the summary (only a known body-part term is)", () => {
    const s = build({ newsRows: [
      x("x1", "AdamSchefter", "Dak Prescott", "DAL", "2026-10-24T14:05:00Z", "Dak Prescott ruled out"),
      rss("r1", "rotowire_nfl", "RotoWire", "CeeDee Lamb", "DAL", "2026-10-24T15:05:00Z", "CeeDee Lamb ruled out"),
      x("x2", "AdamSchefter", "Micah Parsons", "GB", "2026-10-24T16:05:00Z", "Micah Parsons (knee) ruled out"),
    ] });
    const byId = Object.fromEntries(s.items.map((i) => [i.id, i]));
    expect(byId.x1.summary).toBe("Out");
    expect(byId.r1.summary).toBe("Out");
    expect(byId.x2.summary).toBe("Out (knee)");
    const json = JSON.stringify(s).toLowerCase();
    expect(json).not.toContain("prescott ruled out");
    expect(json).not.toContain("lamb ruled out");
  });

  it("X source name is the account's display name stored on the post", () => {
    const s = build({ newsRows: [x("x1", "RapSheet", "Dak Prescott", "DAL", "2026-10-24T14:05:00Z", "Dak Prescott ruled out", "2026-10-24T14:01:00Z", { author: "Ian Rapoport" })] });
    expect(s.sources[0]).toMatchObject({ id: "x_rapsheet", name: "Ian Rapoport", handle: "RapSheet" });
    expect(s.items[0]).toMatchObject({ postedAt: "2026-10-24T14:01:00Z", spottedAt: "2026-10-24T14:05:00Z" });
  });

  it("team official source → Official; ESPN alone is never Official", () => {
    const s = build({
      espnRows: [espn("e1", "Patrick Mahomes", "KC", "2026-10-22T12:00:00Z", "OUT")],
      newsRows: [rss("r1", "chiefs_official", "Kansas City Chiefs Official", "Patrick Mahomes", "KC", "2026-10-23T12:00:00Z", "Patrick Mahomes ruled out")],
    });
    const byId = Object.fromEntries(s.items.map((i) => [i.id, i]));
    expect(byId.e1.lifecycle).toBeNull();
    expect(byId.r1.lifecycle).toBe("Official");
    expect(s.sources.find((x) => x.id === "rss_chiefs_official")?.type).toBe("team_official");
  });

  it("\"N sources\" needs two distinct sources with the same status, by the row's time", () => {
    const s = build({
      espnRows: [espn("e1", "Dak Prescott", "DAL", "2026-10-22T12:00:00Z", "Questionable")],
      newsRows: [
        x("x1", "AdamSchefter", "Dak Prescott", "DAL", "2026-10-23T12:00:00Z", "Prescott is questionable"),
        x("x2", "RapSheet", "Dak Prescott", "DAL", "2026-10-24T12:00:00Z", "Prescott ruled out"),
      ],
    });
    const byId = Object.fromEntries(s.items.map((i) => [i.id, i]));
    expect(byId.e1.lifecycle).toBeNull(); // first: alone at its time
    expect(byId.x1.lifecycle).toBe("Sources");
    expect(byId.x1.statusSourceCount).toBe(2);
    expect(demoChipLabel(byId.x1)).toBe("2 sources");
    expect(byId.x2.lifecycle).toBe("Reported"); // different status, one source
    expect(byId.x2.statusSourceCount).toBe(1);
    expect(byId.x2.playerSourceCount).toBe(3);
  });

  it("one source repeating itself is one row and never corroborates itself", () => {
    const s = build({
      newsRows: [
        x("x1", "AdamSchefter", "Dak Prescott", "DAL", "2026-10-23T12:00:00Z", "Prescott is questionable"),
        x("x2", "AdamSchefter", "Dak Prescott", "DAL", "2026-10-23T13:00:00Z", "Again: Prescott is questionable"),
      ],
    });
    expect(s.items).toHaveLength(1);
    expect(s.items[0].lifecycle).toBe("Reported");
  });

  it("posts published before the window are old news and left out", () => {
    const s = build({ newsRows: [x("x1", "AdamSchefter", "Dak Prescott", "DAL", "2026-10-21T12:00:00Z", "Prescott ruled out", "2026-10-10T12:00:00Z")] });
    expect(s.items).toEqual([]);
  });

  it("X row with no team takes the one team ESPN lists for that name; otherwise it is dropped", () => {
    const s = build({
      espnRows: [espn("e1", "Dak Prescott", "DAL", "2026-10-01T12:00:00Z", "Questionable")],
      newsRows: [
        x("x1", "AdamSchefter", "Dak Prescott", null, "2026-10-23T12:00:00Z", "Prescott ruled out"),
        x("x2", "AdamSchefter", "Nobody Known", null, "2026-10-23T12:00:00Z", "Nobody Known ruled out"),
      ],
    });
    expect(s.items.map((i) => [i.id, i.team])).toEqual([["x1", "DAL"]]);
  });

  it("a stored team that is not an NFL code (FLA) is no team, and is not filled from ESPN", () => {
    const drops: string[] = [];
    const s = build({
      espnRows: [espn("e1", "Malik Willis", "GB", "2026-10-01T12:00:00Z", "Questionable")],
      newsRows: [x("x1", "AdamSchefter", "Malik Willis", "FLA", "2026-10-23T12:00:00Z", "Malik Willis ruled out")],
      onNewsDrop: (d) => drops.push(`${d.row.id}:${d.reason}`),
    });
    expect(s.items.filter((i) => i.kind !== "espn")).toEqual([]);
    expect(drops).toEqual(["x1:no_team"]);
  });

  it("ESPN: OUT <-> IR flip-flops are not changes", () => {
    const s = build({
      espnRows: [
        espn("e1", "Dak Prescott", "DAL", "2026-10-21T12:00:00Z", "OUT"), // newly listed: counts
        espn("e2", "Dak Prescott", "DAL", "2026-10-22T12:00:00Z", "IR"),
        espn("e3", "Dak Prescott", "DAL", "2026-10-23T12:00:00Z", "OUT"),
        espn("e4", "Dak Prescott", "DAL", "2026-10-24T12:00:00Z", "IR"),
        espn("e5", "Dak Prescott", "DAL", "2026-10-24T18:00:00Z", "Questionable"), // a real change
      ],
    });
    expect(s.items.map((i) => i.id)).toEqual(["e5", "e1"]);
  });

  it("ESPN: rows older than the window are never the comparison", () => {
    const s = build({
      espnRows: [
        espn("e0", "Dak Prescott", "DAL", "2026-09-20T12:00:00Z", "Questionable"), // weeks old
        espn("e1", "Dak Prescott", "DAL", "2026-10-22T12:00:00Z", "OUT"), // first in window: not compared with e0, not new → no change
        espn("e2", "Dak Prescott", "DAL", "2026-10-23T12:00:00Z", "Doubtful"), // compared with e1 → change
      ],
    });
    expect(s.items.map((i) => i.id)).toEqual(["e2"]);
  });

  it("games: window and known at the clock, duplicate matchup rows collapsed, change count per game", () => {
    const s = build({
      games: [
        game("g1", "DAL", "WAS", "2026-10-25T17:00:00Z"),
        game("g1dup", "WSH", "DAL", "2026-10-25T17:00:00Z", "2026-10-16T00:00:00Z"),
        game("g2", "KC", "LV", "2026-10-26T00:20:00Z", "2026-10-25T16:00:00Z"), // created after the clock
        game("g3", "BUF", "MIA", "2026-10-28T00:15:00Z"), // after the window
      ],
      espnRows: [espn("e1", "Dak Prescott", "DAL", "2026-10-22T12:00:00Z", "OUT")],
    });
    expect(s.games).toHaveLength(1);
    expect(s.games[0]).toMatchObject({ id: "g1", home: { code: "DAL", name: "Dallas Cowboys" }, away: { code: "WSH" }, statusChangeCount: 1 });
  });

  it("never produces Verified, Strong or Corroborated", () => {
    const s = build({
      espnRows: [espn("e1", "Dak Prescott", "DAL", "2026-10-22T12:00:00Z", "OUT")],
      newsRows: [x("x1", "AdamSchefter", "Dak Prescott", "DAL", "2026-10-23T12:00:00Z", "Prescott ruled out")],
    });
    expect(JSON.stringify(s)).not.toMatch(/verified|strong|corroborat/i);
  });
});

describe("audit hook (onNewsDrop)", () => {
  const espnRows = [espn("e1", "Dak Prescott", "DAL", "2026-10-22T20:00:00Z", "QUESTIONABLE")];
  const newsRows: DemoNewsRow[] = [
    x("n1", "Wire", "Dak Prescott", "DAL", "2026-10-23T12:00:00Z", "Prescott (ankle) is questionable"),
    x("n2", "Wire", "Dak Prescott", "DAL", "2026-10-23T13:00:00Z", "Prescott (ankle) is questionable"), // duplicate
    x("n3", "Wire", "Dak Prescott", "DAL", "2026-10-23T14:00:00Z", "Prescott talks about the offense"), // no status
    x("n4", "Wire", "Dak Prescott", "DAL", "2026-10-23T15:00:00Z", "Questionable, may be ruled out"), // conflicting
    x("n5", "Wire", "Unknown Guy", null, "2026-10-23T16:00:00Z", "Unknown Guy ruled out"), // no team
    x("n6", "Wire", "Dak Prescott", "DAL", "2026-10-23T17:00:00Z", "Prescott ruled out", "2026-10-10T12:00:00Z"), // before start
    x("n7", "Wire", null, "DAL", "2026-10-23T18:00:00Z", "Someone ruled out"), // no player
    x("n8", "Wire", "Dak Prescott", "DAL", "2026-10-23T19:00:00Z", "Prescott has not been ruled out"), // negated
    x("n9", "Wire", "Dak Prescott", "DAL", "2026-10-23T20:00:00Z", "Prescott questionable to return"), // in game
  ];

  it("reports every left-out row once, with the reason, and changes nothing", () => {
    const drops: Array<{ id: string; reason: string; textReason: string }> = [];
    const withHook = build({ espnRows, newsRows, onNewsDrop: (d) => drops.push({ id: d.row.id, reason: d.reason, textReason: d.textReason }) });
    const without = build({ espnRows, newsRows });
    expect(withHook).toEqual(without);
    expect(Object.fromEntries(drops.map((d) => [d.id, d.reason]))).toEqual({
      n2: "duplicate", n3: "no_status", n4: "conflicting", n5: "no_team",
      n6: "posted_before_start", n7: "no_player", n8: "negated", n9: "in_game",
    });
    expect(drops.find((d) => d.id === "n5")?.textReason).toBe("ok"); // its text did state a status
    expect(withHook.items.filter((i) => i.kind !== "espn").length + drops.length).toBe(newsRows.length);
  });

  it("statusFromText is explainStatusFromText().status", async () => {
    const { explainStatusFromText } = await import("../status-from-text");
    for (const r of newsRows) {
      const t = String(r.payload.notes);
      expect(explainStatusFromText(t).status).toEqual(statusFromText(t));
    }
    expect(explainStatusFromText(null).reason).toBe("no_text");
  });
});
