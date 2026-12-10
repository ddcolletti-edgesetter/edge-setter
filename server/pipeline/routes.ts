/**
 * Edge Setter — Pipeline API Routes  (Sprint 7–9)
 *
 * Registers all pipeline endpoints on the Express app:
 *
 *   Delivery (public)
 *   ─────────────────
 *   GET  /api/v2/signals              — filtered signal feed
 *   GET  /api/v2/signals/:id          — signal detail
 *   GET  /api/v2/games                — today's games
 *   GET  /api/stats/track-record      — aggregate hit-rate + CLV stats per league
 *
 *   Ingestion (admin-gated)
 *   ──────────────────────
 *   POST /api/pipeline/ingest/manual  — operator creates a RawEvent by hand
 *   POST /api/pipeline/ingest/run     — trigger a full ingest + process cycle
 *   GET  /api/pipeline/raw-events     — view raw events (admin)
 *   GET  /api/pipeline/status         — pipeline health summary
 *
 *   Outcomes
 *   ────────
 *   POST /api/outcomes                — record an outcome + auto-compute CLV
 *   GET  /api/outcomes/:signal_id     — get outcomes for a signal
 *
 *   Maintenance (admin-gated, destructive)
 *   ──────────────────────────────────────
 *   POST /api/pipeline/admin/situation-cleanup        — start the churn cleanup
 *   POST /api/pipeline/admin/situation-cleanup/stop   — kill switch
 *   GET  /api/pipeline/admin/situation-cleanup/status — progress + resume cursors
 */

import type { Express, Request, Response } from "express";
import {
  getLiveSignals, getLiveSignal,
  applyReadTimeUrgency,
  attachLineMoveFirstReceivedAt,
  getGames, getRawEvents, insertRawEvent,
  createOutcome, getOutcomes,
  getTrackRecord, getPipelineDb,
  listReplayAuditsByGameId,
  getReplayAuditByReplayHash,
  type ReplayAuditRow,
} from "./store";
import { processRawEvents, processOne } from "./processor";
import { runIngestionCycle } from "./ingestion";
import { type CanonicalSituationOrderBy } from "./situations-api";
import { withholdUnreadableCfbLineMoves } from "./cfb-unreadable-codes";
import { getSituationById, getSituationsPayload } from "./situations-cache";
import { ingestNFLInjuries } from "./adapters/espn-nfl";
import { ingestCFBInjuries } from "./adapters/espn-cfb";
import { ingestOdds } from "./adapters/the-odds-api";
import { settleGame, autoSettleFinishedGames, computeSourceAccuracy, forceAccuracyRecompute } from "./settlement";
import { runFullBackfill, getBackfillStatus } from "./backfill";
import { runCalibration, getStoredCalibration } from "./calibration";
import { computeSpreadOrTotalClv } from "./clv";
import type { League, RawEventType } from "./types";
import { getReplayState } from "./replay";
const REPLAY_INTELLIGENCE_RESTORATION_PERSISTED_AT = "2026-01-03T00:00:00.000Z";
const REPLAY_INTELLIGENCE_RESTORATION_RECOVERED_AT = "2026-01-04T00:00:00.000Z";
const REPLAY_INTELLIGENCE_RESTORATION_RESTORED_AT = "2026-01-05T00:00:00.000Z";
const REPLAY_INTELLIGENCE_REPLAYBACK_REPLAYED_AT = "2026-01-06T00:00:00.000Z";
const REPLAY_INTELLIGENCE_AUDIT_GENERATED_AT = "2026-01-01T00:00:00.000Z";

function requireAdmin(req: Request, res: Response): boolean {
  const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD?.trim() || null;
  if (!ADMIN_PASSWORD) {
    res.status(503).json({ error: "Admin auth not configured" });
    return false;
  }
  const authHeader = req.headers.authorization ?? "";
  const pw = authHeader.startsWith("Bearer ") ? authHeader.slice(7)
    : (req.body?.password ?? (req.query as any).password);
  if (pw !== ADMIN_PASSWORD) {
    res.status(401).json({ error: "Unauthorized" });
    return false;
  }
  return true;
}

function routeParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

function latestReplayHashForGame(gameId: string): string | null {
  return listReplayAuditsByGameId(gameId)[0]?.replay_hash ?? null;
}

function queryString(req: Request, key: string): string | null {
  const value = req.query[key];
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

export function registerPipelineRoutes(app: Express) {

  // SECURITY: the /api/replay and /api/replay-intelligence surface (~90 routes)
  // exposes internal forensic/diagnostic tooling for the replay subsystem.
  // These were left unguarded during initial development and one sibling family
  // (/api/replay-intelligence/exports*) was found leaking data unauthenticated
  // in production (fixed commit f0c4452, July 2026). Rather than leave the rest
  // open pending a per-route consumer audit, guard the whole prefix now.
  // If any legitimate external caller needs one of these routes, add an
  // explicit allowlist here rather than removing this guard.
  app.use(["/api/replay"], (req: Request, res: Response, next) => {
    if (!requireAdmin(req, res)) return;
    next();
  });

  /* ══════════════════════════════════════════════════════
     DELIVERY API — public
     ══════════════════════════════════════════════════════ */
  /**
   * GET /api/replay/audits/:gameId
   *
   * Lists persisted replay audits for a game, newest first.
   */














  /**
   * GET /api/replay/audit/:replayHash
   *
   * Returns the latest persisted audit row for a replay hash.
   */

  /**
   * GET /api/replay/verification/:replayHash/latest
   *
   * Returns the latest verification record for a replay hash.
   */

  /**
   * GET /api/replay/verification/:replayHash/history
   *
   * Lists verification records for a replay hash, newest first.
   */

  /**
   * GET /api/replay/provenance/:replayHash
   *
   * Returns provenance metadata for a replay hash.
   */

  /**
   * GET /api/replay/lineage/:replayHash/children
   *
   * Lists child replay audits that reference the provided replay hash as parent.
   */

  /**
   * GET /api/replay/lineage/:replayHash/parents
   *
   * Traverses parent replay audits from the provided child replay hash.
   */

  /**
   * GET /api/replay/divergence/:replayHash/history
   *
   * Lists persisted replay divergence analyses, newest first.
   */

  /**
   * GET /api/replay/divergence/:replayHash/latest
   *
   * Returns the latest persisted replay divergence analysis.
   */

  /**
   * GET /api/replay/divergence/:replayHash
   *
   * Deterministic replay divergence analytics.
   */

  /**
   * GET /api/replay/confidence/:replayHash
   *
   * Returns deterministic replay confidence propagation.
   */

  /**
   * GET /api/replay/forensics/:replayHash
   *
   * Returns deterministic replay audit inspection data.
   */

  /**
   * GET /api/replay/:gameId/forensic/export
   *
   * Returns the latest replay forensic export bundle for a game.
   */

  /**
   * GET /api/replay/:gameId/forensic/report
   *
   * Returns the latest replay forensic overview report for a game.
   */

  /**
   * GET /api/replay/:gameId/forensic/lineage
   *
   * Returns the latest lineage-aware forensic package for a game.
   */

  /**
   * GET /api/replay/:gameId/forensic/confidence
   *
   * Returns the latest replay forensic confidence summary for a game.
   */

  /**
   * GET /api/replay/:gameId
   *
   * Deterministic replay reconstruction endpoint.
   *
   * Query params:
   *   asOf — optional ISO timestamp replay cutoff
   */
  /**
   * GET /api/v2/signals
   *
   * Query params:
   *   league  — NBA | MLB | NFL | CFB
   *   since   — ISO timestamp (e.g. 2026-04-26T00:00:00Z)
   *   limit   — default 50, max 200
   *   band    — Elite | Strong | Watchlist | Informational
   *   type    — signal_type filter
   *
   * Returns: LiveSignal[] sorted by score DESC
   *
   * Example:
   *   GET /api/v2/signals?league=NBA&limit=20
   *   GET /api/v2/signals?since=2026-04-26T12:00:00Z&band=Elite
   */

  app.get("/api/v2/signals", (req: Request, res: Response) => {
    const { league, since, band, type } = req.query as {
      league?: string;
      since?: string;
      band?: string;
      type?: string;
    };
    const limit = Math.min(Math.max(Number(req.query.limit ?? 50), 0), 200);
    // band/type aren't SQL-filterable in getLiveSignals, so when either is
    // requested, over-fetch before filtering — otherwise filtering after an
    // already-limited query can silently drop matches that exist just
    // outside the fetched window.
    const needsPostFilter = Boolean(band || type);
    let signals = getLiveSignals({ league, since, limit: needsPostFilter ? 500 : limit });
    if (band) signals = signals.filter((s) => s.score_band === band);
    if (type) signals = signals.filter((s) => s.signal_type === type);
    if (needsPostFilter) signals = signals.slice(0, limit);
    // Stopgap (cfb-unreadable-codes.ts): CFB line moves whose team codes a reader
    // cannot read are not delivered. Stored rows untouched; /:id below unchanged.
    signals = withholdUnreadableCfbLineMoves(signals);
    // Recompute urgency at delivery so a finished/aged game never reads as
    // URGENT/WATCH (stored rows unchanged).
    // line_move_first_received_at: see attachLineMoveFirstReceivedAt.
    return res.json({ signals: attachLineMoveFirstReceivedAt(applyReadTimeUrgency(signals)) });
  });

  /**
   * GET /api/v2/signals/:id
   *
   * Returns: LiveSignal with full breakdown
   *
   * Example:
   *   GET /api/v2/signals/550e8400-e29b-41d4-a716-446655440000
   */
  app.get("/api/v2/signals/:id", (req: Request, res: Response) => {
    const signal = getLiveSignal(req.params.id as string);
    if (!signal) return res.status(404).json({ error: "Signal not found" });
    return res.json(attachLineMoveFirstReceivedAt(applyReadTimeUrgency([signal]))[0]);
  });

  /**
   * GET /api/v2/situations
   *
   * Canonical situation feed for future board/homepage use.
   * Signals remain the public delivery surface during the transition.
   *
   * The build runs in a worker thread behind a stale-while-revalidate cache
   * (situations-cache.ts). better-sqlite3 is synchronous, so a 22s build on this
   * thread is 22s with nothing else running — including /healthz, which is how
   * Render killed the instance on Oct 7 02:19 UTC. The response body is byte-for
   * -byte what the in-thread build produced; `X-Situations-Cache` and
   * `X-Situations-Age-Ms` are headers, so no client parses anything new.
   */
  app.get("/api/v2/situations", async (req: Request, res: Response) => {
    const {
      league,
      sport,
      situation_type,
      situationType,
      state,
      lifecycle_state,
      active_only,
      activeOnly,
      order_by,
      orderBy,
    } = req.query as {
      league?: string;
      sport?: string;
      situation_type?: string;
      situationType?: string;
      state?: string;
      lifecycle_state?: string;
      active_only?: string;
      activeOnly?: string;
      order_by?: CanonicalSituationOrderBy;
      orderBy?: CanonicalSituationOrderBy;
    };
    const limit = Math.min(Math.max(Number(req.query.limit ?? 100), 0), 250);
    const validOrder = new Set(["operational_visibility_score", "escalation_score", "confidence", "updated_at"]);
    const requestedOrder = order_by ?? orderBy;
    const requestedActiveOnly = active_only ?? activeOnly;
    const result = await getSituationsPayload({
      league,
      sport,
      situationType: situation_type ?? situationType,
      lifecycleState: state ?? lifecycle_state,
      activeOnly: requestedActiveOnly === "true" || requestedActiveOnly === "1",
      orderBy: validOrder.has(requestedOrder ?? "") ? requestedOrder : "updated_at",
      limit,
    });
    // The main thread ran ~no SQL for this request, so the accounting window
    // around next() would log `sql=0/0.0ms`. Report the build's own numbers
    // instead — see sql-accounting.ts and the middleware in index.ts.
    if (result.usage) res.locals.sqlUsage = result.usage;
    res.setHeader("X-Situations-Cache", result.state);
    res.setHeader("X-Situations-Age-Ms", String(result.ageMs));
    // A cold build that missed the wait has no situations to give, which is not
    // the same as there being none. It used to answer 200 with an empty list,
    // and a client could only take that at its word ("nothing on this board").
    // 503 + Retry-After says "come back": the boards retry on their
    // firstLoadRetry schedule and keep their loading state meanwhile. The build
    // keeps running, so the retry is normally a cache hit.
    if (result.state === "timeout") {
      res.setHeader("Retry-After", "5");
      res.setHeader("Cache-Control", "no-store");
      return res.status(503).json({ error: "Situations are still building. Retry shortly.", retryable: true });
    }
    return res.json(result.payload);
  });

  /**
   * GET /api/v2/situations/:id
   *
   * Returns one canonical situation, read directly by its id: any league, any
   * age, and whether or not its game has started (getSituationById →
   * getCanonicalSituationRecord). It used to build the 500-row list (capped to
   * 250 by sanitizeLimit, all leagues, newest update first, started games
   * dropped) and look for the id in it, so a story the NFL board was showing
   * answered 404 once a day and a half of other updates pushed it out.
   *
   * The read runs in the situations worker like the list build, and a lookup
   * that misses the cold wait answers 503 (unknown), never 404 (absent).
   */
  app.get("/api/v2/situations/:id", async (req: Request, res: Response) => {
    const rawId = routeParam(req.params.id);
    const id = rawId.replace(/^canonical-/, "");
    const result = await getSituationById(id);
    if (result.usage) res.locals.sqlUsage = result.usage;
    res.setHeader("X-Situations-Cache", result.state);
    if (result.state === "timeout") {
      res.setHeader("Retry-After", "5");
      return res.status(503).json({ error: "Situation lookup still running. Retry shortly." });
    }
    if (!result.situation) {
      return res.status(404).json({
        error: "Situation not found.",
      });
    }
    return res.json(result.situation);
  });

  /**
   * GET /api/v2/games
   *
   * Query params:
   *   league  — NBA | MLB | NFL | CFB
   *
   * Example:
   *   GET /api/v2/games?league=MLB
   */
  app.get("/api/v2/games", (req: Request, res: Response) => {
    const { league } = req.query as { league?: string };
    const games = getGames(league);
    res.json({ count: games.length, games });
  });

  /* ══════════════════════════════════════════════════════
     INGESTION API — admin-gated
     ══════════════════════════════════════════════════════ */

  /**
   * POST /api/pipeline/ingest/manual
   *
   * Creates a RawEvent by hand (operator use).
   * The event is immediately processed into a LiveSignal.
   *
   * Body:
   * {
   *   "password": "<ADMIN_PASSWORD env value>",
   *   "league": "NBA",
   *   "team": "BOS",
   *   "player": "Jayson Tatum",
   *   "event_type": "injury_update",
   *   "payload": {
   *     "designation": "Questionable",
   *     "body_part": "ankle",
   *     "notes": "Tatum tweaked ankle in practice — status TBD.",
   *     "confidence": 72,
   *     "confirmation": "Developing",
   *     "source_types": ["beat_reporter"],
   *     "source_labels": ["ESPN Adrian Wojnarowski"],
   *     "source_count": 1,
   *     "sources": [{ "name": "ESPN Woj", "type": "beat_reporter" }]
   *   }
   * }
   *
   * Returns: { raw_event, signal }
   *
   * Supported event_types:
   *   injury_update | lineup_confirm | lineup_change | line_move |
   *   weather_update | scheme_note | transaction | eligibility_ruling | manual
   */
  app.post("/api/pipeline/ingest/manual", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;

    const { league, team, player, event_type, game_id, payload } = req.body;
    if (!league || !event_type || !payload) {
      return res.status(400).json({ error: "league, event_type, and payload are required" });
    }

    const VALID_LEAGUES = ["NBA", "MLB", "NFL", "CFB"];
    const VALID_TYPES: RawEventType[] = [
      "injury_update", "lineup_confirm", "lineup_change", "line_move",
      "weather_update", "scheme_note", "transaction", "eligibility_ruling", "manual", "odds_open",
    ];

    if (!VALID_LEAGUES.includes(league)) {
      return res.status(400).json({ error: `Invalid league. Must be one of: ${VALID_LEAGUES.join(", ")}` });
    }
    if (!VALID_TYPES.includes(event_type)) {
      return res.status(400).json({ error: `Invalid event_type. Must be one of: ${VALID_TYPES.join(", ")}` });
    }

    try {
      const raw = insertRawEvent({
        source_id: "operator",
        source_type: "manual",
        league: league as League,
        game_id: game_id ?? null,
        team: team ?? null,
        player: player ?? null,
        event_type: event_type as RawEventType,
        payload,
      });

      // Process immediately
      const signal = await processOne(raw);

      return res.json({
        success: true,
        raw_event: raw,
        signal,
      });
    } catch (err: any) {
      console.error("[pipeline/manual]", err.message);
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/pipeline/ingest/run
   *
   * Triggers a full ingest + process cycle (all adapters).
   * Admin-gated. Useful for on-demand refresh without waiting for scheduler.
   *
   * Body: { "password": "<ADMIN_PASSWORD env value>" }
   */
  app.post("/api/pipeline/ingest/run", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const result = await runIngestionCycle();
      return res.json({ success: true, ...result });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/pipeline/ingest/nfl
   *
   * Manually trigger NFL odds + injury ingestion (bypasses season guard).
   * Useful for preseason testing or on-demand refresh.
   *
   * Body: { "password": "..." }
   */
  app.post("/api/pipeline/ingest/nfl", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const [odds, injuries] = await Promise.all([
        ingestOdds("NFL").catch(e => ({ games: 0, events: 0, error: e.message })),
        ingestNFLInjuries().catch(e => ({ created: 0, skipped: 0, error: e.message })),
      ]);
      const processed = await processRawEvents().catch(e => ({ processed: 0, errors: 0 }));
      return res.json({ success: true, odds, injuries, processed });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/internal/nfl-keepalive-a7x9k
   *
   * Unauthenticated ingest trigger for UptimeRobot keepalive.
   * Obscured path is the only protection — do not publicize this URL.
   * Triggers the same NFL ingest cycle as the admin route.
   */
  app.post("/api/internal/nfl-keepalive-a7x9k", async (req: Request, res: Response) => {
    try {
      const [odds, injuries] = await Promise.all([
        ingestOdds("NFL").catch((e: any) => ({ games: 0, events: 0, error: e.message })),
        ingestNFLInjuries().catch((e: any) => ({ created: 0, skipped: 0, error: e.message })),
      ]);
      const processed = await processRawEvents().catch((e: any) => ({ processed: 0, errors: 0 }));
      return res.json({ success: true, source: "keepalive", odds, injuries, processed });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/pipeline/ingest/cfb
   *
   * Manually trigger CFB odds + injury ingestion (bypasses season guard).
   *
   * Body: { "password": "..." }
   */
  app.post("/api/pipeline/ingest/cfb", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const [odds, injuries] = await Promise.all([
        ingestOdds("CFB").catch(e => ({ games: 0, events: 0, error: e.message })),
        ingestCFBInjuries().catch(e => ({ created: 0, skipped: 0, error: e.message })),
      ]);
      const processed = await processRawEvents().catch(e => ({ processed: 0, errors: 0 }));
      return res.json({ success: true, odds, injuries, processed });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/pipeline/process
   *
   * Runs the processor against all pending unprocessed RawEvents.
   * Admin-gated. Useful if ingestion ran but processor was skipped.
   */
  app.post("/api/pipeline/process", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const result = await processRawEvents();
      return res.json({ success: true, ...result });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/pipeline/raw-events
   *
   * View raw events (admin). Useful for debugging the pipeline.
   *
   * Query params:
   *   league    — filter by league
   *   processed — "true" | "false" | unset (all)
   *   limit     — default 50
   */
  app.get("/api/pipeline/raw-events", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const { league } = req.query as { league?: string };
    const processed = req.query.processed === "true" ? true
      : req.query.processed === "false" ? false
      : undefined;
    const limit = Math.min(Number(req.query.limit ?? 50), 500);

    const events = getRawEvents({ league: league as League | undefined, processed, limit });
    return res.json({ count: events.length, events });
  });

  /**
   * GET /api/pipeline/status
   *
   * Pipeline health summary — useful for the ops dashboard.
   */
  app.get("/api/pipeline/status", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const pending = getRawEvents({ processed: false, limit: 500 });
    const recent = applyReadTimeUrgency(getLiveSignals({ limit: 20 }));
    const byLeague = { NBA: 0, MLB: 0, NFL: 0, CFB: 0 } as Record<string, number>;
    recent.forEach(s => { byLeague[s.league] = (byLeague[s.league] ?? 0) + 1; });

    return res.json({
      pending_raw_events: pending.length,
      recent_signals_count: recent.length,
      signals_by_league: byLeague,
      top_signal: recent[0] ?? null,
    });
  });

  /**
   * GET /api/pipeline/diagnostics/delta-minutes   (admin)
   *
   * deltaMinutes = "lead-time advantage" = how many minutes EdgeSetter detected
   * a situation BEFORE a wire/official source publicly confirmed it. It is the
   * `detection_lead_minutes` column already computed + persisted per situation
   * in `situation_public_confirmations` (see server/pipeline/public-confirmation.ts):
   *
   *   T1 (our detection) = situations.created_at (first event's received_at)
   *   T2 (public confirm) = situation_public_confirmations.confirmed_at
   *   deltaMinutes        = round((T2 - T1) / 60000)   [always > 0 at insert time]
   *
   * BIGGER deltaMinutes is BETTER — it is our edge over the public wire. This
   * endpoint reads the stored column back and returns per-league distribution
   * stats (median, p90, % under 10 min) as JSON. It runs INSIDE the Render
   * service because pipeline.db is a SQLite file on the /var/data disk that
   * off-box callers (e.g. GitHub Actions) cannot open directly.
   *
   * CAPTURE GATE: the recorder only runs when CANONICAL_SITUATIONS_ENABLED="true"
   * (processor.ts). Until that flag is on and traffic accrues, `capture.healthy`
   * is false and there is nothing to measure yet — that is a real, alertable
   * state, not a bug.
   *
   * This endpoint is READ-ONLY. It never creates tables or writes rows; if the
   * canonical tables are absent it reports capture.healthy=false rather than
   * throwing.
   *
   * Ad-hoc:
   *   curl -s -H "Authorization: Bearer $ADMIN_PASSWORD" \
   *     https://edge-setter.onrender.com/api/pipeline/diagnostics/delta-minutes | jq
   */
  app.get("/api/pipeline/diagnostics/delta-minutes", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const db = getPipelineDb();

      // Nearest-rank percentile over an ascending-sorted array (integer minutes).
      const percentile = (sortedAsc: number[], p: number): number | null => {
        if (sortedAsc.length === 0) return null;
        const rank = Math.ceil((p / 100) * sortedAsc.length);
        const idx = Math.min(sortedAsc.length - 1, Math.max(0, rank - 1));
        return sortedAsc[idx];
      };
      const median = (sortedAsc: number[]): number | null => {
        const n = sortedAsc.length;
        if (n === 0) return null;
        const mid = Math.floor(n / 2);
        return n % 2 ? sortedAsc[mid] : (sortedAsc[mid - 1] + sortedAsc[mid]) / 2;
      };
      const round1 = (v: number | null): number | null => (v == null ? null : Math.round(v * 10) / 10);

      // Read-only presence check — never create the canonical tables here.
      const tableExists = (name: string): boolean =>
        !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name);
      const hasSituations = tableExists("situations");
      const hasConfirmations = tableExists("situation_public_confirmations");

      const situationsRows = hasSituations
        ? (db.prepare("SELECT COUNT(*) AS n FROM situations").get() as { n: number }).n
        : 0;
      const confirmationsRows = hasConfirmations
        ? (db.prepare("SELECT COUNT(*) AS n FROM situation_public_confirmations").get() as { n: number }).n
        : 0;

      const errors: string[] = [];
      let captureNote: string;
      if (!hasSituations || !hasConfirmations) {
        captureNote =
          "Canonical situations tables absent — CANONICAL_SITUATIONS_ENABLED has not run in this DB. " +
          "Set it to \"true\" in Render and redeploy to begin capturing deltaMinutes.";
      } else if (confirmationsRows === 0) {
        captureNote =
          "Situations pipeline is live but no wire/official confirmation of an earlier EdgeSetter " +
          "detection has been recorded yet. Allow a capture-and-wait period, then re-check.";
      } else {
        captureNote = "Capturing deltaMinutes.";
      }
      const healthy = confirmationsRows > 0;

      // Pull the raw per-signal leads joined to their league. Confirmations are
      // relatively rare events, so materializing them is cheap.
      let leagues: Array<Record<string, unknown>> = [];
      let overall: Record<string, unknown> = { n: 0, median_minutes: null, p90_minutes: null, pct_under_10min: null };
      if (healthy) {
        const rows = db.prepare(`
          SELECT s.league AS league, c.detection_lead_minutes AS lead
          FROM situation_public_confirmations c
          JOIN situations s ON s.situation_id = c.situation_id
          WHERE c.detection_lead_minutes IS NOT NULL
        `).all() as Array<{ league: string; lead: number }>;

        const byLeague = new Map<string, number[]>();
        const all: number[] = [];
        for (const r of rows) {
          const lead = Number(r.lead);
          if (!Number.isFinite(lead)) continue;
          const league = r.league ?? "UNKNOWN";
          if (!byLeague.has(league)) byLeague.set(league, []);
          byLeague.get(league)!.push(lead);
          all.push(lead);
        }

        const summarize = (leads: number[]) => {
          const sorted = [...leads].sort((a, b) => a - b);
          const n = sorted.length;
          const under10 = sorted.filter((v) => v < 10).length;
          return {
            n,
            median_minutes: median(sorted),
            p90_minutes: percentile(sorted, 90),
            min_minutes: n ? sorted[0] : null,
            max_minutes: n ? sorted[n - 1] : null,
            avg_minutes: n ? round1(sorted.reduce((a, b) => a + b, 0) / n) : null,
            pct_under_10min: n ? round1((100 * under10) / n) : null,
          };
        };

        leagues = [...byLeague.entries()]
          .map(([league, leads]) => ({ league, ...summarize(leads) }))
          .sort((a, b) => (b.n as number) - (a.n as number));
        overall = { league: "ALL", ...summarize(all) };
      }

      return res.json({
        generated_at: new Date().toISOString(),
        capture: {
          canonical_tables_present: hasSituations && hasConfirmations,
          situations_rows: situationsRows,
          confirmations_rows: confirmationsRows,
          healthy,
          note: captureNote,
        },
        leagues,
        overall,
        errors,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /* ══════════════════════════════════════════════════════
     OUTCOMES — CLV computation implemented
     ══════════════════════════════════════════════════════ */

  /**
   * POST /api/outcomes
   *
   * Record the final result for a game market and auto-compute CLV.
   *
   * CLV model:
   *   For spreads and totals:
   *     clv_points = line_at_signal − closing_line
   *     Positive  = we got the better number (beat the close)
   *     Negative  = market moved against us
   *
   *   For moneylines:
   *     clv_points = null (not yet computed — moneyline CLV deferred)
   *
   *   Pure scheme/context signals with no numeric market:
   *     clv_points = null
   *
   * Body:
   * {
   *   "password": "<ADMIN_PASSWORD env value>",
   *   "signal_id": "<uuid>",
   *   "game_id": "<game_id>",
   *   "market": "spread",         // spread | total | moneyline
   *   "home_score": 112,
   *   "away_score": 108,
   *   "line_at_signal": -6.5,     // line when signal was generated
   *   "closing_line": -7.5,       // line at game start
   *   "actual_result": 4,
   *   "hit": true
   * }
   *
   * Response includes computed clv_points.
   */

  /**
   * GET /api/outcomes/:signal_id
   *
   * Get all outcomes recorded for a given signal.
   */
  app.get("/api/outcomes/:signal_id", (req: Request, res: Response) => {
    const signalId: string = req.params.signal_id as string;
    const outcomes = getOutcomes(signalId);
    return res.json({ count: outcomes.length, outcomes });
  });

  /**
   * GET /api/replay/audits/:gameId
   *
   * Lists persisted replay audits for a game, newest first.
   */
  app.get("/api/replay/audits/:gameId", (req: Request, res: Response) => {
    const gameId = routeParam(req.params.gameId);
    if (!gameId) return res.status(400).json({ error: "gameId is required" });

    const audits = listReplayAuditsByGameId(gameId);
    const response: { game_id: string; count: number; audits: ReplayAuditRow[] } = {
      game_id: gameId,
      count: audits.length,
      audits,
    };

    return res.json(response);
  });

  /**
   * GET /api/replay/audit/:replayHash
   *
   * Returns the latest persisted audit row for a replay hash.
   */
  app.get("/api/replay/audit/:replayHash", (req: Request, res: Response) => {
    const replayHash = routeParam(req.params.replayHash);
    if (!replayHash) return res.status(400).json({ error: "replayHash is required" });

    const audit = getReplayAuditByReplayHash(replayHash);
    if (!audit) return res.status(404).json({ error: "Replay audit not found" });

    const response: { audit: ReplayAuditRow } = { audit };
    return res.json(response);
  });

  /**
   * GET /api/stats/track-record?league=NBA
   *
   * Returns aggregate hit-rate + avg CLV for a league (overall + per signal_type).
   * Window: all-time (no date filter). Only settled outcomes (hit IS NOT NULL) count.
   * Moneyline CLV is deferred so avg_clv_points excludes null clv rows.
   *
   * No auth required — display-only, no sensitive data.
   */
  app.get("/api/stats/track-record", (req: Request, res: Response) => {
    const league = (req.query.league as string ?? "").toUpperCase();
    const VALID = ["NBA", "MLB", "NFL", "CFB"];
    if (!VALID.includes(league)) {
      return res.status(400).json({
        error: `league must be one of: ${VALID.join(", ")}.`,
      });
    }
    try {
      const record = getTrackRecord(league);
      return res.json(record);
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /* ══════════════════════════════════════════════════════
     SETTLEMENT — admin-gated
     ══════════════════════════════════════════════════════ */

  /**
   * POST /api/pipeline/settle
   *
   * Fetch final scores from NBA + MLB APIs and auto-settle all
   * signals for completed games. Recomputes source accuracy table.
   *
   * Body: { "password": "..." }
   *
   * This is also called automatically at the end of each ingestion cycle.
   */
  app.post("/api/pipeline/settle", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const result = await autoSettleFinishedGames();
      // Manual route: always fully recompute + sync (bypasses the ingestion-cycle
      // debounce) and reset its clock, so an admin-triggered settle is never a no-op.
      forceAccuracyRecompute();
      return res.json({ success: true, ...result });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/pipeline/settle/:game_id
   *
   * Manually settle a specific game by providing the final scores.
   * Use this when auto-settlement misses a game (e.g. NFL/CFB with no adapter).
   *
   * Body:
   * {
   *   "password": "...",
   *   "home_score": 28,
   *   "away_score": 21
   * }
   */
  app.post("/api/pipeline/settle/:game_id", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const { home_score, away_score } = req.body;
    if (home_score == null || away_score == null) {
      return res.status(400).json({ error: "home_score and away_score are required" });
    }
    try {
      const gameId = Array.isArray(req.params.game_id) ? req.params.game_id[0] : req.params.game_id;
      const result = settleGame(gameId, Number(home_score), Number(away_score));
      computeSourceAccuracy();
      return res.json({ success: true, ...result });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/pipeline/recompute-accuracy
   *
   * Force-recompute source accuracy stats from existing settled outcomes.
   * Useful after manual outcome edits via POST /api/outcomes.
   */
  app.post("/api/pipeline/recompute-accuracy", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      computeSourceAccuracy();
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /* ══════════════════════════════════════════════════════
     BACKFILL — admin-gated
     ══════════════════════════════════════════════════════ */

  /**
   * POST /api/pipeline/backfill
   *
   * Trigger the full historical backfill.
   * Re-entrant: completed phases are skipped automatically.
   * This is a long-running operation (~5–20 min for full backfill).
   *
   * Body (all optional — defaults run all seasons):
   * {
   *   "password": "...",
   *   "nfl":  { "seasons": [2024, 2025] },
   *   "cfb":  { "seasons": [2024, 2025] },
   *   "nba":  { "seasons": ["2024-25", "2025-26"] },
   *   "mlb":  { "seasons": [2025, 2026] },
   *   "skipProcessing": false,
   *   "skipSettlement": false,
   *   "resetPhases": ["MLB"]   // clear phase records before running (forces re-run)
   * }
   */
  app.post("/api/pipeline/backfill", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const { nfl, cfb, nba, mlb, skipProcessing, skipSettlement, resetPhases } = req.body ?? {};
      const result = await runFullBackfill({ nfl, cfb, nba, mlb, skipProcessing, skipSettlement, resetPhases });
      return res.json({ success: result.errors.length === 0, ...result });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/pipeline/backfill-status
   *
   * Returns the current state of each backfill phase.
   * No auth required — read-only progress display.
   */
  app.get("/api/pipeline/backfill-status", (_req: Request, res: Response) => {
    try {
      const phases = getBackfillStatus();
      const summary = {
        total: phases.length,
        done: phases.filter(p => p.status === "done").length,
        running: phases.filter(p => p.status === "running").length,
        error: phases.filter(p => p.status === "error").length,
        pending: phases.filter(p => p.status === "pending").length,
      };
      return res.json({ summary, phases });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });
  /* ══════════════════════════════════════════════════════
     CALIBRATION — admin-gated
     ══════════════════════════════════════════════════════ */

  /**
   * POST /api/pipeline/calibrate
   *
   * Run the calibration engine against all settled outcomes.
   * Returns a CalibrationReport with component correlations and suggested weights.
   * Suggested weights are NOT auto-applied — review before changing scorer.ts.
   *
   * Body: { "password": "..." }
   */
  app.post("/api/pipeline/calibrate", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const report = runCalibration();
      return res.json({ success: true, report });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/stats/accuracy-ledger
   *
   * Full accuracy ledger: hit rates and CLV by league, signal_type, and (optionally) season.
   * Sourced from the pipeline_source_accuracy table, populated by computeSourceAccuracy().
   *
   * Query params:
   *   league — filter to a specific league (NBA | MLB | NFL | CFB)
   *
   * No auth required — display-only.
   */
  app.get("/api/stats/accuracy-ledger", (req: Request, res: Response) => {
    try {
      const { league } = req.query as { league?: string };
      const db = getPipelineDb();

      const conds: string[] = [];
      const params: unknown[] = [];
      if (league) {
        const valid = ["NBA", "MLB", "NFL", "CFB"];
        if (!valid.includes(league.toUpperCase())) {
          return res.status(400).json({ error: `league must be one of: ${valid.join(", ")}` });
        }
        conds.push("league = ?");
        params.push(league.toUpperCase());
      }
      const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";

      const rows = db.prepare(
        `SELECT * FROM pipeline_source_accuracy ${where} ORDER BY league, signal_type NULLS FIRST`
      ).all(...params) as any[];

      // Calibration is only "available" beside a ledger that actually graded
      // something, and only from a calibration row that saw samples. A
      // calibration row left over from an earlier population (or written with
      // sample_size 0) next to an empty / all-zero ledger used to read as
      // calibration_available: true with that stale computed_at.
      const graded = rows.some((r) => Number(r.total_signals) > 0);
      const sampled = getStoredCalibration().filter((c) => Number(c.sample_size) > 0);
      const available = graded && sampled.length > 0;

      return res.json({
        count: rows.length,
        ledger: rows,
        calibration_available: available,
        // getStoredCalibration() is ordered computed_at DESC: newest sampled row.
        calibration_computed_at: available ? sampled[0].computed_at : null,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /* ══════════════════════════════════════════════════════
     SITUATION CHURN CLEANUP — admin-gated, destructive
     ══════════════════════════════════════════════════════

     The retroactive half of the ESPN daily-churn fix (#72/#73). Those stopped
     new duplicate situation_created events and restated snapshots from being
     written; this removes the ~1.1GB already in situation_events.

     There is deliberately no other way to start it. No boot hook, no ingestion
     hook, no cron: the last two situations outages were a boot-time job and an
     unbounded read loop on a service whose SQLite driver is synchronous, and a
     destructive job that can start itself is one that will start during a deploy
     with nobody watching. See server/pipeline/situation-bloat-cleanup.ts. */

  /**
   * POST /api/pipeline/admin/situation-cleanup
   *
   * Starts the cleanup in the BACKGROUND and returns immediately — the walk can
   * take minutes and an HTTP timeout must never decide whether a destructive job
   * finished.
   *
   * Body:
   * {
   *   "password": "...",
   *   "league": "NFL",            // REQUIRED. NBA | MLB | NFL | CFB
   *   "type": "roster",           // optional situation_type scope
   *   "maxSituations": 25,        // optional, default 25 — first runs are small
   *   "dryRun": false             // optional: plan everything, delete nothing
   * }
   *
   * Resumable: a second call continues from the previous run's cursor. A scope
   * that already carries a completion marker returns status "skipped" without
   * reading anything. Poll .../situation-cleanup/status for progress, and POST
   * .../situation-cleanup/stop to halt between chunks.
   */
  app.post("/api/pipeline/admin/situation-cleanup", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const { league, type, maxSituations, dryRun } = req.body ?? {};

      if (typeof league !== "string" || !league.trim()) {
        return res.status(400).json({ error: "league is required" });
      }
      const normalizedLeague = league.trim().toUpperCase();
      const VALID = ["NBA", "MLB", "NFL", "CFB"];
      if (!VALID.includes(normalizedLeague)) {
        return res.status(400).json({ error: `league must be one of: ${VALID.join(", ")}` });
      }
      if (type !== undefined && type !== null && (typeof type !== "string" || !type.trim())) {
        return res.status(400).json({ error: "type, when given, must be a non-empty string" });
      }
      if (maxSituations !== undefined && maxSituations !== null) {
        const parsed = Number(maxSituations);
        if (!Number.isFinite(parsed) || parsed < 1) {
          return res.status(400).json({ error: "maxSituations must be a number >= 1" });
        }
      }

      const { startSituationBloatCleanup } = await import("./situation-bloat-cleanup");
      const started = startSituationBloatCleanup({
        league: normalizedLeague,
        type: typeof type === "string" ? type.trim() : null,
        maxSituations: maxSituations === undefined || maxSituations === null ? undefined : Number(maxSituations),
        dryRun: dryRun === true,
      });

      if (!started.accepted) {
        return res.status(409).json({ error: started.reason ?? "already running", scope: started.scope });
      }
      return res.status(202).json({
        accepted: true,
        scope: started.scope,
        dryRun: dryRun === true,
        maxSituations: maxSituations === undefined || maxSituations === null ? 25 : Number(maxSituations),
        note: "running in background — poll GET /api/pipeline/admin/situation-cleanup/status",
      });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * POST /api/pipeline/admin/situation-cleanup/stop
   *
   * The kill switch. Sets a durable pipeline_meta flag that the job checks
   * between every chunk; the job then exits cleanly, having committed only whole
   * chunks, and leaves a cursor so a later call resumes where it stopped.
   * Starting a new run clears the flag.
   *
   * Body: { "password": "..." }
   */
  app.post("/api/pipeline/admin/situation-cleanup/stop", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const { requestSituationBloatCleanupStop } = await import("./situation-bloat-cleanup");
      return res.json(requestSituationBloatCleanupStop());
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * GET /api/pipeline/admin/situation-cleanup/status?password=...
   *
   * Live progress of the running job (or the last one to finish), plus the
   * durable per-scope completion markers and resume cursors.
   */
  app.get("/api/pipeline/admin/situation-cleanup/status", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const { getSituationBloatCleanupStatus } = await import("./situation-bloat-cleanup");
      return res.json(getSituationBloatCleanupStatus());
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  /* ══════════════════════════════════════════════════════
     VISION WEBHOOK — Manako Vision Agent ingest
     ══════════════════════════════════════════════════════ */

  /**
   * POST /api/signals/vision
   *
   * Receives Manako Vision Agent structured event payloads.
   * Verified via HMAC-SHA256 signature in x-manako-signature header.
   * Acknowledges in <500ms; ingest runs async.
   *
   * Body: ManakoEvent JSON
   */
  app.post("/api/signals/vision", async (req: Request, res: Response) => {
    const { verifyManakoSignature } = await import("../auth/manakoWebhook");
    const { mapManakoEvent } = await import("./manakoMapper");
    const { ingestVisualSignal } = await import("./visualIngest");

    const signature = (req.headers["x-manako-signature"] as string | undefined) ?? null;
    const rawBody = ((req as any).rawBody as Buffer | undefined)?.toString("utf8") ?? JSON.stringify(req.body);

    if (!verifyManakoSignature(signature, process.env.MANAKO_WEBHOOK_SECRET, rawBody)) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const signal = mapManakoEvent(req.body);
    if (!signal) {
      console.log("[Manako] Unmapped output_label:", req.body?.output_label);
      return res.json({ status: "discarded" });
    }

    // Acknowledge immediately — ingest async to stay under 500ms
    ingestVisualSignal(signal).catch((err: any) => console.error("[Manako ingest error]", err));
    return res.json({ status: "accepted" });
  });

  console.log("[pipeline] Routes registered");
}
