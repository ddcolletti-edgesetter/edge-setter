// @vitest-environment node
/**
 * The real audit script's Week 14 fixes section on a fixture pipeline.db.
 * Every player and text here is invented.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const TSX = path.join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "demo-audit-fixes-"));
const dbFile = path.join(dir, "pipeline.db");

beforeAll(() => {
  const db = new Database(dbFile);
  db.exec(`
    CREATE TABLE games (id TEXT, league TEXT, home_team TEXT, away_team TEXT, home_team_name TEXT, away_team_name TEXT, game_time TEXT, created_at TEXT);
    CREATE TABLE raw_events (id TEXT, league TEXT, source_id TEXT, event_type TEXT, player TEXT, player_candidate TEXT, team TEXT, received_at TEXT, payload TEXT);
  `);
  const ev = db.prepare("INSERT INTO raw_events VALUES (?,?,?,?,?,?,?,?,?)");
  const espn = (id: string, player: string, team: string, at: string) =>
    ev.run(id, "NFL", "espn", "injury_update", player, null, team, at, JSON.stringify({ designation: "Questionable" }));
  const rss = (id: string, player: string, team: string | null, at: string, headline: string) =>
    ev.run(id, "NFL", "rss_rotowire_nfl", "injury_update", player, null, team, at,
      JSON.stringify({ headline, published_at: at, source_url: `https://example.com/${id}`, source_labels: ["RotoWire"] }));
  espn("e1", "Pell Varga", "WSH", "2026-12-09T15:00:00Z");
  espn("e2", "Torin Van Brackel", "MIN", "2026-12-09T15:00:00Z");
  espn("e3", "Kip Ostrow", "MIA", "2026-12-09T15:00:00Z");
  espn("e4", "Kip Ostrow", "JAX", "2026-12-10T15:00:00Z");
  rss("r1", "Pell Varga", "WASH", "2026-12-10T16:00:00Z", "Pell Varga ruled out Sunday");          // team fix
  rss("r2", "Rook Ashby", "CAR", "2026-12-10T17:00:00Z", "Rook Ashby set to miss Sunday's game");  // phrase fix
  rss("r3", "Van Brackel", null, "2026-12-10T18:00:00Z", "Vikings LB Van Brackel ruled out");     // surname fix
  rss("r4", "Kip Ostrow", "FLA", "2026-12-10T19:00:00Z", "Kip Ostrow ruled out");                 // ambiguous
  rss("r5", "Zane Quill", "CAR", "2026-12-10T20:00:00Z", "Zane Quill questionable");              // kept before and after
  db.close();
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("audit: Week 14 fixes section", () => {
  it("before/after counts, rows each fix added, newly kept rows, code lookups, trace", () => {
    const r = spawnSync(process.execPath, [TSX, path.join(REPO_ROOT, "server", "scripts", "audit-demo-snapshot.ts"), dbFile, "--week=14", "--trace=Van Brackel,Ashby,Ostrow"],
      { cwd: REPO_ROOT, encoding: "utf-8", timeout: 60_000 });
    expect(r.status, r.stderr).toBe(0);
    const out = r.stdout;
    expect(out).toContain("## Week 14 parser fixes: before and after");
    expect(out).toMatch(/\| before \(no fixes\) \| 4 \| 1 \| 0 \| 1 \| 4 \| — \|/);
    expect(out).toMatch(/\| \+ team lookup \| 4 \| 2 \| 0 \| 2 \| 3 \| 1 \|/);
    expect(out).toMatch(/\| \+ phrases \| 4 \| 3 \| 0 \| 3 \| 2 \| 1 \|/);
    expect(out).toMatch(/\| \+ surname \| 4 \| 4 \| 0 \| 4 \| 1 \| 1 \|/);
    expect(out).toMatch(/\| \+ designated to return \(after, all fixes\) \| 4 \| 4 \| 0 \| 4 \| 1 \| 0 \|/);
    expect(out).toContain("Each fix alone (from \"before\"): team +1, phrases +1, surname +1, designatedReturn +0.");
    expect(out).toContain("### Newly kept rows: 3");
    expect(out).toMatch(/\| rss_rotowire_nfl \| Pell Varga \| WASH → WSH \| no_team \| Out \| \+ team lookup \| Pell Varga ruled out Sunday \|/);
    expect(out).toMatch(/\| rss_rotowire_nfl \| Rook Ashby \| CAR \| no_status \| Out \| \+ phrases \|/);
    expect(out).toMatch(/\| rss_rotowire_nfl \| Van Brackel → Torin Van Brackel \| \(blank\) → MIN \| no_team \| Out \| \+ surname/);
    expect(out).toContain("### Rows kept before and left out now: 0");
    expect(out).toMatch(/\| WASH \| → WSH \| 1 \|/);
    expect(out).toMatch(/\| FLA \| ambiguous \(JAX\/MIA\) \| 1 \|/);
    expect(out).toContain("### Trace: van brackel, ashby, ostrow");
    expect(out).toMatch(/\| rss_rotowire_nfl \| Kip Ostrow \| FLA \| left out: no_team \| left out: ambiguous_team \|/);
    expect(out).toMatch(/\| rss_rotowire_nfl \| Van Brackel \| — \| left out: no_team \| kept: Torin Van Brackel \(MIN\) Out, Reported \|/);
    expect(out).toMatch(/\| 2026-12-09T15:00:00Z \| Torin Van Brackel \| MIN \| Questionable \| yes: Questionable \|/);
  });
});
