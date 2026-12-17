// @vitest-environment node
/**
 * The real export and audit scripts, run on a fixture pipeline.db, for a
 * second week (14) beside an existing Week 7 snapshot file.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const TSX = path.join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const script = (name: string) => path.join(REPO_ROOT, "server", "scripts", name);
const run = (name: string, ...args: string[]) =>
  spawnSync(process.execPath, [TSX, script(name), ...args], { cwd: REPO_ROOT, encoding: "utf-8", timeout: 60_000 });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "demo-export-week-"));
const dbFile = path.join(dir, "pipeline.db");
const week7File = path.join(dir, "nfl-demo-snapshot.json");
const week14File = path.join(dir, "nfl-demo-snapshot-week14.json");
const WEEK7_BYTES = JSON.stringify({ version: 1, league: "NFL", week: 7, clock: "2026-10-25T15:00:00Z", items: [] });

const X_TEXT = "Cowboys WR CeeDee Lamb (ankle) is questionable for Sunday, sources tell me";
const MULTI_TEXT = "Giants rule out Darius Slayton; Malik Nabers questionable";

beforeAll(() => {
  const db = new Database(dbFile);
  db.exec(`
    CREATE TABLE games (id TEXT, league TEXT, home_team TEXT, away_team TEXT, home_team_name TEXT, away_team_name TEXT, game_time TEXT, created_at TEXT);
    CREATE TABLE raw_events (id TEXT, league TEXT, source_id TEXT, event_type TEXT, player TEXT, player_candidate TEXT, team TEXT, received_at TEXT, payload TEXT);
    CREATE TABLE roster_players (league TEXT, full_name TEXT);
  `);
  db.prepare("INSERT INTO games VALUES (?,?,?,?,?,?,?,?)").run("g14", "NFL", "DAL", "NYG", null, null, "2026-12-13T18:00:00Z", "2026-12-01T00:00:00Z");
  const roster = db.prepare("INSERT INTO roster_players VALUES ('NFL', ?)");
  for (const n of ["CeeDee Lamb", "Darius Slayton", "Malik Nabers", "Jaxon Smith-Njigba"]) roster.run(n);
  const ev = db.prepare("INSERT INTO raw_events VALUES (?,?,?,?,?,?,?,?,?)");
  ev.run("e1", "NFL", "espn", "injury_update", "CeeDee Lamb", null, "DAL", "2026-12-12T22:10:00.000Z", JSON.stringify({ designation: "Questionable", body_part: "Ankle" }));
  // X: the adapter's payload shape (x-twitter.ts): author = display name, published_at = tweet created_at.
  const xPayload = (handle: string, name: string, id: string, text: string, published: string) => JSON.stringify({
    headline: text.substring(0, 200), notes: text, source_url: `https://x.com/${handle}/status/${id}`, published_at: published,
    author: name, author_handle: handle, source_types: ["x", "social"], sources: [{ id: `x_${handle.toLowerCase()}`, name, type: "social" }],
  });
  ev.run("x1", "NFL", "x_adamschefter", "injury_update", "CeeDee Lamb", null, "DAL", "2026-12-12T20:49:30.000Z",
    xPayload("AdamSchefter", "Adam Schefter", "111", X_TEXT, "2026-12-12T20:47:00.000Z"));
  ev.run("x2", "NFL", "x_rapsheet", "injury_update", "Malik Nabers", null, "NYG", "2026-12-12T15:00:00.000Z",
    xPayload("RapSheet", "Ian Rapoport", "222", MULTI_TEXT, "2026-12-12T14:58:00.000Z"));
  ev.run("x3", "NFL", "x_rapsheet", "injury_update", "Somebody Else", null, "FLA", "2026-12-12T16:00:00.000Z",
    xPayload("RapSheet", "Ian Rapoport", "333", "Somebody Else ruled out", "2026-12-12T15:59:00.000Z"));
  // After the clock: never in the snapshot.
  ev.run("x4", "NFL", "x_adamschefter", "injury_update", "CeeDee Lamb", null, "DAL", "2026-12-13T17:00:00.000Z",
    xPayload("AdamSchefter", "Adam Schefter", "444", "CeeDee Lamb ruled out", "2026-12-13T16:59:00.000Z"));
  ev.run("r1", "NFL", "rss_rotowire_nfl", "injury_update", "Jaxon Smith", null, "SEA", "2026-12-11T18:00:00.000Z",
    JSON.stringify({ headline: "Jaxon Smith-Njigba ruled out", published_at: "2026-12-11T17:55:00.000Z", source_url: "https://example.com/r1", source_labels: ["RotoWire"] }));
  db.close();
  fs.writeFileSync(week7File, WEEK7_BYTES);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("export a second week (14) beside Week 7", () => {
  it("--week=14 writes its own file, the Week 7 file is untouched", () => {
    const r = run("export-demo-snapshot.ts", dbFile, "--week=14", `--out=${week14File}`);
    expect(r.status, r.stderr).toBe(0);
    const summary = JSON.parse(r.stdout);
    expect(summary).toMatchObject({ week: 14, window: { start: "2026-12-08T11:00:00Z", end: "2026-12-15T11:00:00Z", clock: "2026-12-13T16:00:00Z" } });
    expect(fs.readFileSync(week7File, "utf8")).toBe(WEEK7_BYTES);

    const snap = JSON.parse(fs.readFileSync(week14File, "utf8"));
    expect(snap).toMatchObject({ week: 14, windowStart: "2026-12-08T11:00:00Z", windowEnd: "2026-12-15T11:00:00Z", clock: "2026-12-13T16:00:00Z" });
    expect(snap.games.map((g: any) => g.id)).toEqual(["g14"]);
  });

  it("X rows: posted time as stored, display name as the source name, no post text", () => {
    const snap = JSON.parse(fs.readFileSync(week14File, "utf8"));
    const x1 = snap.items.find((i: any) => i.id === "x1");
    expect(x1).toMatchObject({ kind: "x", player: "CeeDee Lamb", team: "DAL", status: "questionable", lifecycle: "Reported",
      postedAt: "2026-12-12T20:47:00.000Z", spottedAt: "2026-12-12T20:49:30.000Z", link: "https://x.com/AdamSchefter/status/111", summary: "Questionable (ankle)" });
    // The same fields per row as Week 7 (DemoItem) plus credits (handles only): nothing added that could hold text.
    expect(x1.credits).toEqual([]);
    expect(Object.keys(x1).sort()).toEqual(["credits", "id", "kind", "lifecycle", "link", "player", "playerId", "playerSourceCount", "postedAt",
      "sourceId", "spottedAt", "status", "statusLabel", "statusSourceCount", "summary", "team"]);
    expect(snap.sources.find((s: any) => s.id === "x_adamschefter")).toMatchObject({ name: "Adam Schefter", handle: "AdamSchefter" });
    expect(snap.items.find((i: any) => i.id === "x4")).toBeUndefined(); // after the clock
    const json = fs.readFileSync(week14File, "utf8");
    for (const t of [X_TEXT, "sources tell me", MULTI_TEXT, "rule out Darius", "Smith-Njigba ruled out"]) expect(json.toLowerCase()).not.toContain(t.toLowerCase());
    // a short headline (<= 30 chars, <= 4 words) is not a body-part tag
    expect(snap.items.find((i: any) => i.id === "r1")?.summary).toBe("Out");
  });

  it("refuses to write a Week 14 export over the Week 7 file", () => {
    const r = run("export-demo-snapshot.ts", dbFile, "--week=14", `--out=${week7File}`);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/holds Week 7, not Week 14/);
    expect(fs.readFileSync(week7File, "utf8")).toBe(WEEK7_BYTES);
  });

  it("audit --week=14: summary counts and the check-by-hand lists", () => {
    const r = run("audit-demo-snapshot.ts", dbFile, "--week=14");
    expect(r.status, r.stderr).toBe(0);
    const out = r.stdout;
    expect(out).toContain("# Week 14 demo audit (clock 2026-12-13T16:00:00Z");
    expect(out).toMatch(/\| &nbsp;&nbsp;ESPN \| 1 \|/);
    expect(out).toMatch(/\| &nbsp;&nbsp;RSS \| 1 \|/);
    expect(out).toMatch(/\| &nbsp;&nbsp;X \| 2 \|/);
    expect(out).toMatch(/\| Items with a real posted time \| 3 \(X 2, RSS 1;/);
    expect(out).toMatch(/\| Players with 2\+ sources \| 1 \|/);
    expect(out).toMatch(/\| Players whose earliest row is an X post \| 2 \|/);
    expect(out).toMatch(/\| Adam Schefter \| @AdamSchefter \| 1 \|/);
    expect(out).toMatch(/multi-player headline.*: 1/);
    expect(out).toMatch(/\| x_rapsheet \| Malik Nabers \| NYG \| Questionable \| also names Darius Slayton/);
    expect(out).toMatch(/truncated hyphenated names: 1/);
    expect(out).toMatch(/\| rss_rotowire_nfl \| Jaxon Smith \| SEA \| Out \| text has "Jaxon Smith-Njigba"/);
    expect(out).toMatch(/junk player names: 1/); // "Jaxon Smith" is on no roster
    expect(out).toMatch(/Non-NFL team codes stored on this week's rows: 1 codes, 1 rows/);
    expect(out).toMatch(/\| FLA \| 1 \| 1 \| 0 \| 0 \|/);
  });
});
