/**
 * Replay demo API: /api/demo/*.
 *
 * Read-only by construction. It reads one JSON file (the snapshot written by
 * server/scripts/export-demo-snapshot.ts) and nothing else: no pipeline.db, no
 * storage, no live-page cache. Any method other than GET/HEAD gets 405.
 *
 * Off unless DEMO_MODE is "on" (or "1"/"true"): then every /api/demo path is a
 * 404, the same as before this module existed.
 *
 *   DEMO_MODE=on
 *   DEMO_SNAPSHOT_PATH=/var/data/demo/nfl-week-7.json   (default below)
 */
import fs from "fs";
import express, { type Express, type Request, type Response, type Router } from "express";
import {
  DEMO_SNAPSHOT_VERSION,
  type DemoHomeResponse,
  type DemoHomeRow,
  type DemoSnapshot,
} from "../../shared/demo-snapshot";

export const DEFAULT_DEMO_SNAPSHOT_PATH = "/var/data/demo/nfl-demo-snapshot.json";
export const DEMO_LATEST_LIMIT = 10;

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

export function buildDemoHome(snapshot: DemoSnapshot): DemoHomeResponse {
  const sources = new Map(snapshot.sources.map((s) => [s.id, s]));
  const latest: DemoHomeRow[] = [];
  for (const item of snapshot.items) {
    const s = sources.get(item.sourceId);
    if (!s) continue; // a row whose source is unknown is not printed
    const { storyCount: _c, ...source } = s;
    latest.push({ ...item, source });
    if (latest.length >= DEMO_LATEST_LIMIT) break;
  }
  return {
    week: snapshot.week,
    windowStart: snapshot.windowStart,
    windowEnd: snapshot.windowEnd,
    clock: snapshot.clock,
    games: snapshot.games,
    latest,
    search: {
      players: snapshot.players.map((p) => ({ id: p.id, name: p.name, team: p.team })),
      teams: snapshot.teams,
    },
  };
}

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

  router.get("/home", (_req, res) => {
    const snapshot = loadSnapshot();
    if (!snapshot) return res.status(503).json({ error: "demo_snapshot_unavailable" });
    res.json(buildDemoHome(snapshot));
  });

  router.use((_req, res) => res.status(404).json({ error: "not_found" }));
  return router;
}

export function registerDemoRoutes(app: Express, env: NodeJS.ProcessEnv = process.env): void {
  if (!isDemoEnabled(env)) return;
  const path = env.DEMO_SNAPSHOT_PATH?.trim() || DEFAULT_DEMO_SNAPSHOT_PATH;
  app.use("/api/demo", createDemoRouter(createSnapshotLoader(path)));
  console.log(`[demo] replay demo routes on: /api/demo (snapshot ${path})`);
}
