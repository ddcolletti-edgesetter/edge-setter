// @vitest-environment node
/**
 * Acceptance "click path" at the API level: start at /home, follow every link
 * each page hands the client (player, team, game, source ids and the nav index
 * pages), and require each to return 200 with data. Zero dead clicks.
 */
import fs from "fs";
import os from "os";
import path from "path";
import http from "http";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDemoSnapshot, type DemoNewsRow } from "../build-snapshot";
import { createDemoRouter, createSnapshotLoader } from "../routes";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "demo-click-"));
const snapPath = path.join(dir, "snap.json");
const at = (d: number, h: number) => `2026-10-${String(d).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00.000Z`;
const espn = (id: string, player: string, team: string, t: string, designation: string) => ({ id, player, team, received_at: t, designation, body_part: "Knee" });
const x = (id: string, handle: string, player: string, team: string, t: string, text: string): DemoNewsRow => ({
  id, source_id: `x_${handle}`, team, player, player_candidate: null, received_at: t,
  payload: { notes: text, published_at: t, author: handle, author_handle: handle, source_url: `https://x.com/${handle}/status/${id}` },
});
const rss = (id: string, label: string, name: string, player: string, team: string, t: string, headline: string): DemoNewsRow => ({
  id, source_id: `rss_${label}`, team, player, player_candidate: null, received_at: t,
  payload: { headline, published_at: t, source_url: `https://example.com/${id}`, source_labels: [name], sources: [{ name, type: "rss" }] },
});
const game = (id: string, home: string, away: string, t: string) => ({ id, home_team: home, away_team: away, home_team_name: null, away_team_name: null, game_time: t, created_at: at(14, 0) });

fs.writeFileSync(snapPath, JSON.stringify(buildDemoSnapshot({
  week: 7, windowStart: "2026-10-20T10:00:00Z", windowEnd: "2026-10-27T10:00:00Z", clock: "2026-10-25T15:00:00Z", generatedAt: "2026-12-12T00:00:00Z",
  games: [game("g1", "DAL", "WSH", at(25, 17)), game("g2", "KC", "LV", at(23, 0)), game("g3", "SF", "SEA", at(26, 0))],
  espnRows: [espn("e1", "Alex Fixture", "DAL", at(22, 20), "OUT"), espn("e2", "Jordan Sample", "WSH", at(23, 19), "Questionable"), espn("e3", "Bye Weekguy", "NE", at(23, 19), "Doubtful")],
  newsRows: [
    x("x1", "sample_wire", "Jordan Sample", "WSH", at(24, 14), "Jordan Sample is questionable"),
    x("x2", "fixture_beat", "Jordan Sample", "WSH", at(25, 13), "Jordan Sample expected to play Sunday"),
    rss("r1", "cowboys_official", "Dallas Cowboys Official", "Alex Fixture", "DAL", at(24, 16), "Alex Fixture ruled out"),
  ],
})));

let server: http.Server;
let base = "";
beforeAll(async () => {
  const app = express();
  app.use("/api/demo", createDemoRouter(createSnapshotLoader(snapPath)));
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api/demo`;
});
afterAll(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** The page paths a body links to, mirroring what the client renders as links. */
function linksIn(body: any): string[] {
  const out = new Set<string>();
  const row = (r: any) => { out.add(`/players/${r.playerId}`); out.add(`/teams/${r.team}`); out.add(`/sources/${encodeURIComponent(r.source.id)}`); };
  const gameLinks = (g: any) => { out.add(`/games/${encodeURIComponent(g.id)}`); out.add(`/teams/${g.home.code}`); out.add(`/teams/${g.away.code}`); };
  const card = (c: any) => { out.add(`/players/${c.playerId}`); for (const r of [c.primary, ...c.also, ...c.timeline]) row(r); if (c.prior) row(c.prior); };
  if (body.lead) card(body.lead);
  for (const c of body.cards ?? []) card(c);
  if (body.card) card(body.card);
  if (Array.isArray(body.latest)) for (const r of body.latest) row(r);
  if (Array.isArray(body.espnSeen)) for (const r of body.espnSeen) row(r);
  for (const r of body.rows ?? []) row(r);
  for (const r of body.timeline ?? []) row(r);
  if (body.latest && !Array.isArray(body.latest)) row(body.latest);
  for (const g of body.games ?? []) gameLinks(g);
  if (body.game) gameLinks(body.game);
  for (const s of body.sides ?? []) { out.add(`/teams/${s.team.code}`); for (const r of s.rows) row(r); for (const p of s.players) row(p.latest); for (const c of s.cards ?? []) card(c); }
  for (const p of body.players ?? []) if (p.latest) row(p.latest);
  for (const t of body.teams ?? []) { out.add(`/teams/${t.code}`); if (t.gameId) out.add(`/games/${t.gameId}`); }
  for (const s of body.sources ?? []) out.add(`/sources/${encodeURIComponent(s.id)}`);
  for (const p of body.search?.players ?? []) out.add(`/players/${p.id}`);
  for (const t of body.search?.teams ?? []) out.add(`/teams/${t.code}`);
  if (body.player) { out.add(`/teams/${body.player.team.code}`); }
  return [...out];
}

const hasData = (body: any) =>
  body.lead || body.cards?.length || body.card ||
  (body.latest && (Array.isArray(body.latest) ? body.latest.length : 1)) || body.espnSeen?.length || body.games?.length || body.game ||
  body.rows?.length || body.teams?.length || body.sources?.length || body.timeline?.length;

describe("demo click path", () => {
  it("every link from /home onward resolves to a page with data", async () => {
    const seen = new Set<string>();
    const queue = ["/home", "/games", "/teams", "/sources"]; // nav
    const dead: string[] = [];
    while (queue.length) {
      const p = queue.shift()!;
      if (seen.has(p)) continue;
      seen.add(p);
      const res = await fetch(base + p);
      if (res.status !== 200) { dead.push(`${p} → ${res.status}`); continue; }
      const body = await res.json();
      if (!hasData(body)) dead.push(`${p} → empty`);
      for (const l of linksIn(body)) if (!seen.has(l)) queue.push(l);
    }
    expect(dead).toEqual([]);
    // the crawl really reached every kind of page
    for (const kind of ["/players/", "/teams/", "/games/", "/sources/"]) expect([...seen].some((s) => s.startsWith(kind))).toBe(true);
    expect(seen.size).toBeGreaterThan(15);
  });

  it("unknown ids are 404, not an empty page", async () => {
    for (const p of ["/players/nobody-xx", "/teams/ZZZ", "/games/nope", "/sources/x_nobody"]) {
      expect((await fetch(base + p)).status).toBe(404);
    }
  });

  it("player view answers with the newest report and the team's game", async () => {
    const body = await (await fetch(`${base}/players/jordan-sample-wsh`)).json();
    expect(body.latest.summary).toBe("Expected to play");
    expect(body.game.id).toBe("g1");
    expect(body.timeline.map((r: any) => r.id)).toEqual(["x2", "x1", "e2"]);
    expect(body.sourceCount).toBe(3);
  });

  it("game view: both teams, away first, with what changed", async () => {
    const body = await (await fetch(`${base}/games/g1`)).json();
    expect(body.sides.map((s: any) => s.team.code)).toEqual(["WSH", "DAL"]);
    expect(body.sides[0].players.map((p: any) => p.latest.id)).toEqual(["x2"]);
    expect(body.sides[0].rows).toHaveLength(3);
  });

  it("a team on bye with a status change still has a page (no game module)", async () => {
    const body = await (await fetch(`${base}/teams/NE`)).json();
    expect(body.game).toBeNull();
    expect(body.rows).toHaveLength(1);
  });
});
