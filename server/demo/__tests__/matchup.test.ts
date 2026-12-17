// @vitest-environment node
/**
 * Replay demo Matchup data (Stage 1). Invented players and invented stats only:
 * no nflverse data in the repo.
 */
import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";
import { spawnSync } from "child_process";
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildDemoMatchup,
  easternToUtc,
  kickoffBoundFor,
  nameKey,
  parseOverrides,
  pickPregameLine,
  type MatchupInputs,
  type OddsRowIn,
} from "../matchup/build-matchup";
import { parseCsv } from "../matchup/nflverse";
import { readStoredOdds } from "../matchup/read-odds";
import type { CsvRow } from "../matchup/nflverse";

const CLOCK = "2026-12-13T16:00:00Z";
const KICK = "2026-12-13T18:00:00Z";

// ── invented data ──────────────────────────────────────────────────────────

type P = { id: string; name: string; pos: string; team: string };
const QB_A: P = { id: "00-0000001", name: "Avery Quill", pos: "QB", team: "MIN" };
const QB_A2: P = { id: "00-0000002", name: "Bram Tollet", pos: "QB", team: "MIN" };
const RB_A: P = { id: "00-0000003", name: "Cato Rennick", pos: "RB", team: "MIN" };
const RB_A2: P = { id: "00-0000004", name: "Dax Morrow Jr.", pos: "RB", team: "MIN" };
const WR_A: P = { id: "00-0000005", name: "Eli Strand", pos: "WR", team: "MIN" };
const WR_A2: P = { id: "00-0000006", name: "Finn Harrow", pos: "WR", team: "MIN" };
const QB_B: P = { id: "00-0000011", name: "Gus Pell", pos: "QB", team: "NE" };
const RB_B: P = { id: "00-0000012", name: "Hal Wren", pos: "RB", team: "NE" };
const RB_B2: P = { id: "00-0000013", name: "Ivo Lark", pos: "RB", team: "NE" };
const WR_B: P = { id: "00-0000014", name: "Jory Fenn", pos: "WR", team: "NE" };
const WR_B2: P = { id: "00-0000015", name: "Kip Vale", pos: "WR", team: "NE" };

const opp = (team: string, week: number) => (team === "MIN" ? ["DET", "GB", "CHI"][week % 3] : ["NYJ", "BUF", "MIA"][week % 3]);

function statRow(p: P, week: number, s: Partial<Record<"attempts" | "passing_yards" | "carries" | "rushing_yards" | "targets" | "receiving_yards", number>>, extra: Partial<CsvRow> = {}): CsvRow {
  return {
    player_id: p.id, player_display_name: p.name, position: p.pos, season: "2026", week: String(week), season_type: "REG",
    game_id: `2026_${String(week).padStart(2, "0")}_${p.team}_${opp(p.team, week)}`, team: p.team, opponent_team: opp(p.team, week),
    attempts: String(s.attempts ?? 0), passing_yards: String(s.passing_yards ?? 0), carries: String(s.carries ?? 0),
    rushing_yards: String(s.rushing_yards ?? 0), targets: String(s.targets ?? 0), receiving_yards: String(s.receiving_yards ?? 0),
    ...extra,
  };
}

function playerWeek(): CsvRow[] {
  const rows: CsvRow[] = [];
  for (let w = 1; w <= 13; w++) {
    if (w === 6) continue; // MIN bye
    rows.push(statRow(QB_A, w, { attempts: w === 2 ? 4 : 30, passing_yards: 200 + w }));
    rows.push(statRow(RB_A, w, { carries: w >= 11 ? 4 : 15, rushing_yards: 60 + w }));
    if (w >= 11) rows.push(statRow(RB_A2, w, { carries: 18, rushing_yards: 90 }));
    if (w !== 9) rows.push(statRow(WR_A, w, { targets: w === 3 ? 2 : 8, receiving_yards: 70 + w }));
    rows.push(statRow(WR_A2, w, { targets: 5, receiving_yards: 40 }));
    rows.push(statRow(QB_B, w, { attempts: 28, passing_yards: 240 }));
    rows.push(statRow(RB_B, w, { carries: 12, rushing_yards: 50 }));
    rows.push(statRow(RB_B2, w, { carries: 12, rushing_yards: 45 }));
    rows.push(statRow(WR_B, w, { targets: 7, receiving_yards: 66 }));
    if (w >= 12) rows.push(statRow(WR_B2, w, { targets: 12, receiving_yards: 80 }));
  }
  rows.push(statRow(QB_A2, 13, { attempts: 3, passing_yards: 20 }));
  // Week 14 and a postseason row: never used.
  rows.push(statRow(QB_A, 14, { attempts: 40, passing_yards: 999 }));
  rows.push(statRow(QB_A, 13, { attempts: 40, passing_yards: 888 }, { season_type: "POST" }));
  return rows;
}

function teamWeek(): CsvRow[] {
  const rows: CsvRow[] = [];
  for (let w = 1; w <= 13; w++) {
    for (const team of ["MIN", "NE"]) {
      if (team === "MIN" && w === 6) continue;
      rows.push({ season: "2026", week: String(w), season_type: "REG", game_id: `g${team}${w}`, team, opponent_team: opp(team, w), passing_yards: "200", sack_yards_lost: "10", rushing_yards: "100" });
    }
  }
  // What NE's and MIN's opponents gained against them (the defense numbers).
  rows.push({ season: "2026", week: "4", season_type: "REG", game_id: "x1", team: "DET", opponent_team: "NE", passing_yards: "300", sack_yards_lost: "20", rushing_yards: "120" });
  rows.push({ season: "2026", week: "5", season_type: "REG", game_id: "x2", team: "GB", opponent_team: "NE", passing_yards: "250", sack_yards_lost: "0", rushing_yards: "80" });
  rows.push({ season: "2026", week: "14", season_type: "REG", game_id: "x3", team: "GB", opponent_team: "NE", passing_yards: "999", sack_yards_lost: "0", rushing_yards: "999" });
  rows.push({ season: "2026", week: "4", season_type: "REG", game_id: "x4", team: "CHI", opponent_team: "MIN", passing_yards: "210", sack_yards_lost: null, rushing_yards: "90" });
  return rows;
}

const depthRow = (dt: string, team: string, p: P | { id: string; name: string }, pos: string, rank: number, slot = pos): CsvRow =>
  ({ dt, team, player_name: p.name, gsis_id: p.id, pos_abb: pos, pos_slot: slot, pos_rank: String(rank) });

function depth(): CsvRow[] {
  return [
    // Older chart (ignored: a newer one before the clock exists).
    depthRow("2026-12-01", "MIN", QB_A2, "QB", 1),
    depthRow("2026-12-12", "MIN", QB_A, "QB", 1),
    depthRow("2026-12-12", "MIN", QB_A2, "QB", 2),
    depthRow("2026-12-12", "MIN", RB_A, "RB", 1), // last-3 leader is RB_A2 → disagree
    // ESPN format: pos_rank runs across the WR slots (1, 2, 8); the top of each slot starts.
    depthRow("2026-12-12", "MIN", WR_A2, "WR", 1, "1"),
    depthRow("2026-12-12", "MIN", WR_A, "WR", 2, "2"), // targets leader, a starter but not "rank 1"
    // After the clock: never used.
    depthRow("2026-12-14", "MIN", QB_A2, "QB", 1),
    depthRow("2026-12-12", "NE", QB_B, "QB", 1),
    depthRow("2026-12-12", "NE", RB_B, "RB", 1), // RB_B and RB_B2 tie on carries
    depthRow("2026-12-12", "NE", WR_B, "WR", 1, "1"),
    depthRow("2026-12-12", "NE", WR_B2, "WR", 4, "1"), // backup behind WR_B in slot 1
  ];
}

const roster: CsvRow[] = [
  { team: "MIN", position: "WR", full_name: WR_A.name, gsis_id: WR_A.id, pfr_id: "StraEl00" },
  { team: "MIN", position: "QB", full_name: QB_A.name, gsis_id: QB_A.id, pfr_id: "QuilAv00" },
];

function snaps(): CsvRow[] {
  const rows: CsvRow[] = [];
  for (let w = 1; w <= 13; w++) {
    if (w === 6) continue;
    rows.push({ game_id: `s${w}`, season: "2026", game_type: "REG", week: String(w), player: WR_A.name, pfr_player_id: "StraEl00", position: "WR", team: "MIN", opponent: opp("MIN", w), offense_snaps: "40" });
  }
  return rows;
}

const games = [{ id: "NFL_2026-12-13_NE_MIN", home: "MIN", away: "NE", kickoff: KICK }];

function inputs(over: Partial<MatchupInputs> = {}): MatchupInputs {
  return {
    season: 2026, week: 14, clock: CLOCK, generatedAt: "2026-12-16T00:00:00Z",
    games, playerWeek: playerWeek(), teamWeek: teamWeek(), depth: depth(), snaps: snaps(), roster,
    snapshotItems: [
      { id: "i1", player: "Eli Strand", team: "MIN", status: "questionable", statusLabel: "Questionable", spottedAt: "2026-12-12T20:00:00Z" },
      { id: "i0", player: "Eli Strand", team: "MIN", status: "limited", statusLabel: "Limited in practice", spottedAt: "2026-12-11T20:00:00Z" },
      { id: "i2", player: "Avery Quill", team: "MIN", status: "out", statusLabel: "Out", spottedAt: "2026-12-13T17:00:00Z" }, // after the clock
      { id: "i3", player: "Dax Morrow", team: "MIN", status: "questionable", statusLabel: "Questionable", spottedAt: "2026-12-12T10:00:00Z" },
    ],
    overrides: [],
    lines: new Map(),
    ...over,
  };
}

const side = (r: ReturnType<typeof buildDemoMatchup>, team: string) => r.file.games[0].sides.find((s) => s.team === team)!;
const player = (r: ReturnType<typeof buildDemoMatchup>, team: string, slot: string) => side(r, team).players.find((p) => p.slot === slot);

// ── key players ────────────────────────────────────────────────────────────

describe("key players: depth chart and last-3 leader must agree", () => {
  const r = buildDemoMatchup(inputs());

  it("QB1 on the depth chart (latest on or before the clock) who also led attempts is chosen", () => {
    const qb = player(r, "MIN", "QB")!;
    expect(qb.name).toBe("Avery Quill");
    expect(qb.chosenBy).toBe("depth_chart_and_last3");
    const why = r.review.teams.find((t) => t.team === "MIN")!.slots.find((s) => s.slot === "QB")!.why;
    expect(why).toContain("2026-12-12");
    expect(why).toContain("weeks 11, 12, 13");
  });

  it("disagreement leaves the slot empty and names both players", () => {
    expect(player(r, "MIN", "RB")).toBeUndefined();
    const e = r.review.emptySlots.find((x) => x.team === "MIN" && x.slot === "RB")!;
    expect(e.reason).toContain("Cato Rennick");
    expect(e.reason).toContain("Dax Morrow Jr.");
    expect(side(r, "MIN").emptySlots).toEqual([{ slot: "RB", reason: e.reason }]);
  });

  it("WR: the targets leader is chosen when the depth chart lists him as a starter (top of any WR slot)", () => {
    expect(player(r, "MIN", "WR")!.name).toBe("Eli Strand");
    expect(r.review.teams.find((t) => t.team === "MIN")!.slots.find((s) => s.slot === "WR")!.why).toContain("starting WR");
  });

  it("WR: a backup who leads targets leaves the slot empty", () => {
    expect(player(r, "NE", "WR")).toBeUndefined();
    const e = r.review.emptySlots.find((x) => x.team === "NE" && x.slot === "WR")!.reason;
    expect(e).toContain("starting WRs = Jory Fenn");
    expect(e).toContain("Kip Vale (24)");
  });

  it("a tie for the last-3 lead leaves the slot empty", () => {
    expect(player(r, "NE", "RB")).toBeUndefined();
    expect(r.review.emptySlots.find((x) => x.team === "NE" && x.slot === "RB")!.reason).toContain("tied");
  });

  it("no depth chart before the clock: every slot empty", () => {
    const only = buildDemoMatchup(inputs({ depth: depth().map((d) => ({ ...d, dt: "2026-12-14" })) }));
    expect(only.review.emptySlots).toHaveLength(6);
    expect(only.review.emptySlots[0].reason).toContain("no depth chart");
  });
});

describe("overrides file", () => {
  it("an override fills a slot the rule left empty", () => {
    const r = buildDemoMatchup(inputs({ overrides: [{ team: "MIN", slot: "RB", player: "Dax Morrow Jr." }] }));
    const rb = player(r, "MIN", "RB")!;
    expect(rb.name).toBe("Dax Morrow Jr.");
    expect(rb.chosenBy).toBe("override");
  });

  it("an override naming nobody leaves the slot empty; one for a team off the slate is listed as unused", () => {
    const r = buildDemoMatchup(inputs({ overrides: [{ team: "MIN", slot: "QB", player: "Nobody Atall" }, { team: "KC", slot: "QB", player: "X" }] }));
    expect(player(r, "MIN", "QB")).toBeUndefined();
    expect(r.review.emptySlots.find((x) => x.team === "MIN" && x.slot === "QB")!.reason).toContain("Nobody Atall");
    expect(r.review.overridesUnused).toEqual([{ team: "KC", slot: "QB", player: "X" }]);
  });

  it("parseOverrides checks team, slot, player and duplicates", () => {
    const { overrides, errors } = parseOverrides([
      { team: "was", slot: "qb", player: "A B" },
      { team: "ZZZ", slot: "QB", player: "A" },
      { team: "MIN", slot: "TE", player: "A" },
      { team: "MIN", slot: "QB" },
      { team: "WSH", slot: "QB", player: "C D" },
    ]);
    expect(overrides).toEqual([{ team: "WSH", slot: "QB", player: "A B" }]);
    expect(errors).toHaveLength(4);
    expect(parseOverrides({}).errors[0]).toContain("array");
  });
});

// ── game logs ──────────────────────────────────────────────────────────────

describe("game log and role filter", () => {
  const r = buildDemoMatchup(inputs());

  it("weeks 1-13 regular season only; a game counts only when the role filter is met", () => {
    const qb = player(r, "MIN", "QB")!;
    expect(qb.log.map((l) => l.week)).toEqual([1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13]);
    expect(qb.log.find((l) => l.week === 2)).toMatchObject({ counted: false, volume: 4, yards: 202 });
    expect(qb.n).toBe(11);
    expect(qb.log.some((l) => l.yards === 999 || l.yards === 888)).toBe(false);
    expect(qb.roleFilter).toMatchObject({ volume: "attempts", min: 10, label: "Games with at least 10 pass attempts" });
  });

  it("snap counts add the game with no recorded stats, not counted; denominator games_with_snaps", () => {
    const wr = player(r, "MIN", "WR")!;
    expect(wr.denominator).toBe("games_with_snaps");
    const w9 = wr.log.find((l) => l.week === 9)!;
    expect(w9).toMatchObject({ yards: 0, volume: 0, counted: false });
    expect(w9.note).toContain("no recorded stats");
    expect(wr.log.find((l) => l.week === 3)!.counted).toBe(false); // 2 targets
    expect(wr.n).toBe(10);
  });

  it("no snap join: denominator games_with_recorded_stats", () => {
    expect(player(r, "NE", "QB")!.denominator).toBe("games_with_recorded_stats");
    const noSnaps = buildDemoMatchup(inputs({ snaps: null }));
    expect(player(noSnaps, "MIN", "WR")!.denominator).toBe("games_with_recorded_stats");
    expect(player(noSnaps, "MIN", "WR")!.log.some((l) => l.week === 9)).toBe(false);
  });

  it("snap file that stops before the last week: recorded stats only", () => {
    const short = buildDemoMatchup(inputs({ snaps: snaps().filter((s) => Number(s.week) <= 12) }));
    expect(player(short, "MIN", "WR")!.denominator).toBe("games_with_recorded_stats");
  });
});

// ── opponent numbers ───────────────────────────────────────────────────────

describe("opponent yards allowed", () => {
  const r = buildDemoMatchup(inputs());
  it("per game through Week 13 with n; gross label where it differs from net", () => {
    const vsNe = side(r, "MIN").opponentAllowed!;
    expect(vsNe).toEqual({
      team: "NE", n: 2, passYardsPerGameGross: 275, passYardsPerGameNet: 265, passYardsLabel: "gross", rushYardsPerGame: 100,
    });
  });
  it("net unknown when the sack yards column is empty: still labelled gross", () => {
    const vsMin = side(r, "NE").opponentAllowed!;
    expect(vsMin).toMatchObject({ team: "MIN", n: 1, passYardsPerGameNet: null, passYardsLabel: "gross" });
    expect(r.review.opponentPassLabel).toEqual({ gross: 1, net: 0, netUnknown: 1 });
  });
});

// ── injury flag ────────────────────────────────────────────────────────────

describe("injury flag from the Week snapshot", () => {
  const r = buildDemoMatchup(inputs({ overrides: [{ team: "MIN", slot: "RB", player: "Dax Morrow Jr." }] }));
  it("latest status at or before the clock", () => {
    expect(player(r, "MIN", "WR")!.injury).toEqual({ status: "questionable", statusLabel: "Questionable", itemId: "i1", spottedAt: "2026-12-12T20:00:00Z" });
  });
  it("a row after the clock is ignored: none on record", () => {
    expect(player(r, "MIN", "QB")!.injury).toBeNull();
  });
  it("matches a name without its suffix and counts how each was matched", () => {
    expect(player(r, "MIN", "RB")!.injury!.itemId).toBe("i3");
    expect(r.review.injuryMatch.nameWithoutSuffix).toBe(1);
    expect(nameKey("Dax Morrow Jr.")).toBe(nameKey("Dax  Morrow"));
  });
});

// ── the line ───────────────────────────────────────────────────────────────

const odds = (at: string, spread: number | null, total: number | null, book = "pinnacle"): OddsRowIn =>
  ({ sportsbook: book, market_source: "the_odds_api", spread_line: spread, spread_team: spread == null ? null : "MIN", total_line: total, snapshot_at: at });

describe("last stored line before kickoff", () => {
  it("never uses a row at or after kickoff (in-play)", () => {
    const r = pickPregameLine([
      odds("2026-12-12T12:00:00.000Z", -3.5, 44.5),
      odds("2026-12-13T17:30:00.000Z", -4.5, null, "draftkings"),
      odds("2026-12-13T18:00:00.000Z", -10, 50),
      odds("2026-12-13T19:10:00.000Z", -14, 52),
    ], KICK, CLOCK);
    expect(r.line!.spread).toMatchObject({ line: -4.5, sportsbook: "draftkings", storedAt: "2026-12-13T17:30:00.000Z", afterClock: true });
    expect(r.line!.total).toMatchObject({ line: 44.5, sportsbook: "pinnacle", afterClock: false });
    expect(r.line!.spreadTeam).toBe("MIN");
    expect(r.inPlayExcluded).toBe(2);
  });

  it("says why when there is no usable row", () => {
    expect(pickPregameLine([], KICK, CLOCK).missing).toBe("no stored odds rows for this game");
    expect(pickPregameLine([odds("2026-12-13T18:05:00Z", -3, 40)], KICK, CLOCK).missing).toContain("at or after kickoff");
    expect(pickPregameLine([odds("2026-12-13T10:00:00Z", null, null)], KICK, CLOCK).missing).toContain("no spread or total");
  });

  it("the kickoff bound is the earlier of stored and nflverse kickoffs", () => {
    const schedule: CsvRow[] = [{ game_id: "x", season: "2026", game_type: "REG", week: "14", gameday: "2026-12-13", gametime: "12:30", away_team: "NE", home_team: "MIN" }];
    const b = kickoffBoundFor(games[0], schedule, 2026, 14);
    expect(b.nflverse).toBe("2026-12-13T17:30:00.000Z");
    expect(b.bound).toBe("2026-12-13T17:30:00.000Z");
    expect(pickPregameLine([odds("2026-12-13T17:45:00Z", -4, 41)], b.bound, CLOCK).line).toBeNull();
    expect(kickoffBoundFor(games[0], [], 2026, 14)).toEqual({ bound: "2026-12-13T18:00:00.000Z", nflverse: null });
  });

  it("Eastern time to UTC across daylight saving", () => {
    expect(easternToUtc("2026-12-13", "13:00")).toBe("2026-12-13T18:00:00.000Z");
    expect(easternToUtc("2026-10-25", "13:00")).toBe("2026-10-25T17:00:00.000Z");
    expect(easternToUtc("bad", "13:00")).toBeNull();
  });

  it("the builder lists games with no line", () => {
    const r = buildDemoMatchup(inputs());
    expect(r.file.games[0].line).toBeNull();
    expect(r.review.lineMissing).toEqual([{ gameId: games[0].id, reason: "no stored odds rows for this game" }]);
  });
});

describe("file shape", () => {
  it("stores the role filters, through week and attribution", () => {
    const { file } = buildDemoMatchup(inputs());
    expect(file).toMatchObject({ version: 1, week: 14, throughWeek: 13, clock: CLOCK });
    expect(file.roleFilters.RB).toMatchObject({ volume: "carries", min: 5 });
    expect(file.roleFilters.TE).toMatchObject({ volume: "targets", min: 3 });
    expect(file.attribution).toBe("Stats: nflverse (CC BY 4.0). Snap counts: Pro Football Reference.");
    expect(file.games[0].sides.map((s) => s.team)).toEqual(["NE", "MIN"]);
  });
});

describe("CSV parsing", () => {
  it("quotes, embedded commas and newlines, NA and blanks", () => {
    const { rows, missing } = parseCsv('a,b,c\n1,"x, y",NA\n2,"line\none",\n', ["a", "b", "c", "d"]);
    expect(rows).toEqual([{ a: "1", b: "x, y", c: null, d: null }, { a: "2", b: "line\none", c: null, d: null }]);
    expect(missing).toEqual(["d"]);
  });
});

// ── DB reader and the real script ──────────────────────────────────────────

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "demo-matchup-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function makeDb(file: string, withOdds: boolean) {
  const db = new Database(file);
  db.exec("CREATE TABLE games (id TEXT)");
  if (withOdds) {
    db.exec(`CREATE TABLE odds_snapshots (id TEXT, game_id TEXT, league TEXT, sportsbook TEXT, market_source TEXT, spread_line REAL, spread_team TEXT,
      total_line REAL, moneyline_home REAL, moneyline_away REAL, source_game_id TEXT, snapshot_at TEXT, created_at TEXT)`);
    const ins = db.prepare("INSERT INTO odds_snapshots (id, game_id, league, sportsbook, market_source, spread_line, spread_team, total_line, snapshot_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)");
    ins.run("o1", games[0].id, "NFL", "pinnacle", "the_odds_api", -3.5, "MIN", 44.5, "2026-12-13T15:00:00.000Z", "2026-12-13T15:00:00.000Z");
    ins.run("o2", games[0].id, "NFL", "pinnacle", "the_odds_api", -9.5, "MIN", 51.5, "2026-12-13T19:00:00.000Z", "2026-12-13T19:00:00.000Z");
  }
  db.close();
}

describe("readStoredOdds", () => {
  it("reads every row for the game; no table → tableExists false", () => {
    const a = path.join(tmp, "a.db");
    const b = path.join(tmp, "b.db");
    makeDb(a, true);
    makeDb(b, false);
    const got = readStoredOdds(a, [games[0].id, "other"]);
    expect(got.tableExists).toBe(true);
    expect(got.byGame.get(games[0].id)).toHaveLength(2);
    expect(got.byGame.get("other")).toEqual([]);
    expect(readStoredOdds(b, [games[0].id]).tableExists).toBe(false);
  });
});

describe("export-demo-matchup script (nflverse files from a cache folder, no network)", () => {
  const REPO_ROOT = path.resolve(__dirname, "../../..");
  const TSX = path.join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [TSX, path.join(REPO_ROOT, "server", "scripts", "export-demo-matchup.ts"), ...args], { cwd: REPO_ROOT, encoding: "utf-8", timeout: 60_000 });

  const cache = path.join(tmp, "cache");
  const snapFile = path.join(tmp, "nfl-demo-snapshot-week14.json");
  const out = path.join(tmp, "nfl-demo-matchup-week14.json");
  const overridesFile = path.join(tmp, "overrides.json");
  const dbWith = path.join(tmp, "with.db");
  const dbWithout = path.join(tmp, "without.db");

  const toCsv = (rows: CsvRow[]) => {
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    return [cols.join(","), ...rows.map((r) => cols.map((c) => r[c] ?? "NA").join(","))].join("\n");
  };
  const gz = (name: string, rows: CsvRow[]) => fs.writeFileSync(path.join(cache, name), zlib.gzipSync(toCsv(rows)));

  fs.mkdirSync(cache, { recursive: true });
  gz("stats_player_week_2026.csv.gz", playerWeek());
  gz("stats_team_week_2026.csv.gz", teamWeek());
  gz("games.csv.gz", [{ game_id: "x", season: "2026", game_type: "REG", week: "14", gameday: "2026-12-13", gametime: "13:00", away_team: "NE", home_team: "MIN" }]);
  gz("depth_charts_2026.csv.gz", depth());
  gz("snap_counts_2026.csv.gz", snaps());
  gz("roster_2026.csv.gz", roster);
  fs.writeFileSync(snapFile, JSON.stringify({
    version: 1, league: "NFL", week: 14, clock: CLOCK, windowStart: "", windowEnd: "", generatedAt: "", teams: [], sources: [], players: [],
    games: [{ id: games[0].id, home: { code: "MIN", name: "" }, away: { code: "NE", name: "" }, kickoff: KICK, statusChangeCount: 0 }],
    items: inputs().snapshotItems.map((i) => ({ ...i, playerId: "", kind: "espn", summary: "", sourceId: "espn", postedAt: null, link: null })),
  }));
  fs.writeFileSync(overridesFile, JSON.stringify([{ team: "MIN", slot: "RB", player: "Cato Rennick" }]));
  makeDb(dbWith, true);
  makeDb(dbWithout, false);
  const base = (db: string) => [db, "--week=14", `--snapshot=${snapFile}`, `--cache=${cache}`, `--overrides=${overridesFile}`];

  it("writes the file and prints the review", () => {
    const r = run(...base(dbWith), `--out=${out}`);
    expect(r.status, r.stderr).toBe(0);
    const file = JSON.parse(fs.readFileSync(out, "utf8"));
    expect(file.week).toBe(14);
    expect(file.games[0].line.spread).toMatchObject({ line: -3.5, storedAt: "2026-12-13T15:00:00.000Z" });
    expect(file.games[0].line.total.line).toBe(44.5);
    expect(r.stdout).toContain("KEY PLAYERS (every team):");
    expect(r.stdout).toContain("RB: Cato Rennick");
    expect(r.stdout).toContain("override file");
    expect(r.stdout).toContain("NE RB: ");
    expect(r.stdout).toContain("GAME LOGS TO CHECK AGAINST ESPN");
    expect(r.stdout).toContain("odds rows at or after kickoff left out: 1");
  });

  it("no odds table: says so and leaves the line out", () => {
    const out2 = path.join(tmp, "no-odds.json");
    const r = run(...base(dbWithout), `--out=${out2}`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("STOPPED: the DB has no odds_snapshots table");
    expect(JSON.parse(fs.readFileSync(out2, "utf8")).games[0].line).toBeNull();
  });

  it("refuses an --out inside the repo, a file for another week, and a file that is not a Matchup file", () => {
    expect(run(...base(dbWith), `--out=${path.join(REPO_ROOT, "matchup.json")}`).status).toBe(2);
    expect(fs.existsSync(path.join(REPO_ROOT, "matchup.json"))).toBe(false);
    const other = path.join(tmp, "other-week.json");
    fs.writeFileSync(other, JSON.stringify({ week: 13, roleFilters: {} }));
    const r = run(...base(dbWith), `--out=${other}`);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("holds Week 13");
    const r2 = run(...base(dbWith), `--out=${snapFile}`);
    expect(r2.status).toBe(2);
    expect(r2.stderr).toContain("not a demo Matchup file");
  });
});
