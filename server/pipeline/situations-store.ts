import type Database from "better-sqlite3";
import { randomUUID } from "crypto";

import { computeCanonicalHash } from "./canonical-hash";
import { getPipelineDb } from "./store";
import { currentEpisodeStartMs, episodeTimeMs } from "./situation-episode";
import type {
  Situation,
  SituationConfidenceExplanation,
  SituationConfidenceHistory,
  SituationEvent,
  SituationPublicConfirmation,
  SituationRelationship,
  SituationSnapshot,
  SituationStateHistory,
} from "./situations-contract";

const APPEND_ONLY_TABLES = [
  "situations",
  "situation_events",
  "situation_snapshots",
  "situation_confidence_history",
  "situation_state_history",
  "situation_relationships",
  "situation_public_confirmations",
  "situation_founding_audit",
] as const;

/**
 * Handles whose `situations` table is already known to carry the player-headshot
 * columns. ensureSituationSchema runs on every situations-store call, and the
 * /api/v2/situations path makes ~1,500 of them per request — 78ms of pure
 * PRAGMA table_info(situations) on a prod-shaped DB, re-reading a schema that
 * cannot have changed. Keyed on the handle (not the path) because getPipelineDb
 * hands back a new Database when the file is replaced, and a WeakSet lets a
 * closed test handle be collected.
 *
 * Safe to cache because ALTER TABLE ADD COLUMN is the only writer and nothing
 * in the codebase drops or recreates `situations` — a fresh DB is a fresh
 * handle, which misses the cache and runs the migration.
 */
const playerColumnsReady = new WeakSet<Database.Database>();

/** Test hook: forget the cached result for one handle, so the next call re-checks. */
export function resetSituationPlayerColumnCache(db: Database.Database): void {
  playerColumnsReady.delete(db);
}

function ensureSituationPlayerColumns(db: Database.Database): void {
  if (playerColumnsReady.has(db)) return;
  // Migrate pre-existing DBs to carry the player headshot passenger. ALTER TABLE
  // ADD COLUMN is a schema op, not a row UPDATE/DELETE, so the append-only guards
  // do not fire. Existing rows read back NULL, which is the correct "no headshot".
  const situationCols = db.prepare("PRAGMA table_info(situations)").all() as { name: string }[];
  if (!situationCols.some((c) => c.name === "player_espn_id")) {
    db.prepare("ALTER TABLE situations ADD COLUMN player_espn_id TEXT").run();
  }
  if (!situationCols.some((c) => c.name === "player_jersey")) {
    db.prepare("ALTER TABLE situations ADD COLUMN player_jersey TEXT").run();
  }
  playerColumnsReady.add(db);
}

export function ensureSituationSchema(db: Database.Database = getPipelineDb()): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS situations (
      situation_id            TEXT PRIMARY KEY,
      canonical_hash          TEXT NOT NULL,
      sport                   TEXT NOT NULL,
      league                  TEXT NOT NULL,
      game_id                 TEXT,
      teams_json              TEXT NOT NULL DEFAULT '[]',
      players_json            TEXT NOT NULL DEFAULT '[]',
      player_espn_id          TEXT,
      player_jersey           TEXT,
      situation_type          TEXT NOT NULL,
      semantic_fingerprint    TEXT NOT NULL,
      created_from_event_id   TEXT,
      created_at              TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_situations_league_type
      ON situations(league, situation_type, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_situations_game
      ON situations(game_id, created_at DESC);

    -- Family lookup for the engine's miss-path episode resolver
    -- (situations-engine.ts): every row sharing one base identity fingerprint.
    CREATE INDEX IF NOT EXISTS idx_situations_canonical_hash
      ON situations(canonical_hash, created_at);

    CREATE TABLE IF NOT EXISTS situation_events (
      event_id                TEXT PRIMARY KEY,
      situation_id            TEXT NOT NULL,
      kind                    TEXT NOT NULL,
      raw_event_id            TEXT,
      normalized_event_id     TEXT,
      source_id               TEXT,
      observed_at             TEXT NOT NULL,
      recorded_at             TEXT NOT NULL,
      replay_hash             TEXT NOT NULL,
      lineage_hash            TEXT NOT NULL,
      payload_json            TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_situation_events_situation
      ON situation_events(situation_id, recorded_at ASC, event_id ASC);

    CREATE INDEX IF NOT EXISTS idx_situation_events_lineage
      ON situation_events(lineage_hash);

    CREATE TABLE IF NOT EXISTS situation_snapshots (
      snapshot_id             TEXT PRIMARY KEY,
      situation_id            TEXT NOT NULL,
      lifecycle_state         TEXT NOT NULL,
      confidence_score        REAL NOT NULL,
      confidence_json         TEXT NOT NULL,
      summary                 TEXT NOT NULL,
      escalation_score        REAL NOT NULL,
      timing_pressure         TEXT NOT NULL,
      evidence_event_ids_json TEXT NOT NULL DEFAULT '[]',
      replay_hash             TEXT NOT NULL,
      previous_snapshot_hash  TEXT,
      created_at              TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_situation_snapshots_situation
      ON situation_snapshots(situation_id, created_at DESC, snapshot_id ASC);

    CREATE INDEX IF NOT EXISTS idx_situation_snapshots_replay
      ON situation_snapshots(replay_hash);

    CREATE TABLE IF NOT EXISTS situation_confidence_history (
      history_id              TEXT PRIMARY KEY,
      situation_id            TEXT NOT NULL,
      previous_confidence     REAL,
      new_confidence          REAL NOT NULL,
      factor_breakdown_json   TEXT NOT NULL,
      reasoning_json          TEXT NOT NULL DEFAULT '[]',
      event_id                TEXT,
      replay_hash             TEXT NOT NULL,
      created_at              TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_situation_confidence_history_situation
      ON situation_confidence_history(situation_id, created_at ASC, history_id ASC);

    CREATE TABLE IF NOT EXISTS situation_state_history (
      history_id              TEXT PRIMARY KEY,
      situation_id            TEXT NOT NULL,
      previous_state          TEXT,
      new_state               TEXT NOT NULL,
      transition_reason       TEXT NOT NULL,
      trigger_event_id        TEXT,
      metadata_json           TEXT NOT NULL DEFAULT '{}',
      replay_hash             TEXT NOT NULL,
      created_at              TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_situation_state_history_situation
      ON situation_state_history(situation_id, created_at ASC, history_id ASC);

    CREATE TABLE IF NOT EXISTS situation_relationships (
      relationship_id         TEXT PRIMARY KEY,
      source_situation_id     TEXT NOT NULL,
      target_situation_id     TEXT NOT NULL,
      relationship_type       TEXT NOT NULL,
      confidence              REAL NOT NULL,
      reasoning_json          TEXT NOT NULL DEFAULT '[]',
      created_at              TEXT NOT NULL,
      replay_hash             TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_situation_relationships_source
      ON situation_relationships(source_situation_id, relationship_type, created_at ASC);

    CREATE INDEX IF NOT EXISTS idx_situation_relationships_target
      ON situation_relationships(target_situation_id, relationship_type, created_at ASC);

    -- Durable record of how many situation_created (founding) rows a situation
    -- carried BEFORE the retroactive churn cleanup deleted the duplicates. The
    -- corrupted-situation confidence guard counts those rows to decide whether a
    -- headline is trustworthy; once they are deleted the live count collapses to
    -- 1 and the guard would silently stop firing on situations that are still
    -- corrupted. This table is that count's permanent home, so the read path
    -- survives the cleanup. One row per situation, written by the cleanup job in
    -- the same transaction as (and immediately before) that situation's deletes.
    CREATE TABLE IF NOT EXISTS situation_founding_audit (
      situation_id            TEXT PRIMARY KEY,
      founding_row_count      INTEGER NOT NULL,
      kept_event_id           TEXT,
      keep_key_source         TEXT NOT NULL,
      deleted_row_count       INTEGER NOT NULL DEFAULT 0,
      audited_at              TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS situation_public_confirmations (
      situation_id            TEXT PRIMARY KEY,
      confirmed_at            TEXT NOT NULL,
      detection_lead_minutes  INTEGER NOT NULL,
      source_name             TEXT NOT NULL,
      confirmation_reason     TEXT NOT NULL,
      raw_event_id            TEXT,
      created_at              TEXT NOT NULL
    );
  `);

  ensureSituationPlayerColumns(db);

  installAppendOnlyGuards(db);
  ensureSituationGameResolutionSchema(db);
}

/**
 * The founding-row index, deliberately NOT part of `ensureSituationSchema`.
 *
 * `getCleanFoundingSituationConfidences` counts a situation's
 * `kind = 'situation_created'` rows. `idx_situation_events_situation` is
 * `(situation_id, recorded_at, event_id)` and carries no `kind`, so that COUNT
 * seeks to the situation and then fetches every one of its ~97 event rows to
 * test `kind` — 688,700 fat-row fetches to produce 7,100 integers, and
 * `payload_json` is the single biggest thing in this database. Measured on a
 * prod-row-count fixture: **15,076ms -> 164ms, 92x**, for 124 KiB of index,
 * because only 7,100 of 688,700 event rows satisfy the predicate.
 *
 * WHY IT IS NOT IN `ensureSituationSchema`, which is where a reader would put
 * it. That function runs lazily, on the first situations-store call of the
 * process. With the warm-up gate from #82 in place, on a database that does not
 * already have this index the first such call is the boot ingestion cycle's
 * situations engine — **on the main thread, ~45s after listen, inside the cycle
 * that already blocked 16.8s on Oct 8.** A 30-90s index build there is a
 * health-check kill. So the build is placed on the pre-listen boot path
 * instead (`server/index.ts`, before `httpServer.listen`), where nothing is
 * serving, no ingestion is running, and the only cost is a one-time delay to
 * port bind against Render's 15-minute start-command budget.
 *
 * It is also not hand-built on prod: a hand-build holds the write lock for the
 * whole 30-90s while ingestion is live, and nothing in this repo sets
 * `busy_timeout`, so better-sqlite3's 5,000ms default means each blocked
 * main-thread write waits 5s and then throws `SQLITE_BUSY` — and 5s is exactly
 * the health-check budget.
 *
 * `IF NOT EXISTS` makes this a catalog no-op on every boot after the first.
 *
 * KEEP THE PREDICATE A LITERAL. Measured: SQLite plans partial-index
 * eligibility from the bound VALUE, and re-plans when it changes — binding
 * 'situation_created' to a `kind = ?` form does pick this index, while binding
 * 'situation_matched' falls back to idx_situation_events_situation, both
 * returning correct counts. So a bound parameter is not wrong, it is
 * conditional: the plan then depends on the argument the caller passes. The
 * literal makes it unconditional, which is the property worth having on a
 * statement whose fallback is 15 seconds. See
 * situation-events-founding-index.test.ts, which pins the plan for the
 * subquery as it is actually prepared, read out of this file's own SQL.
 */
export function ensureSituationFoundingIndex(db: Database.Database = getPipelineDb()): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_situation_events_founding
      ON situation_events(situation_id) WHERE kind = 'situation_created';
  `);
}

/**
 * Backfill resolution table for situations whose game_id is NULL.
 *
 * The situations table is strictly append-only (BEFORE UPDATE / BEFORE DELETE
 * triggers both RAISE(ABORT)), so a NULL game_id can never be filled in place.
 * This side table records the resolved game_id for a situation without ever
 * touching situations. Readers LEFT JOIN it and COALESCE.
 *
 * NOTE ON KEY TYPE: situations.situation_id is TEXT (e.g. "sit_...."), so this
 * key is TEXT — NOT the INTEGER the original spec proposed. An INTEGER-affinity
 * column would coerce the text ids to 0 on both storage and join comparison,
 * collapsing every row onto the same key and breaking the LEFT JOIN entirely.
 *
 * This table is deliberately NOT append-only: it is a re-runnable backfill
 * artifact and is not added to APPEND_ONLY_TABLES / does not get guard triggers.
 */
export function ensureSituationGameResolutionSchema(db: Database.Database = getPipelineDb()): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS situation_game_resolution (
      situation_id            TEXT NOT NULL,
      resolved_game_id        TEXT NOT NULL,
      resolved_at             TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (situation_id)
    );
  `);
}

export function insertSituation(situation: Situation, db: Database.Database = getPipelineDb()): Situation {
  ensureSituationSchema(db);
  const result = db.prepare(`
    INSERT OR IGNORE INTO situations (
      situation_id, canonical_hash, sport, league, game_id, teams_json, players_json,
      player_espn_id, player_jersey, situation_type, semantic_fingerprint, created_from_event_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    situation.situation_id,
    situation.canonical_hash,
    situation.sport,
    situation.league,
    situation.game_id,
    stableJson(situation.teams),
    stableJson(situation.players),
    situation.player_espn_id ?? null,
    situation.player_jersey ?? null,
    situation.situation_type,
    situation.semantic_fingerprint,
    situation.created_from_event_id,
    situation.created_at,
  );
  assertIdempotentInsert(db, "situations", "situation_id", situation.situation_id, "canonical_hash", situation.canonical_hash, result.changes);
  return situation;
}

export function appendSituationEvent(event: SituationEvent, db: Database.Database = getPipelineDb()): SituationEvent {
  ensureSituationSchema(db);
  const result = db.prepare(`
    INSERT OR IGNORE INTO situation_events (
      event_id, situation_id, kind, raw_event_id, normalized_event_id, source_id,
      observed_at, recorded_at, replay_hash, lineage_hash, payload_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    event.event_id,
    event.situation_id,
    event.kind,
    event.raw_event_id,
    event.normalized_event_id,
    event.source_id,
    event.observed_at,
    event.recorded_at,
    event.replay_hash,
    event.lineage_hash,
    stableJson(event.payload),
  );
  assertIdempotentInsert(db, "situation_events", "event_id", event.event_id, "replay_hash", event.replay_hash, result.changes);
  return event;
}

export function appendSituationSnapshot(snapshot: SituationSnapshot, db: Database.Database = getPipelineDb()): SituationSnapshot {
  ensureSituationSchema(db);
  const result = db.prepare(`
    INSERT OR IGNORE INTO situation_snapshots (
      snapshot_id, situation_id, lifecycle_state, confidence_score, confidence_json,
      summary, escalation_score, timing_pressure, evidence_event_ids_json,
      replay_hash, previous_snapshot_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    snapshot.snapshot_id,
    snapshot.situation_id,
    snapshot.lifecycle_state,
    snapshot.confidence.score,
    stableJson(snapshot.confidence),
    snapshot.summary,
    snapshot.escalation_score,
    snapshot.timing_pressure,
    stableJson(snapshot.evidence_event_ids),
    snapshot.replay_hash,
    snapshot.previous_snapshot_hash,
    snapshot.created_at,
  );
  assertIdempotentInsert(db, "situation_snapshots", "snapshot_id", snapshot.snapshot_id, "replay_hash", snapshot.replay_hash, result.changes);
  return snapshot;
}

export function appendSituationConfidenceHistory(
  history: SituationConfidenceHistory,
  db: Database.Database = getPipelineDb(),
): SituationConfidenceHistory {
  ensureSituationSchema(db);
  const result = db.prepare(`
    INSERT OR IGNORE INTO situation_confidence_history (
      history_id, situation_id, previous_confidence, new_confidence,
      factor_breakdown_json, reasoning_json, event_id, replay_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    history.history_id,
    history.situation_id,
    history.previous_confidence,
    history.new_confidence,
    stableJson(history.factor_breakdown),
    stableJson(history.reasoning),
    history.event_id,
    history.replay_hash,
    history.created_at,
  );
  assertIdempotentInsert(db, "situation_confidence_history", "history_id", history.history_id, "replay_hash", history.replay_hash, result.changes);
  return history;
}

export function appendSituationStateHistory(
  history: SituationStateHistory,
  db: Database.Database = getPipelineDb(),
): SituationStateHistory {
  ensureSituationSchema(db);
  const result = db.prepare(`
    INSERT OR IGNORE INTO situation_state_history (
      history_id, situation_id, previous_state, new_state, transition_reason,
      trigger_event_id, metadata_json, replay_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    history.history_id,
    history.situation_id,
    history.previous_state,
    history.new_state,
    history.transition_reason,
    history.trigger_event_id,
    stableJson(history.metadata),
    history.replay_hash,
    history.created_at,
  );
  assertIdempotentInsert(db, "situation_state_history", "history_id", history.history_id, "replay_hash", history.replay_hash, result.changes);
  return history;
}

export function appendSituationRelationship(
  relationship: SituationRelationship,
  db: Database.Database = getPipelineDb(),
): SituationRelationship {
  ensureSituationSchema(db);
  const result = db.prepare(`
    INSERT OR IGNORE INTO situation_relationships (
      relationship_id, source_situation_id, target_situation_id, relationship_type,
      confidence, reasoning_json, created_at, replay_hash
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    relationship.relationship_id,
    relationship.source_situation_id,
    relationship.target_situation_id,
    relationship.relationship_type,
    relationship.confidence,
    stableJson(relationship.reasoning),
    relationship.created_at,
    relationship.replay_hash,
  );
  assertIdempotentInsert(db, "situation_relationships", "relationship_id", relationship.relationship_id, "replay_hash", relationship.replay_hash, result.changes);
  return relationship;
}

/**
 * Insert-once record of the first mainstream pickup of a situation.
 * PRIMARY KEY on situation_id + INSERT OR IGNORE means the first
 * confirmation is canonical — later pickups never overwrite it.
 * Returns true only when this call recorded the confirmation.
 */
export function insertSituationPublicConfirmation(
  confirmation: SituationPublicConfirmation,
  db: Database.Database = getPipelineDb(),
): boolean {
  ensureSituationSchema(db);
  const result = db.prepare(`
    INSERT OR IGNORE INTO situation_public_confirmations (
      situation_id, confirmed_at, detection_lead_minutes, source_name,
      confirmation_reason, raw_event_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    confirmation.situation_id,
    confirmation.confirmed_at,
    confirmation.detection_lead_minutes,
    confirmation.source_name,
    confirmation.confirmation_reason,
    confirmation.raw_event_id,
    confirmation.created_at,
  );
  return result.changes > 0;
}

export function getSituationPublicConfirmation(
  situationId: string,
  db: Database.Database = getPipelineDb(),
): SituationPublicConfirmation | null {
  ensureSituationSchema(db);
  const row = db.prepare(`
    SELECT * FROM situation_public_confirmations WHERE situation_id = ?
  `).get(situationId) as any;
  if (!row) return null;
  return deserializePublicConfirmation(row);
}

/** Shared by the single-id and batched readers so both shape rows identically. */
function deserializePublicConfirmation(row: any): SituationPublicConfirmation {
  return {
    situation_id: row.situation_id,
    confirmed_at: row.confirmed_at,
    detection_lead_minutes: row.detection_lead_minutes,
    source_name: row.source_name,
    confirmation_reason: row.confirmation_reason,
    raw_event_id: row.raw_event_id,
    created_at: row.created_at,
  };
}

export function listSituationsForMatching(opts: {
  readonly league: string;
  readonly situation_type?: string;
  readonly limit?: number;
}, db: Database.Database = getPipelineDb()): CanonicalSituationRecord[] {
  ensureSituationSchema(db);
  const params: unknown[] = [opts.league];
  let where = "WHERE s.league = ?";
  if (opts.situation_type) {
    where += " AND s.situation_type = ?";
    params.push(opts.situation_type);
  }
  params.push(opts.limit ?? 100);

  // Pull the actual latest snapshot row via a correlated subquery (same pattern
  // as listCanonicalSituations), so every snapshot column is present for
  // deserializeCanonicalSituationRecord. The old MAX(ss.created_at) aggregate
  // returned only a timestamp, leaving snapshot_id/confidence_json/etc. absent —
  // so latest_snapshot always deserialized to null and isUsableSituation filtered
  // out every candidate.
  const rows = db.prepare(`
    SELECT
      s.*,
      latest.snapshot_id,
      latest.lifecycle_state,
      latest.confidence_score,
      latest.confidence_json,
      latest.summary,
      latest.escalation_score,
      latest.timing_pressure,
      latest.evidence_event_ids_json,
      latest.replay_hash AS snapshot_replay_hash,
      latest.previous_snapshot_hash,
      latest.created_at AS snapshot_created_at,
      latest.created_at AS latest_snapshot_at,
      r.resolved_game_id
    FROM situations s
    LEFT JOIN situation_snapshots latest
      ON latest.snapshot_id = (
        SELECT ss.snapshot_id
        FROM situation_snapshots ss
        WHERE ss.situation_id = s.situation_id
        ORDER BY ss.created_at DESC, ss.snapshot_id ASC
        LIMIT 1
      )
    LEFT JOIN situation_game_resolution r ON r.situation_id = s.situation_id
    ${where}
    ORDER BY COALESCE(latest.created_at, s.created_at) DESC, s.situation_id ASC
    LIMIT ?
  `).all(...params);

  // MATCH_PROBE: raw row shape before deserialization
  if (rows.length > 0) {
    const r = rows[0] as Record<string, unknown>;
    console.log(`[MATCH_PROBE] list_raw league=${opts.league} type=${opts.situation_type} count=${rows.length} keys=${JSON.stringify(Object.keys(r))} snapshot_id=${r["snapshot_id"] ?? "MISSING"} latest_snapshot_at=${r["latest_snapshot_at"] ?? "NULL"}`);
  } else {
    console.log(`[MATCH_PROBE] list_raw league=${opts.league} type=${opts.situation_type} count=0`);
  }

  const deserialized = rows.map(deserializeCanonicalSituationRecord);

  // MATCH_PROBE: what isUsableSituation evaluates against
  for (const record of deserialized.slice(0, 3)) {
    console.log(`[MATCH_PROBE] usable_check sit=${record.situation_id} has_snapshot=${record.latest_snapshot !== null} confidence=${record.latest_snapshot?.confidence.score ?? "N/A"}`);
  }

  return deserialized.filter(isUsableSituation);
}

/**
 * Why a situation's surviving founding row was chosen — see
 * {@link SituationFoundingAudit.keep_key_source}.
 *
 * A situation records the normalized event it was founded from in
 * `situations.created_from_event_id`, so that is the authoritative keep key: the
 * `situation_created` row whose `normalized_event_id` matches it is the real
 * founder. Measured on prod 2026-10-02, 450 situations have an EARLIEST
 * `situation_created` row that is not that founder, so "keep the first row by
 * recorded_at" would have thrown away the founder on every one of them.
 * Falling back to the earliest row is correct only when no row matches.
 */
export type SituationFoundingKeepKeySource =
  /** A founding row carried `situations.created_from_event_id`. */
  | "created_from_event_id"
  /** `created_from_event_id` is set but no founding row carries it. */
  | "earliest_no_match"
  /** `created_from_event_id` is NULL on the situation. */
  | "earliest_no_created_from";

export interface SituationFoundingAudit {
  readonly situation_id: string;
  /** `situation_created` row count BEFORE the cleanup deleted the duplicates. */
  readonly founding_row_count: number;
  /** The `situation_created` row kept (the founder, or the earliest fallback). */
  readonly kept_event_id: string | null;
  readonly keep_key_source: SituationFoundingKeepKeySource;
  readonly deleted_row_count: number;
  readonly audited_at: string;
}

/**
 * The audit row for one situation — a primary-key point lookup.
 *
 * Deliberately per-situation: a single `GROUP BY ... WHERE kind =
 * 'situation_created'` over situation_events measured 208s on prod, so no read
 * path may aggregate that table whole. This touches one PK row instead.
 */
export function getSituationFoundingAudit(
  situationId: string,
  db: Database.Database = getPipelineDb(),
): SituationFoundingAudit | null {
  ensureSituationSchema(db);
  const row = db.prepare(`
    SELECT situation_id, founding_row_count, kept_event_id, keep_key_source,
           deleted_row_count, audited_at
    FROM situation_founding_audit
    WHERE situation_id = ?
  `).get(situationId) as SituationFoundingAudit | undefined;
  return row ?? null;
}

/**
 * Write a situation's founding audit row.
 *
 * INSERT OR IGNORE: the table is append-only (guard triggers), and the cleanup
 * job is resumable, so re-encountering an already-audited situation must be a
 * no-op rather than an abort. The first write wins, which is the right one —
 * it was taken before any of that situation's rows were deleted.
 */
export function recordSituationFoundingAudit(
  audit: SituationFoundingAudit,
  db: Database.Database = getPipelineDb(),
): void {
  ensureSituationSchema(db);
  db.prepare(`
    INSERT OR IGNORE INTO situation_founding_audit (
      situation_id, founding_row_count, kept_event_id, keep_key_source,
      deleted_row_count, audited_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    audit.situation_id,
    audit.founding_row_count,
    audit.kept_event_id,
    audit.keep_key_source,
    audit.deleted_row_count,
    audit.audited_at,
  );
}

/**
 * Latest headline confidence of every "clean" situation — one whose distinct
 * `situation_created` (founding) rows number exactly 1 AND which carries no
 * founding-audit row recording a higher historical count. These are the
 * situations that were detected once and never re-founded, so their confidence
 * is not inflated by duplicate founding evidence. The confidence guard uses this
 * cohort to build a per-(league, situation_type) baseline that corrupted
 * situations are capped to. Rows with no snapshot (null confidence) are excluded.
 *
 * The audit clause is what keeps the baseline honest across the retroactive
 * churn cleanup. That cleanup deletes the duplicate `situation_created` rows, so
 * every situation it touches would afterwards satisfy `COUNT(*) = 1` and join
 * this cohort — carrying its INFLATED confidence into the very baseline that is
 * supposed to cap it, which would raise the cap for every corrupted situation of
 * the same league + type. A situation that was ever corrupted stays out of the
 * cohort permanently, whatever its live row count says.
 */
export function getCleanFoundingSituationConfidences(
  db: Database.Database = getPipelineDb(),
): { league: string; situation_type: string; confidence_score: number }[] {
  ensureSituationSchema(db);
  const rows = db.prepare(`
    SELECT league, situation_type, confidence_score FROM (
      SELECT
        s.league AS league,
        s.situation_type AS situation_type,
        (
          SELECT ss.confidence_score
          FROM situation_snapshots ss
          WHERE ss.situation_id = s.situation_id
          ORDER BY ss.created_at DESC, ss.snapshot_id ASC
          LIMIT 1
        ) AS confidence_score
      FROM situations s
      WHERE (
        SELECT COUNT(*)
        FROM situation_events se
        WHERE se.situation_id = s.situation_id
          AND se.kind = 'situation_created'
      ) = 1
      -- "> 1" mirrors CORRUPTED_FOUNDING_ROW_THRESHOLD (1): more than one
      -- founding row ever recorded means the situation was mis-founded, so it is
      -- excluded even though the cleanup has since collapsed its live count to 1.
      AND NOT EXISTS (
        SELECT 1
        FROM situation_founding_audit a
        WHERE a.situation_id = s.situation_id
          AND a.founding_row_count > 1
      )
    )
    WHERE confidence_score IS NOT NULL
  `).all() as { league: string; situation_type: string; confidence_score: number }[];
  return rows;
}

export function getLatestSituationSnapshot(
  situationId: string,
  db: Database.Database = getPipelineDb(),
): SituationSnapshot | null {
  ensureSituationSchema(db);
  const row = db.prepare(`
    SELECT *
    FROM situation_snapshots
    WHERE situation_id = ?
    ORDER BY created_at DESC, snapshot_id ASC
    LIMIT 1
  `).get(situationId);
  return row ? deserializeSnapshot(row) : null;
}

export interface CanonicalSituationRecord extends Situation {
  readonly latest_snapshot: SituationSnapshot | null;
  readonly latest_snapshot_at: string | null;
}
const SITUATION_NOISE_PATTERNS = [
  /transfer your tickets/i,
  /download tickets/i,
  /how to transfer/i,
  /&amp;/,
  /roster move changes roster availability and may affect downstream/i,
  /may affect downstream sports context/i,
  /account transfer/i,
  /operator.?note/i,
];

function isUsableSituation(record: CanonicalSituationRecord): boolean {
  const summary = record.latest_snapshot?.summary ?? "";
  const title = record.situation_type ?? "";
  // Suppress situations with no snapshot at all
  if (!record.latest_snapshot) return false;
  // Suppress situations with noise content in summary
  if (SITUATION_NOISE_PATTERNS.some((p) => p.test(summary))) return false;
  // Suppress situations with confidence below 15 and only one evidence event
  const confidence = record.latest_snapshot.confidence.score;
  const evidenceCount = record.latest_snapshot.evidence_event_ids.length;
  if (confidence < 15 && evidenceCount <= 1) return false;
  return true;
}

export function listCanonicalSituations(opts: {
  readonly league?: string;
  readonly sport?: string;
  readonly situation_type?: string;
  readonly state?: string;
  readonly active_only?: boolean;
  readonly order_by?: "escalation_score" | "confidence" | "updated_at";
  readonly limit?: number;
} = {}, db: Database.Database = getPipelineDb()): CanonicalSituationRecord[] {
  ensureSituationSchema(db);
  const params: unknown[] = [];
  const where: string[] = [];
  if (opts.league) {
    where.push("s.league = ?");
    params.push(opts.league);
  }
  if (opts.sport) {
    where.push("s.sport = ?");
    params.push(opts.sport);
  }
  if (opts.situation_type) {
    where.push("s.situation_type = ?");
    params.push(opts.situation_type);
  }
  if (opts.state) {
    where.push("latest.lifecycle_state = ?");
    params.push(opts.state);
  }
  if (opts.active_only) {
    where.push("(latest.lifecycle_state IS NULL OR latest.lifecycle_state IN ('watching', 'emerging', 'developing', 'escalating', 'confirmed', 'official', 'cooling'))");
  }
  where.push("(COALESCE(s.game_id, r.resolved_game_id) IS NULL OR g.game_time > datetime('now'))");
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  params.push(opts.limit ?? 100);
  const orderSql =
    opts.order_by === "escalation_score"
      ? "COALESCE(latest.escalation_score, 0) DESC, COALESCE(latest.created_at, s.created_at) DESC, s.situation_id ASC"
      : opts.order_by === "confidence"
        ? "COALESCE(latest.confidence_score, 0) DESC, COALESCE(latest.created_at, s.created_at) DESC, s.situation_id ASC"
        : "COALESCE(latest.created_at, s.created_at) DESC, s.situation_id ASC";

  const rows = db.prepare(`
    SELECT
      s.*,
      latest.snapshot_id,
      latest.lifecycle_state,
      latest.confidence_score,
      latest.confidence_json,
      latest.summary,
      latest.escalation_score,
      latest.timing_pressure,
      latest.evidence_event_ids_json,
      latest.replay_hash AS snapshot_replay_hash,
      latest.previous_snapshot_hash,
      latest.created_at AS snapshot_created_at,
      r.resolved_game_id
    FROM situations s
    LEFT JOIN situation_snapshots latest
      ON latest.snapshot_id = (
        SELECT ss.snapshot_id
        FROM situation_snapshots ss
        WHERE ss.situation_id = s.situation_id
        ORDER BY ss.created_at DESC, ss.snapshot_id ASC
        LIMIT 1
      )
    LEFT JOIN situation_game_resolution r ON r.situation_id = s.situation_id
    LEFT JOIN games g ON g.id = COALESCE(s.game_id, r.resolved_game_id)
    ${whereSql}
    ORDER BY ${orderSql}
    LIMIT ?
  `).all(...params);

  return rows.map(deserializeCanonicalSituationRecord);
}

/**
 * One situation by id: any league, any age, and whether or not its game has
 * started. The same row shape as listCanonicalSituations (same SELECT, same
 * deserializer), so the API maps it identically.
 *
 * The story page's lookup. It used to search the first 250 rows of
 * listCanonicalSituations ordered by last update across all leagues, which
 * also drops any situation whose game has started, so a story on the board
 * whose last update was a day and a half old answered 404.
 */
export function getCanonicalSituationRecord(
  situationId: string,
  db: Database.Database = getPipelineDb(),
): CanonicalSituationRecord | null {
  ensureSituationSchema(db);
  const row = db.prepare(`
    SELECT
      s.*,
      latest.snapshot_id,
      latest.lifecycle_state,
      latest.confidence_score,
      latest.confidence_json,
      latest.summary,
      latest.escalation_score,
      latest.timing_pressure,
      latest.evidence_event_ids_json,
      latest.replay_hash AS snapshot_replay_hash,
      latest.previous_snapshot_hash,
      latest.created_at AS snapshot_created_at,
      r.resolved_game_id
    FROM situations s
    LEFT JOIN situation_snapshots latest
      ON latest.snapshot_id = (
        SELECT ss.snapshot_id
        FROM situation_snapshots ss
        WHERE ss.situation_id = s.situation_id
        ORDER BY ss.created_at DESC, ss.snapshot_id ASC
        LIMIT 1
      )
    LEFT JOIN situation_game_resolution r ON r.situation_id = s.situation_id
    WHERE s.situation_id = ?
  `).get(situationId);
  return row ? deserializeCanonicalSituationRecord(row) : null;
}

export function listSituationEvents(
  situationId: string,
  db: Database.Database = getPipelineDb(),
): SituationEvent[] {
  ensureSituationSchema(db);
  const rows = db.prepare(`
    SELECT *
    FROM situation_events
    WHERE situation_id = ?
    ORDER BY recorded_at ASC, event_id ASC
  `).all(situationId);
  return rows.map(deserializeSituationEvent);
}

/* ─── Batched per-situation readers ────────────────────────────────────────────
 *
 * The /api/v2/situations request path read five tables once per situation. On a
 * prod-shaped fixture (3,700 situations, 150k live_signals, 75k outcomes) a
 * single `?league=NFL&limit=100` request ran 30,644 statements, and
 * `?limit=250&order_by=operational_visibility_score` ran 43,544. The per-id
 * reads themselves are all indexed seeks — the cost is the sheer count, and
 * worse, every one of those functions opens with ensureSituationSchema, which
 * is a ~40-statement CREATE TABLE / CREATE INDEX / CREATE TRIGGER script. That
 * alone was 1,503 repetitions of the full schema script per request.
 *
 * These readers take the whole id set, run one statement per 900 ids, and
 * return a Map keyed by situation_id. Each calls ensureSituationSchema exactly
 * once.
 *
 * ORDERING CONTRACT: every batched statement carries `situation_id ASC` ahead
 * of the per-situation sort keys the single-id version used, so rows arrive
 * grouped and each group is in the same order the single-id query returned.
 * Callers that fed a situation's events into a replay hash therefore see an
 * identical array. The `situation_id` prefix is also what lets the existing
 * (situation_id, …) indexes serve the batched form without a temp b-tree.
 *
 * MISSING IDS: an id with no rows is absent from the Map, and every caller
 * reads through `?? []` / `?? null`, matching the single-id functions' empty
 * array / null.
 */

/** Largest IN (...) list these readers will build. See store.BATCH_PARAM_LIMIT. */
const SITUATION_BATCH_LIMIT = 900;

function situationIdChunks(ids: readonly string[]): string[][] {
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += SITUATION_BATCH_LIMIT) {
    chunks.push(unique.slice(i, i + SITUATION_BATCH_LIMIT));
  }
  return chunks;
}

function placeholders(count: number): string {
  return new Array(count).fill("?").join(",");
}

/**
 * Run one batched statement per chunk and group the rows by situation_id.
 * `sql(count)` receives the chunk's placeholder count so the plan test can
 * explain the real string for any width.
 */
function groupBySituationId<T>(
  ids: readonly string[],
  db: Database.Database,
  sql: (count: number) => string,
  deserialize: (row: any) => T,
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  if (ids.length === 0) return grouped;
  for (const chunk of situationIdChunks(ids)) {
    const rows = db.prepare(sql(chunk.length)).all(...chunk) as any[];
    for (const row of rows) {
      const bucket = grouped.get(row.situation_id);
      if (bucket) bucket.push(deserialize(row));
      else grouped.set(row.situation_id, [deserialize(row)]);
    }
  }
  return grouped;
}

export function situationEventsByIdsSql(count: number): string {
  return `
    SELECT *
    FROM situation_events
    WHERE situation_id IN (${placeholders(count)})
    ORDER BY situation_id ASC, recorded_at ASC, event_id ASC
  `;
}

export function listSituationEventsForIds(
  situationIds: readonly string[],
  db: Database.Database = getPipelineDb(),
): Map<string, SituationEvent[]> {
  if (situationIds.length === 0) return new Map();
  ensureSituationSchema(db);
  return groupBySituationId(situationIds, db, situationEventsByIdsSql, deserializeSituationEvent);
}

export function situationStateHistoryByIdsSql(count: number): string {
  return `
    SELECT *
    FROM situation_state_history
    WHERE situation_id IN (${placeholders(count)})
    ORDER BY situation_id ASC, created_at ASC, history_id ASC
  `;
}

export function listSituationStateHistoryForIds(
  situationIds: readonly string[],
  db: Database.Database = getPipelineDb(),
): Map<string, SituationStateHistory[]> {
  if (situationIds.length === 0) return new Map();
  ensureSituationSchema(db);
  return groupBySituationId(situationIds, db, situationStateHistoryByIdsSql, deserializeStateHistory);
}

export function situationConfidenceHistoryByIdsSql(count: number): string {
  return `
    SELECT *
    FROM situation_confidence_history
    WHERE situation_id IN (${placeholders(count)})
    ORDER BY situation_id ASC, created_at ASC, history_id ASC
  `;
}

export function listSituationConfidenceHistoryForIds(
  situationIds: readonly string[],
  db: Database.Database = getPipelineDb(),
): Map<string, SituationConfidenceHistory[]> {
  if (situationIds.length === 0) return new Map();
  ensureSituationSchema(db);
  return groupBySituationId(situationIds, db, situationConfidenceHistoryByIdsSql, deserializeConfidenceHistory);
}

export function situationFoundingAuditByIdsSql(count: number): string {
  return `
    SELECT situation_id, founding_row_count, kept_event_id, keep_key_source,
           deleted_row_count, audited_at
    FROM situation_founding_audit
    WHERE situation_id IN (${placeholders(count)})
  `;
}

/** One row per situation (situation_id is the primary key), so Map not Map-of-array. */
export function getSituationFoundingAuditForIds(
  situationIds: readonly string[],
  db: Database.Database = getPipelineDb(),
): Map<string, SituationFoundingAudit> {
  const byId = new Map<string, SituationFoundingAudit>();
  if (situationIds.length === 0) return byId;
  ensureSituationSchema(db);
  for (const chunk of situationIdChunks(situationIds)) {
    const rows = db.prepare(situationFoundingAuditByIdsSql(chunk.length)).all(...chunk) as SituationFoundingAudit[];
    for (const row of rows) byId.set(row.situation_id, row);
  }
  return byId;
}

export function situationPublicConfirmationsByIdsSql(count: number): string {
  return `
    SELECT *
    FROM situation_public_confirmations
    WHERE situation_id IN (${placeholders(count)})
  `;
}

/** One row per situation (situation_id is the primary key). */
export function getSituationPublicConfirmationsForIds(
  situationIds: readonly string[],
  db: Database.Database = getPipelineDb(),
): Map<string, SituationPublicConfirmation> {
  const byId = new Map<string, SituationPublicConfirmation>();
  if (situationIds.length === 0) return byId;
  ensureSituationSchema(db);
  for (const chunk of situationIdChunks(situationIds)) {
    const rows = db.prepare(situationPublicConfirmationsByIdsSql(chunk.length)).all(...chunk) as any[];
    for (const row of rows) byId.set(row.situation_id, deserializePublicConfirmation(row));
  }
  return byId;
}

/**
 * Evidence depth for a situation, deduped to honest counts.
 *
 * `evidenceCount` counts DISTINCT observations — a distinct (source_id,
 * observed_at) pair among the evidentiary events (situation_created /
 * situation_matched, the kinds appended to a snapshot's evidence_event_ids).
 * Repeated re-polls / re-ingestions of the same underlying report share that
 * pair, so they collapse to one observation instead of inflating the count.
 * (Prod, 2026-09: injury evidence ran ~14x its distinct observations — 138 raw
 * events vs ~10 distinct — while roster/market/lineup tracked ~1:1.)
 *
 * `distinctSourceCount` answers the separate "independent corroboration"
 * question — how many distinct sources reported at all — which the "confirmed"
 * lifecycle gate really means to ask. This is computed in SQL (only the three
 * scalar columns, never the large payload JSON) so it stays cheap on the hot
 * evolve path. Both count the current episode only (see below).
 */
export function summarizeSituationEvidence(
  situationId: string,
  db: Database.Database = getPipelineDb(),
): { evidenceCount: number; distinctSourceCount: number } {
  ensureSituationSchema(db);
  const rows = db.prepare(`
    SELECT DISTINCT source_id, observed_at
    FROM situation_events
    WHERE situation_id = ?
      AND kind IN ('situation_created', 'situation_matched')
  `).all(situationId) as { source_id: string | null; observed_at: string }[];
  // Current episode only (situation-episode.ts): the latest run of evidence
  // with no gap over 72h. The id hash has no time in it, so a situation can
  // hold reports from different weeks; three insiders a week apart are not
  // three sources corroborating one story, and must not reach "confirmed".
  const timeOf = (row: { observed_at: string }) => episodeTimeMs({ observed_at: row.observed_at, recorded_at: "" });
  const startMs = currentEpisodeStartMs(rows.map(timeOf));
  const current = startMs == null ? rows : rows.filter((row) => (timeOf(row) ?? -Infinity) >= startMs);
  const sources = new Set(current.map(row => row.source_id ?? "unknown"));
  return { evidenceCount: current.length, distinctSourceCount: sources.size };
}

/**
 * Every situation row sharing one base identity (canonical_hash), with each
 * row's evidence times. Read only on the engine's miss path, to decide whether
 * a missed event belongs to an existing row or founds a new episode.
 *
 * Family rows come off idx_situations_canonical_hash. Evidence per row is the
 * summarizeSituationEvidence query shape: situation_id = ? through
 * idx_situation_events_situation, scalar columns only (payload_json is never
 * read). Bounded per situation, never a scan across situations. No LIMIT: a
 * cap would make "nearest" wrong for a large row.
 */
export function listSituationFamilyEvidence(
  canonicalHash: string,
  db: Database.Database = getPipelineDb(),
): { situation_id: string; created_at: string; evidence: { observed_at: string | null; recorded_at: string }[] }[] {
  ensureSituationSchema(db);
  const family = db.prepare(`
    SELECT situation_id, created_at
    FROM situations
    WHERE canonical_hash = ?
  `).all(canonicalHash) as { situation_id: string; created_at: string }[];
  if (family.length === 0) return [];
  const evidenceQ = db.prepare(`
    SELECT observed_at, recorded_at
    FROM situation_events
    WHERE situation_id = ?
      AND kind IN ('situation_created', 'situation_matched')
  `);
  return family.map((row) => ({
    situation_id: row.situation_id,
    created_at: row.created_at,
    evidence: evidenceQ.all(row.situation_id) as { observed_at: string | null; recorded_at: string }[],
  }));
}

export function listSituationConfidenceHistory(
  situationId: string,
  db: Database.Database = getPipelineDb(),
): SituationConfidenceHistory[] {
  ensureSituationSchema(db);
  const rows = db.prepare(`
    SELECT *
    FROM situation_confidence_history
    WHERE situation_id = ?
    ORDER BY created_at ASC, history_id ASC
  `).all(situationId);
  return rows.map(deserializeConfidenceHistory);
}

export function listSituationStateHistory(
  situationId: string,
  db: Database.Database = getPipelineDb(),
): SituationStateHistory[] {
  ensureSituationSchema(db);
  const rows = db.prepare(`
    SELECT *
    FROM situation_state_history
    WHERE situation_id = ?
    ORDER BY created_at ASC, history_id ASC
  `).all(situationId);
  return rows.map(deserializeStateHistory);
}

export function listSituationSnapshots(
  situationId: string,
  db: Database.Database = getPipelineDb(),
): SituationSnapshot[] {
  ensureSituationSchema(db);
  const rows = db.prepare(`
    SELECT *
    FROM situation_snapshots
    WHERE situation_id = ?
    ORDER BY created_at ASC, snapshot_id ASC
  `).all(situationId);
  return rows.map(deserializeSnapshot);
}

export function buildSituationEvent(input: Omit<SituationEvent, "event_id" | "replay_hash" | "lineage_hash">): SituationEvent {
  const replayPayload = {
    situation_id: input.situation_id,
    kind: input.kind,
    raw_event_id: input.raw_event_id,
    normalized_event_id: input.normalized_event_id,
    source_id: input.source_id,
    observed_at: input.observed_at,
    recorded_at: input.recorded_at,
    payload: input.payload,
  };
  const replayHash = computeCanonicalHash(replayPayload);
  const lineageHash = computeCanonicalHash({
    situation_id: input.situation_id,
    kind: input.kind,
    raw_event_id: input.raw_event_id,
    normalized_event_id: input.normalized_event_id,
    source_id: input.source_id,
    replay_hash: replayHash,
  });

  return {
    ...input,
    event_id: `se_${replayHash.slice(0, 24)}`,
    replay_hash: replayHash,
    lineage_hash: lineageHash,
  };
}

export function createHistoryId(prefix: string, payload: unknown): string {
  return `${prefix}_${computeCanonicalHash(payload).slice(0, 24)}`;
}

export function verifySituationAppendOnlyGuards(db: Database.Database = getPipelineDb()): { ok: boolean; missing: string[] } {
  ensureSituationSchema(db);
  return situationAppendOnlyGuardStatus(db);
}

/**
 * The same guard check WITHOUT ensureSituationSchema — a single read of
 * sqlite_master and nothing else.
 *
 * The churn cleanup verifies the guards after every chunk, and
 * ensureSituationSchema runs a full CREATE TABLE / CREATE INDEX / CREATE TRIGGER
 * script. Calling that from inside the cleanup loop would be wrong twice over:
 * it is a schema rebuild per chunk on the hot path, and — fatally — it would
 * RE-CREATE whichever guard trigger the chunk had just legitimately dropped,
 * so a chunk that crashed with the table unguarded would be papered over and
 * report ok. This function can only observe, never repair.
 */
export function situationAppendOnlyGuardStatus(
  db: Database.Database = getPipelineDb(),
): { ok: boolean; missing: string[] } {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[];
  const triggerNames = new Set(rows.map((row) => row.name));
  const missing: string[] = [];
  for (const table of APPEND_ONLY_TABLES) {
    for (const operation of ["update", "delete"]) {
      const trigger = `${table}_no_${operation}`;
      if (!triggerNames.has(trigger)) missing.push(trigger);
    }
  }
  return { ok: missing.length === 0, missing };
}

function appendOnlyGuardSql(table: string): string {
  return `
    CREATE TRIGGER IF NOT EXISTS ${table}_no_update
    BEFORE UPDATE ON ${table}
    BEGIN
      SELECT RAISE(ABORT, '${table} is append-only');
    END;

    CREATE TRIGGER IF NOT EXISTS ${table}_no_delete
    BEFORE DELETE ON ${table}
    BEGIN
      SELECT RAISE(ABORT, '${table} is append-only');
    END;
  `;
}

function installAppendOnlyGuards(db: Database.Database): void {
  for (const table of APPEND_ONLY_TABLES) db.exec(appendOnlyGuardSql(table));
}

/**
 * Tables the churn cleanup is allowed to delete from. Nothing else — in
 * particular not situation_confidence_history / situation_state_history, which
 * are the audit trail the cleanup exists to protect, nor
 * situation_founding_audit, which is the record of what it did.
 */
export const SITUATION_CLEANUP_DELETABLE_TABLES = [
  "situation_events",
  "situation_snapshots",
] as const;

export type SituationCleanupDeletableTable = typeof SITUATION_CLEANUP_DELETABLE_TABLES[number];

/**
 * Lift the BEFORE DELETE guard on the cleanup's two tables, and put it back.
 *
 * Both are ensure-free raw DDL by design — see
 * {@link situationAppendOnlyGuardStatus}. The caller MUST run the drop, the
 * deletes and the restore inside one transaction: SQLite rolls DDL back with
 * everything else, so a crash mid-chunk restores the trigger along with the rows
 * rather than leaving an append-only table open to writes. The BEFORE UPDATE
 * guard is never touched — the cleanup only ever deletes.
 */
export function dropSituationCleanupDeleteGuards(db: Database.Database): void {
  for (const table of SITUATION_CLEANUP_DELETABLE_TABLES) {
    db.exec(`DROP TRIGGER IF EXISTS ${table}_no_delete`);
  }
}

export function restoreSituationCleanupDeleteGuards(db: Database.Database): void {
  for (const table of SITUATION_CLEANUP_DELETABLE_TABLES) {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${table}_no_delete
      BEFORE DELETE ON ${table}
      BEGIN
        SELECT RAISE(ABORT, '${table} is append-only');
      END;
    `);
  }
}

function deserializeSituationWithLatestSnapshot(row: any): Situation & { latest_snapshot_at: string | null } {
  return {
    situation_id: row.situation_id,
    canonical_hash: row.canonical_hash,
    sport: row.sport,
    league: row.league,
    // Backfilled game_id (situation_game_resolution) fills in NULLs left by the
    // append-only situations table. Real s.game_id always wins over a resolution.
    game_id: row.game_id ?? row.resolved_game_id ?? null,
    teams: parseJson(row.teams_json, []),
    players: parseJson(row.players_json, []),
    player_espn_id: row.player_espn_id ?? null,
    player_jersey: row.player_jersey ?? null,
    situation_type: row.situation_type,
    semantic_fingerprint: row.semantic_fingerprint,
    created_from_event_id: row.created_from_event_id,
    created_at: row.created_at,
    latest_snapshot_at: row.latest_snapshot_at ?? null,
  };
}

function deserializeSnapshot(row: any): SituationSnapshot {
  return {
    snapshot_id: row.snapshot_id,
    situation_id: row.situation_id,
    lifecycle_state: row.lifecycle_state,
    confidence: parseJson<SituationConfidenceExplanation>(row.confidence_json, {
      score: row.confidence_score,
      factors: {
        source_reliability: 0,
        independent_confirmations: 0,
        market_alignment: 0,
        validator_agreement: 0,
        official_confirmation: 0,
        freshness: 0,
        contradiction_penalty: 0,
      },
      reasoning: [],
      computed_at: row.created_at,
      replay_hash: row.replay_hash,
    }),
    summary: row.summary,
    escalation_score: row.escalation_score,
    timing_pressure: row.timing_pressure,
    evidence_event_ids: parseJson(row.evidence_event_ids_json, []),
    replay_hash: row.replay_hash,
    previous_snapshot_hash: row.previous_snapshot_hash,
    created_at: row.created_at,
  };
}

function deserializeCanonicalSituationRecord(row: any): CanonicalSituationRecord {
  const situation = deserializeSituationWithLatestSnapshot(row);
  const latest_snapshot = row.snapshot_id
    ? deserializeSnapshot({
        snapshot_id: row.snapshot_id,
        situation_id: row.situation_id,
        lifecycle_state: row.lifecycle_state,
        confidence_score: row.confidence_score,
        confidence_json: row.confidence_json,
        summary: row.summary,
        escalation_score: row.escalation_score,
        timing_pressure: row.timing_pressure,
        evidence_event_ids_json: row.evidence_event_ids_json,
        replay_hash: row.snapshot_replay_hash,
        previous_snapshot_hash: row.previous_snapshot_hash,
        created_at: row.snapshot_created_at,
      })
    : null;

  return {
    ...situation,
    latest_snapshot,
  };
}

function deserializeSituationEvent(row: any): SituationEvent {
  return {
    event_id: row.event_id,
    situation_id: row.situation_id,
    kind: row.kind,
    raw_event_id: row.raw_event_id,
    normalized_event_id: row.normalized_event_id,
    source_id: row.source_id,
    observed_at: row.observed_at,
    recorded_at: row.recorded_at,
    replay_hash: row.replay_hash,
    lineage_hash: row.lineage_hash,
    payload: parseJson(row.payload_json, {}),
  };
}

function deserializeConfidenceHistory(row: any): SituationConfidenceHistory {
  return {
    history_id: row.history_id,
    situation_id: row.situation_id,
    previous_confidence: row.previous_confidence,
    new_confidence: row.new_confidence,
    factor_breakdown: parseJson(row.factor_breakdown_json, {
      source_reliability: 0,
      independent_confirmations: 0,
      market_alignment: 0,
      validator_agreement: 0,
      official_confirmation: 0,
      freshness: 0,
      contradiction_penalty: 0,
    }),
    reasoning: parseJson(row.reasoning_json, []),
    event_id: row.event_id,
    replay_hash: row.replay_hash,
    created_at: row.created_at,
  };
}

function deserializeStateHistory(row: any): SituationStateHistory {
  return {
    history_id: row.history_id,
    situation_id: row.situation_id,
    previous_state: row.previous_state,
    new_state: row.new_state,
    transition_reason: row.transition_reason,
    trigger_event_id: row.trigger_event_id,
    metadata: parseJson(row.metadata_json, {}),
    replay_hash: row.replay_hash,
    created_at: row.created_at,
  };
}

function stableJson(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value && typeof value === "object") {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = sortJson((value as Record<string, unknown>)[key]);
        return acc;
      }, {});
  }
  return value;
}

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function assertIdempotentInsert(
  db: Database.Database,
  table: string,
  idColumn: string,
  id: string,
  hashColumn: string,
  expectedHash: string,
  changes: number,
): void {
  if (changes > 0) return;
  const row = db.prepare(`SELECT ${hashColumn} AS stored_hash FROM ${table} WHERE ${idColumn} = ?`).get(id) as { stored_hash?: string } | undefined;
  if (row?.stored_hash !== expectedHash) {
    throw new Error(`Replay conflict for ${table}.${idColumn}=${id}: stored ${hashColumn} does not match incoming ${hashColumn}`);
  }
}

export function ephemeralSituationUuid(): string {
  return randomUUID();
}
