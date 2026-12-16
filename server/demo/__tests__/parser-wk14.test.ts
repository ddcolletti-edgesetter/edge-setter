// @vitest-environment node
/**
 * Week 14 demo parser fixes: team lookup, new phrases, surname-only names.
 * Every player, post and headline here is invented.
 */
import { describe, expect, it } from "vitest";
import {
  DEMO_FIXES_NONE,
  buildDemoSnapshot,
  surnameKey,
  teamsNamedIn,
  type BuildDemoSnapshotInput,
  type DemoNewsRow,
  type DemoTeamLookup,
} from "../build-snapshot";
import { explainStatusForPlayer, explainStatusFromText } from "../status-from-text";
import { demoChipLabel } from "../../../shared/demo-snapshot";

const WEEK = { week: 14, windowStart: "2026-12-08T11:00:00Z", windowEnd: "2026-12-15T11:00:00Z", clock: "2026-12-13T16:00:00Z", generatedAt: "2026-12-16T00:00:00Z" };
const IN = "2026-12-10T15:00:00Z";
const espn = (id: string, player: string, team: string, at: string, designation = "Questionable") =>
  ({ id, player, team, received_at: at, designation, body_part: null });
const x = (id: string, player: string | null, team: string | null, text: string, at = IN): DemoNewsRow =>
  ({ id, source_id: "x_inventedbeat", team, player, player_candidate: null, received_at: at,
     payload: { notes: text, headline: text, published_at: at, author: "Invented Beat", author_handle: "InventedBeat", source_url: `https://x.com/InventedBeat/status/${id}` } });
const build = (over: Partial<BuildDemoSnapshotInput>) => buildDemoSnapshot({ ...WEEK, games: [], espnRows: [], newsRows: [], ...over });
const st = (t: string, extended = true) => {
  const r = explainStatusFromText(t, { extended });
  return r.status ? r.status.key : r.reason;
};

describe("phrases: Limited practice", () => {
  it.each([
    ["Zane Quill listed as limited Thursday", "limited"],
    ["Zane Quill was listed as limited on Wednesday with a calf issue", "limited"],
    ["Zane Quill remains limited", "limited"],
    ["Quill remained limited again", "limited"],
  ])("%s → %s", (t, want) => {
    expect(st(t)).toBe(want);
    expect(st(t, false)).toBe("no_status"); // not read before this change
  });
  it.each([
    ["Zane Quill not listed as limited Thursday", "negated"],
    ["Zane Quill is no longer listed as limited Friday", "negated"],
    ["Zane Quill listed as limited", "no_status"], // no day named
    ["Zane Quill remains limited to special teams", "no_status"],
    ["Quill's role remains limited behind the starter", "no_status"],
    ["Quill's snaps remain limited", "no_status"],
    ["If Quill remains limited, the team could sign help", "hedged"],
  ])("%s → %s", (t, want) => expect(st(t)).toBe(want));
});

describe("phrases: set to miss <game> → Out", () => {
  it.each([
    "Rook Ashby set to miss Sunday's game",
    "Rook Ashby set to miss Week 15",
    "Rook Ashby set to miss the Falcons game",
    "Rook Ashby set to miss Sunday against the Falcons",
    "Rook Ashby is set to miss Thursday vs. the Saints",
  ])("%s → out", (t) => {
    expect(st(t)).toBe("out");
    expect(st(t, false)).toBe("no_status");
  });
  it.each([
    ["Rook Ashby not set to miss Sunday's game", "negated"],
    ["Rook Ashby is no longer set to miss Week 15", "negated"],
    ["Rook Ashby could be set to miss Sunday's game", "hedged"],
    ["Rook Ashby set to miss practice before Sunday's game", "no_status"],
    ["Rook Ashby set to miss time", "no_status"],
    ["Rook Ashby set to miss the rest of the season", "no_status"],
  ])("%s → %s", (t, want) => expect(st(t)).toBe(want));
});

describe("phrases: Out for season", () => {
  it.each([
    "Rook Ashby ruled out for the season",
    "Rook Ashby is out for the season",
    "Rook Ashby to undergo season-ending knee surgery",
    "Rook Ashby suffered a season-ending injury",
  ])("%s → out_season", (t) => {
    expect(st(t)).toBe("out_season");
    expect(st(t, false)).not.toBe("out_season");
  });
  it.each([
    ["Rook Ashby is not out for the season", "negated"],
    ["Rook Ashby avoided a season-ending injury", "hedged"],
    ["Rook Ashby suffered what is feared to be a season-ending knee injury", "hedged"],
    ["Rook Ashby could need season-ending surgery", "hedged"],
    ["Rook Ashby placed on IR after season-ending surgery", "conflicting"], // two statuses, never merged
    ["Rook Ashby out for the season? Coach says no", "out_season"],
  ])("%s → %s", (t, want) => expect(st(t)).toBe(want));
});

describe("phrases: Likely out, never upgraded to Out", () => {
  it.each([
    "Rook Ashby likely out Sunday",
    "Rook Ashby is likely out against the Falcons",
    "Rook Ashby expected to miss Sunday's game",
    "Rook Ashby expected to miss Week 15",
  ])("%s → likely_out", (t) => {
    expect(st(t)).toBe("likely_out");
    expect(st(t, false)).toBe("no_status");
  });
  it.each([
    ["Rook Ashby not expected to miss Sunday", "negated"],
    ["Rook Ashby is no longer likely out", "negated"],
    ["Rook Ashby expected to miss practice Wednesday", "no_status"],
    ["Rook Ashby likely out Sunday; later ruled out", "conflicting"], // both stated: left out, not Out
    ["Rook Ashby expected to miss Sunday, set to miss Week 15 too", "conflicting"],
    ["Rook Ashby likely out for the rest of the game", "in_game"],
  ])("%s → %s", (t, want) => expect(st(t)).toBe(want));

  it("a Likely out report and an ESPN Out row never count as 2 sources for one status", () => {
    const s = build({
      espnRows: [espn("e1", "Rook Ashby", "CAR", "2026-12-11T15:00:00Z", "OUT")],
      newsRows: [x("x1", "Rook Ashby", "CAR", "Rook Ashby likely out Sunday")],
    });
    const byId = Object.fromEntries(s.items.map((i) => [i.id, i]));
    expect(byId.x1).toMatchObject({ status: "likely_out", statusLabel: "Likely out", lifecycle: "Reported", statusSourceCount: 1 });
    expect(byId.e1).toMatchObject({ status: "out", statusSourceCount: 1, lifecycle: null });
  });
});

describe("new statuses in the snapshot", () => {
  it("labels and summaries; chips unchanged; a report is never Official", () => {
    const s = build({ newsRows: [
      x("x1", "Rook Ashby", "CAR", "Rook Ashby (knee) is out for the season"),
      x("x2", "Zane Quill", "CAR", "Zane Quill (ankle) likely out Sunday"),
      x("x3", "Tobin Marsh", "CAR", "Tobin Marsh remains limited"),
    ] });
    const byId = Object.fromEntries(s.items.map((i) => [i.id, i]));
    expect(byId.x1).toMatchObject({ statusLabel: "Out for season", summary: "Out for season (knee)", lifecycle: "Reported" });
    expect(byId.x2).toMatchObject({ statusLabel: "Likely out", summary: "Likely out (ankle)", lifecycle: "Reported" });
    expect(byId.x3).toMatchObject({ statusLabel: "Limited practice", summary: "Limited practice", lifecycle: "Reported" });
    for (const i of s.items) expect(demoChipLabel(i)).toBe("Reported");
    expect(JSON.stringify(s)).not.toMatch(/Verified|Strong|Corroborated|Official/);
  });
});

describe("multi-player rules unchanged with the new phrases", () => {
  const known = ["Rook Ashby", "Zane Quill"];
  it("each player gets only the phrase next to his name", () => {
    const t = "Panthers: Rook Ashby likely out; Zane Quill questionable";
    expect(explainStatusForPlayer(t, "Rook Ashby", known).status?.key).toBe("likely_out");
    expect(explainStatusForPlayer(t, "Zane Quill", known).status?.key).toBe("questionable");
  });
  it("a phrase not next to the name is still multi_player", () => {
    const t = "Rook Ashby and Zane Quill: one of them is set to miss Sunday's game";
    expect(explainStatusForPlayer(t, "Rook Ashby", known).reason).toBe("multi_player");
  });
});

describe("fix 1: team from this week's ESPN rows", () => {
  const run = (rows: DemoNewsRow[], espnRows: ReturnType<typeof espn>[], fixes?: BuildDemoSnapshotInput["fixes"]) => {
    const drops: string[] = [];
    const lookups: DemoTeamLookup[] = [];
    const s = build({ newsRows: rows, espnRows, fixes, onNewsDrop: (d) => drops.push(`${d.row.id}:${d.reason}`), onTeamLookup: (l) => lookups.push(l) });
    return { s, drops, lookups };
  };

  it("non-NFL code → the one team this week's ESPN rows give the name; the code itself maps to nothing", () => {
    const { s, lookups } = run(
      [x("x1", "Pell Varga", "WASH", "Pell Varga ruled out"), x("x2", "Ode Lunn", "WASH", "Ode Lunn ruled out")],
      [espn("e1", "Pell Varga", "WSH", "2026-12-09T15:00:00Z"), espn("e2", "Ode Lunn", "DAL", "2026-12-09T15:00:00Z")],
    );
    expect(s.items.filter((i) => i.kind === "x").map((i) => [i.id, i.team]).sort()).toEqual([["x1", "WSH"], ["x2", "DAL"]]);
    expect(lookups.map((l) => [l.row.id, l.storedTeam, l.candidates, l.team])).toEqual([
      ["x1", "WASH", ["WSH"], "WSH"], ["x2", "WASH", ["DAL"], "DAL"],
    ]);
  });

  it("2+ teams → ambiguous_team; none this week → no_team (ESPN rows before the week are not used for a code)", () => {
    const { s, drops } = run(
      [x("x1", "Pell Varga", "FLA", "Pell Varga ruled out"), x("x2", "Ode Lunn", "FLA", "Ode Lunn ruled out")],
      [espn("e1", "Pell Varga", "MIA", "2026-12-09T15:00:00Z"), espn("e2", "Pell Varga", "JAX", "2026-12-10T15:00:00Z"),
       espn("e3", "Ode Lunn", "DAL", "2026-11-20T15:00:00Z")],
    );
    expect(s.items.filter((i) => i.kind === "x")).toEqual([]);
    expect(drops.sort()).toEqual(["x1:ambiguous_team", "x2:no_team"]);
  });

  it("blank team: this week's rows first, then the older all-ESPN rule; 2+ teams → ambiguous_team", () => {
    const { s, drops } = run(
      [x("x1", "Ode Lunn", null, "Ode Lunn ruled out"), x("x2", "Pell Varga", null, "Pell Varga ruled out")],
      [espn("e1", "Ode Lunn", "DAL", "2026-11-20T15:00:00Z"),
       espn("e2", "Pell Varga", "MIA", "2026-12-09T15:00:00Z"), espn("e3", "Pell Varga", "JAX", "2026-12-10T15:00:00Z")],
    );
    expect(s.items.filter((i) => i.kind === "x").map((i) => [i.id, i.team])).toEqual([["x1", "DAL"]]);
    expect(drops).toEqual(["x2:ambiguous_team"]);
  });

  it("fix off → the old rule: a non-NFL code is no_team", () => {
    const { drops } = run([x("x1", "Pell Varga", "WASH", "Pell Varga ruled out")], [espn("e1", "Pell Varga", "WSH", "2026-12-09T15:00:00Z")], DEMO_FIXES_NONE);
    expect(drops).toEqual(["x1:no_team"]);
  });
});

describe("fix 3: surname-only names", () => {
  const roster = [
    espn("e1", "Torin Van Brackel", "MIN", "2026-12-09T15:00:00Z"),
    espn("e2", "Dorian Quell Jr.", "CHI", "2026-12-09T15:00:00Z"),
    espn("e3", "Amos Fenn", "ATL", "2026-12-09T15:00:00Z"),
    espn("e4", "Brody Fenn", "ATL", "2026-12-09T15:00:00Z"),
    espn("e5", "Cal Fenn", "NO", "2026-12-09T15:00:00Z"),
  ];
  const kept = (rows: DemoNewsRow[], fixes?: BuildDemoSnapshotInput["fixes"]) => {
    const drops: string[] = [];
    const s = build({ espnRows: roster, newsRows: rows, fixes, onNewsDrop: (d) => drops.push(`${d.row.id}:${d.reason}`) });
    return { items: s.items.filter((i) => i.kind === "x").map((i) => [i.id, i.player, i.team, i.status]), drops };
  };

  it("helpers: surname keys and team names as written", () => {
    expect(surnameKey("Torin Van Brackel")).toBe("van brackel");
    expect(surnameKey("Dorian Quell Jr.")).toBe("quell");
    expect(surnameKey("Quell")).toBeNull();
    expect(teamsNamedIn("Vikings LB Van Brackel")).toEqual(["MIN"]);
    expect(teamsNamedIn("Bears' Quell")).toEqual(["CHI"]);
    expect(teamsNamedIn("the bears and the giants")).toEqual([]);
  });

  it("text names the team + exactly one player on it with that surname → full name and team", () => {
    expect(kept([
      x("x1", "Van Brackel", null, "Vikings LB Van Brackel ruled out"),
      x("x2", "Quell", null, "Bears' Quell (hamstring) questionable"),
    ]).items).toEqual([["x2", "Dorian Quell Jr.", "CHI", "questionable"], ["x1", "Torin Van Brackel", "MIN", "out"]]);
  });

  it("no team named, two on that team, or a team that disagrees with the stored one → existing reason", () => {
    const r = kept([
      x("x1", "Van Brackel", null, "LB Van Brackel ruled out"),
      x("x2", "Fenn", null, "Falcons' Fenn ruled out"),
      x("x3", "Quell", "MIN", "Bears' Quell ruled out"),
      x("x4", "Fenn", null, "Falcons and Saints: Fenn ruled out"),
    ]);
    expect(r.items).toEqual([["x3", "Quell", "MIN", "out"]]); // stored team kept as before, name not changed
    expect(r.drops.sort()).toEqual(["x1:no_team", "x2:no_team", "x4:no_team"]);
  });

  it("fix off → surname rows drop as before", () => {
    expect(kept([x("x1", "Van Brackel", null, "Vikings LB Van Brackel ruled out")], { ...DEMO_FIXES_NONE, team: true, phrases: true }).drops).toEqual(["x1:no_team"]);
  });
});
