/**
 * Source publish time and our own sighting time for a canonical situation.
 *
 * Two clocks, shown side by side and never subtracted:
 *
 *   source_published_at  when the source posted it: the earliest valid
 *                        payload.published_at among the situation's X / RSS /
 *                        SID / On3 / 247Sports evidence rows. Only
 *                        payload.published_at counts. received_at, occurred_at
 *                        and event_time are never a publish time. ESPN rows carry
 *                        no publish time, so an ESPN-only situation has none.
 *   spotted_at           when we saw it: the earliest received_at among all the
 *                        situation's non-odds evidence rows.
 *
 * The validity rules match script/first-reported-census-2.cjs:
 *   - published_at is valid when it parses, carries a clock time (a date-only
 *     RSS pubDate is midnight, not a time), and is not more than 5 minutes after
 *     the row's received_at (a future-dated post is a bad clock);
 *   - a row whose processed_at is more than 2h after received_at is backdated:
 *     its adapter wrote the source's own date into received_at (eventTime). Its
 *     published_at is ignored, and its sighting time is processed_at, because
 *     its received_at is not when we saw it;
 *   - a post published more than 48h before we received it is an older post.
 *     It is kept and flagged (older_post), not dropped.
 *
 * No lead time is computed here, on purpose. Census 1/2 showed most NFL injury
 * situations are ESPN-only, and ESPN's received_at is only an upper bound on
 * ESPN's own publish time, so no "before the wire" number can be proved.
 */
import type Database from "better-sqlite3";

export const ODDS_SOURCE_ID = "the_odds_api";
export const BACKDATE_MS = 2 * 60 * 60_000;
export const FUTURE_TOLERANCE_MS = 5 * 60_000;
export const OLDER_POST_MS = 48 * 60 * 60_000;

const REPORTER_PREFIXES = ["x_", "rss_", "sid_", "on3_", "247sports_"] as const;

/** X, RSS, school SID, On3 and 247Sports rows: the sources that carry a publish time. */
export function isReporterSource(sourceId: string | null | undefined): boolean {
  const id = String(sourceId ?? "");
  return REPORTER_PREFIXES.some((prefix) => id.startsWith(prefix));
}

export interface SourceTimingRawRow {
  readonly id: string;
  readonly source_id: string;
  readonly received_at: string | null;
  readonly processed_at: string | null;
  /** payload.published_at, as stored (any JSON type). */
  readonly published_at: unknown;
  /** payload.author_handle (X only). */
  readonly author_handle?: string | null;
  /** payload.sources[0].name: the outlet or reporter name the adapter wrote. */
  readonly source_name?: string | null;
}

export interface SourceTimingEvent {
  readonly kind: string;
  readonly raw_event_id: string | null;
  readonly source_id: string | null;
  readonly recorded_at: string;
}

export interface SourceTiming {
  readonly source_published_at: string | null;
  /**
   * source_id of the row that set source_published_at. When the situation has
   * reporter rows but none carries a valid publish time, this is the earliest
   * received of them and source_published_at stays null ("time unknown").
   * Null when the situation has no reporter rows at all (ESPN-only).
   */
  readonly source_published_by: string | null;
  /** Display name for source_published_by: "@Handle" for X, else the outlet name. */
  readonly source_published_name: string | null;
  readonly spotted_at: string | null;
  /** The source_published_at post is more than 48h older than our receipt of it. */
  readonly older_post: boolean;
}

export const EMPTY_SOURCE_TIMING: SourceTiming = {
  source_published_at: null,
  source_published_by: null,
  source_published_name: null,
  spotted_at: null,
  older_post: false,
};

function toMs(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

export function isBackdated(row: Pick<SourceTimingRawRow, "received_at" | "processed_at">): boolean {
  const rec = toMs(row.received_at);
  const proc = toMs(row.processed_at);
  return rec != null && proc != null && proc - rec > BACKDATE_MS;
}

/** The row's publish time in ms when it is a valid one, else null. */
export function validPublishedMs(row: Pick<SourceTimingRawRow, "published_at" | "received_at">): number | null {
  const raw = row.published_at;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const pub = toMs(raw);
  if (pub == null) return null;
  if (!/\d{1,2}:\d{2}/.test(raw)) return null; // date-only
  const rec = toMs(row.received_at);
  if (rec != null && pub - rec > FUTURE_TOLERANCE_MS) return null;
  return pub;
}

function displayName(row: SourceTimingRawRow): string | null {
  const handle = typeof row.author_handle === "string" ? row.author_handle.trim().replace(/^@/, "") : "";
  if (handle) return `@${handle}`;
  if (row.source_id.startsWith("x_")) return `@${row.source_id.slice(2)}`;
  const name = typeof row.source_name === "string" ? row.source_name.trim() : "";
  return name || null;
}

export function deriveSourceTiming(
  events: readonly SourceTimingEvent[],
  rawById: ReadonlyMap<string, SourceTimingRawRow>,
): SourceTiming {
  let spotted: number | null = null;
  let published: { pub: number; rec: number | null; row: SourceTimingRawRow } | null = null;
  let unknownReporter: { rec: number; row: SourceTimingRawRow } | null = null;
  const seen = new Set<string>();

  for (const event of events) {
    // Engine snapshots carry no raw row; they are our bookkeeping, not evidence.
    if (!event.raw_event_id || seen.has(event.raw_event_id)) continue;
    seen.add(event.raw_event_id);
    const row = rawById.get(event.raw_event_id);
    if (!row) {
      // The raw row is gone (pruned). The link itself was recorded when we
      // had the row, so recorded_at is still a time we had seen it.
      if (event.source_id === ODDS_SOURCE_ID) continue;
      const at = toMs(event.recorded_at);
      if (at != null && (spotted == null || at < spotted)) spotted = at;
      continue;
    }
    if (row.source_id === ODDS_SOURCE_ID) continue;

    const backdated = isBackdated(row);
    const sighting = backdated ? toMs(row.processed_at) : toMs(row.received_at);
    if (sighting != null && (spotted == null || sighting < spotted)) spotted = sighting;

    if (!isReporterSource(row.source_id) || backdated) continue;
    const pub = validPublishedMs(row);
    if (pub != null) {
      const rec = toMs(row.received_at);
      if (
        !published ||
        pub < published.pub ||
        (pub === published.pub && (rec ?? Infinity) < (published.rec ?? Infinity))
      ) {
        published = { pub, rec, row };
      }
    } else if (sighting != null && (!unknownReporter || sighting < unknownReporter.rec)) {
      unknownReporter = { rec: sighting, row };
    }
  }

  const spotted_at = spotted == null ? null : new Date(spotted).toISOString();
  if (published) {
    return {
      source_published_at: new Date(published.pub).toISOString(),
      source_published_by: published.row.source_id,
      source_published_name: displayName(published.row),
      spotted_at,
      older_post: published.rec != null && published.rec - published.pub > OLDER_POST_MS,
    };
  }
  if (unknownReporter) {
    return {
      source_published_at: null,
      source_published_by: unknownReporter.row.source_id,
      source_published_name: displayName(unknownReporter.row),
      spotted_at,
      older_post: false,
    };
  }
  return { ...EMPTY_SOURCE_TIMING, spotted_at };
}

const RAW_ID_CHUNK = 500;

export function rawEventTimingRowsSql(count: number): string {
  return `
    SELECT id, source_id, received_at, processed_at,
           CASE WHEN json_valid(payload) THEN json_extract(payload, '$.published_at') END AS published_at,
           CASE WHEN json_valid(payload) THEN json_extract(payload, '$.author_handle') END AS author_handle,
           CASE WHEN json_valid(payload) THEN json_extract(payload, '$.sources[0].name') END AS source_name
    FROM raw_events
    WHERE id IN (${new Array(count).fill("?").join(",")})
  `;
}

/** The raw rows behind the given situation events, by id. One statement per 500 ids. */
export function getRawEventTimingRows(
  rawEventIds: Iterable<string | null>,
  db: Database.Database,
): Map<string, SourceTimingRawRow> {
  const ids = [...new Set([...rawEventIds].filter((id): id is string => Boolean(id)))];
  const out = new Map<string, SourceTimingRawRow>();
  for (let i = 0; i < ids.length; i += RAW_ID_CHUNK) {
    const chunk = ids.slice(i, i + RAW_ID_CHUNK);
    for (const row of db.prepare(rawEventTimingRowsSql(chunk.length)).all(...chunk) as SourceTimingRawRow[]) {
      out.set(row.id, row);
    }
  }
  return out;
}
