/**
 * Replay demo API: /api/demo/*.
 *
 * Read-only by construction. It reads one JSON file (the snapshot written by
 * server/scripts/export-demo-snapshot.ts) and nothing else: no pipeline.db, no
 * storage, no live-page cache. Any method other than GET/HEAD gets 405.
 *
 * Off unless DEMO_MODE is "on" (or "1"/"true"): then no /api/demo route is
 * mounted. The X-Robots-Tag header on /demo and /api/demo is set either way.
 *
 *   DEMO_MODE=on
 *   DEMO_SNAPSHOT_PATH=/var/data/demo/nfl-demo-snapshot.json   (default below: Week 7)
 *
 * Each week is its own file (server/demo/weeks.ts): Week 14 is
 * /var/data/demo/nfl-demo-snapshot-week14.json. Which week /demo shows is
 * only this env var; the file's own week/window/clock fill the banner.
 */
import fs from "fs";
import express, { type Express, type Request, type Response, type Router } from "express";
import {
  DEMO_SNAPSHOT_VERSION,
  type DemoHomeResponse,
  type DemoSnapshot,
} from "../../shared/demo-snapshot";
import {
  buildGameView,
  buildGamesIndex,
  buildPlayerView,
  buildSourceView,
  buildSourcesIndex,
  buildTeamView,
  buildTeamsIndex,
  demoMeta,
  demoRows,
} from "./views";
import { buildStoryCards, pickLeadCard } from "../../shared/demo-story";

export const DEFAULT_DEMO_SNAPSHOT_PATH = "/var/data/demo/nfl-demo-snapshot.json";
export const DEMO_LATEST_LIMIT = 10;
/** Story cards in the home grid, after the lead. */
export const DEMO_CARD_LIMIT = 12;

export function isDemoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(on|1|true)$/i.test((env.DEMO_MODE ?? "").trim());
}

function isSnapshot(v: any): v is DemoSnapshot {
  return v && v.version === DEMO_SNAPSHOT_VERSION && v.league === "NFL"
    && Array.isArray(v.games) && Array.isArray(v.items) && Array.isArray(v.players)
    && Array.isArray(v.sources) && Array.isArray(v.teams) && typeof v.clock === "string";
}

/** Loads the snapshot once per file mtime. Its own cache: nothing shared with live pages. */
export function createSnapshotLoader(path: string) {
  let cached: { mtimeMs: number; snapshot: DemoSnapshot } | null = null;
  return function load(): DemoSnapshot | null {
    let stat: fs.Stats;
    try { stat = fs.statSync(path); } catch { return null; }
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.snapshot;
    try {
      const parsed = JSON.parse(fs.readFileSync(path, "utf8"));
      if (!isSnapshot(parsed)) {
        console.error(`[demo] snapshot at ${path} has the wrong shape or version; not served`);
        return null;
      }
      cached = { mtimeMs: stat.mtimeMs, snapshot: parsed };
      return parsed;
    } catch (e: any) {
      console.error(`[demo] snapshot at ${path} could not be read: ${e?.message ?? e}`);
      return null;
    }
  };
}

/**
 * Home: one lead story card, then the other cards strongest first, then the
 * compact list of players seen only on ESPN's injury list (tier 3).
 */
export function buildDemoHome(snapshot: DemoSnapshot): DemoHomeResponse {
  const rows = demoRows(snapshot);
  const cards = buildStoryCards(rows, snapshot);
  const lead = pickLeadCard(cards);
  const espnOnly = cards.filter((c) => c.tier === 3)
    .map((c) => c.timeline[c.timeline.length - 1])
    .sort((a, b) => Date.parse(b.spottedAt) - Date.parse(a.spottedAt) || a.id.localeCompare(b.id));
  return {
    ...demoMeta(snapshot),
    games: snapshot.games,
    lead,
    cards: cards.filter((c) => c.tier < 3 && c !== lead).slice(0, DEMO_CARD_LIMIT),
    espnSeen: espnOnly.slice(0, DEMO_LATEST_LIMIT),
    search: {
      players: snapshot.players.map((p) => ({ id: p.id, name: p.name, team: p.team })),
      teams: snapshot.teams,
    },
    teamsWithChanges: [...new Set(rows.map((r) => r.team))].sort(),
  };
}

/** Demo pages and API are never indexed. Matches /demo, /demo/..., /api/demo, /api/demo/... */
export const DEMO_PATH = /^\/(?:api\/)?demo(?:\/|$)/;
export const DEMO_ROBOTS = "noindex, nofollow, noarchive";

export function createDemoRouter(loadSnapshot: () => DemoSnapshot | null): Router {
  const router = express.Router();

  // Demo mode cannot write: refuse every non-read method before any handler.
  router.use((req: Request, res: Response, next) => {
    if (req.method === "GET" || req.method === "HEAD") return next();
    res.setHeader("Allow", "GET, HEAD");
    res.status(405).json({ error: "demo_read_only" });
  });

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  // Each view: 503 when the snapshot is missing, 404 when the id is not in it.
  const view = <T>(build: (s: DemoSnapshot, req: Request) => T | null) => (req: Request, res: Response) => {
    const snapshot = loadSnapshot();
    if (!snapshot) return res.status(503).json({ error: "demo_snapshot_unavailable" });
    const body = build(snapshot, req);
    if (body == null) return res.status(404).json({ error: "not_in_replay" });
    res.json(body);
  };

  router.get("/home", view((s) => buildDemoHome(s)));
  router.get("/games", view((s) => buildGamesIndex(s)));
  router.get("/games/:id", view((s, req) => buildGameView(s, String(req.params.id))));
  router.get("/teams", view((s) => buildTeamsIndex(s)));
  router.get("/teams/:code", view((s, req) => buildTeamView(s, String(req.params.code))));
  router.get("/players/:id", view((s, req) => buildPlayerView(s, String(req.params.id))));
  router.get("/sources", view((s) => buildSourcesIndex(s)));
  router.get("/sources/:id", view((s, req) => buildSourceView(s, String(req.params.id))));

  router.use((_req, res) => res.status(404).json({ error: "not_found" }));
  return router;
}

export function registerDemoRoutes(app: Express, env: NodeJS.ProcessEnv = process.env): void {
  // Always on, demo or not: nothing under /demo may be indexed.
  app.use((req, res, next) => {
    if (DEMO_PATH.test(req.path)) res.setHeader("X-Robots-Tag", DEMO_ROBOTS);
    next();
  });
  if (!isDemoEnabled(env)) return;
  const path = env.DEMO_SNAPSHOT_PATH?.trim() || DEFAULT_DEMO_SNAPSHOT_PATH;
  app.use("/api/demo", createDemoRouter(createSnapshotLoader(path)));
  console.log(`[demo] replay demo routes on: /api/demo (snapshot ${path})`);
}
