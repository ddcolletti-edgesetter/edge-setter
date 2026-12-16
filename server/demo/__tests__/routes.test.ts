// @vitest-environment node
import fs from "fs";
import os from "os";
import path from "path";
import http from "http";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDemoSnapshot } from "../build-snapshot";
import { DEMO_LATEST_LIMIT, createDemoRouter, createSnapshotLoader, isDemoEnabled, registerDemoRoutes } from "../routes";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "demo-routes-"));
const snapPath = path.join(dir, "snap.json");
const espnRows = Array.from({ length: 14 }, (_, i) => ({
  id: `e${i}`, player: `Player ${String.fromCharCode(65 + i)}`, team: "DAL",
  received_at: `2026-10-2${1 + (i % 4)}T1${i % 10}:00:00Z`, designation: "OUT", body_part: null,
}));
fs.writeFileSync(snapPath, JSON.stringify(buildDemoSnapshot({
  week: 7, windowStart: "2026-10-20T10:00:00Z", windowEnd: "2026-10-27T10:00:00Z", clock: "2026-10-25T15:00:00Z",
  generatedAt: "2026-12-12T00:00:00Z",
  games: [{ id: "g1", home_team: "DAL", away_team: "WSH", home_team_name: null, away_team_name: null, game_time: "2026-10-25T17:00:00Z", created_at: "2026-10-15T00:00:00Z" }],
  espnRows, newsRows: [],
})));

let server: http.Server;
let base = "";
beforeAll(async () => {
  const app = express();
  app.use("/api/demo", createDemoRouter(createSnapshotLoader(snapPath)));
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("demo routes", () => {
  it("GET /home: games, ESPN-only players in their own list (at most 10, newest first, with source), search index", async () => {
    const res = await fetch(`${base}/api/demo/home`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.week).toBe(7);
    expect(body.clock).toBe("2026-10-25T15:00:00Z");
    expect(body.games).toHaveLength(1);
    expect(body.lead).toBeNull(); // ESPN-only players never get a story card on Home
    expect(body.cards).toEqual([]);
    expect(body.espnSeen).toHaveLength(DEMO_LATEST_LIMIT);
    expect(body.espnSeen[0].source).toMatchObject({ id: "espn", type: "espn_structured" });
    const times = body.espnSeen.map((r: any) => Date.parse(r.spottedAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(body.search.players).toHaveLength(14);
    // computed from the snapshot's rows: DAL has 14, WSH (in the game) has none
    expect(body.teamsWithChanges).toEqual(["DAL"]);
    const teams = await (await fetch(`${base}/api/demo/teams`)).json();
    expect(teams.teams.filter((t: any) => t.changeCount > 0).map((t: any) => t.code)).toEqual(body.teamsWithChanges);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])("%s is refused with 405 and changes nothing", async (method) => {
    const before = fs.readFileSync(snapPath, "utf8");
    const res = await fetch(`${base}/api/demo/home`, { method, headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
    expect(fs.readFileSync(snapPath, "utf8")).toBe(before);
  });

  it("missing snapshot → 503, not an empty page", async () => {
    const app = express();
    app.use("/api/demo", createDemoRouter(createSnapshotLoader(path.join(dir, "nope.json"))));
    const s = http.createServer(app);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const res = await fetch(`http://127.0.0.1:${(s.address() as any).port}/api/demo/home`);
    s.close();
    expect(res.status).toBe(503);
  });

  it("DEMO_SNAPSHOT_PATH picks the week's file (e.g. Week 14 beside Week 7)", async () => {
    const wk14 = path.join(dir, "nfl-demo-snapshot-week14.json");
    fs.writeFileSync(wk14, JSON.stringify(buildDemoSnapshot({
      week: 14, windowStart: "2026-12-08T11:00:00Z", windowEnd: "2026-12-15T11:00:00Z", clock: "2026-12-13T16:00:00Z",
      generatedAt: "2026-12-15T00:00:00Z", games: [], espnRows: [], newsRows: [],
    })));
    const app = express();
    registerDemoRoutes(app, { DEMO_MODE: "on", DEMO_SNAPSHOT_PATH: wk14 });
    const s = http.createServer(app);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const body = await (await fetch(`http://127.0.0.1:${(s.address() as any).port}/api/demo/home`)).json();
    s.close();
    expect(body).toMatchObject({ week: 14, windowStart: "2026-12-08T11:00:00Z", clock: "2026-12-13T16:00:00Z" });
  });

  it("off unless DEMO_MODE is on; X-Robots-Tag on /demo and /api/demo either way", async () => {
    expect(isDemoEnabled({})).toBe(false);
    expect(isDemoEnabled({ DEMO_MODE: "off" })).toBe(false);
    expect(isDemoEnabled({ DEMO_MODE: "on" })).toBe(true);
    const app = express();
    registerDemoRoutes(app, {});
    app.use((_req, res) => res.status(404).send("fallthrough"));
    const s = http.createServer(app);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const at = `http://127.0.0.1:${(s.address() as any).port}`;
    const api = await fetch(`${at}/api/demo/home`);
    const page = await fetch(`${at}/demo/players/x`);
    const live = await fetch(`${at}/nfl`);
    const lookalike = await fetch(`${at}/demonstration`);
    s.close();
    expect(await api.text()).toBe("fallthrough"); // no demo route mounted
    expect(api.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
    expect(page.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
    expect(live.headers.get("x-robots-tag")).toBeNull();
    expect(lookalike.headers.get("x-robots-tag")).toBeNull();
  });
});
