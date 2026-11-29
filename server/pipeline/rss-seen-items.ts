/**
 * Permanent RSS item dedupe for the sports-rss and LockedOn adapters.
 *
 * The old dedupe key is sha1(label|title|pubDate day), held in rss_seen_hashes
 * for 72h and reloaded from there on boot. A feed keeps an item far longer than
 * that (team-official feeds hold ~100 items, weeks deep), so every item older
 * than 72h was ingested again on every deploy and on every daily reload, and
 * again whenever the feed rewrote its pubDate onto a new day. Each repeat is a
 * new raw_event, and a new piece of evidence for its situation.
 *
 * Here an item is remembered for good, under up to two keys:
 *   g:<sha1(source_id|guid|normalized title)>
 *                             the feed's own <guid> (else its <link>) plus the
 *                             headline. A headline change under the same GUID
 *                             is a new event; a pubDate rewrite with the same
 *                             headline is not.
 *   h:<legacy dedup_hash>     the old key, so rows ingested before this change
 *                             still count as seen
 * An item is new only when neither key is on record.
 *
 * Rows ingested before this change carry only the legacy hash. They are seeded
 * into the table once, from raw_events, in rowid-range chunks with a yield
 * between chunks, on the first RSS poll after boot. So boot never waits on it
 * and the event loop (and Render's health check) is never held for more than
 * one chunk. The seed is resumable: a restart mid-seed carries on from the last
 * finished chunk.
 */
import type Database from "better-sqlite3";
import { createHash } from "crypto";
import { getPipelineDb } from "./store";

export function ensureRssSeenItemsSchema(db: Database.Database = getPipelineDb()): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rss_seen_items (
      item_key      TEXT    PRIMARY KEY,
      source_id     TEXT    NOT NULL,
      first_seen_at INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS rss_seen_items_seed (
      id          INTEGER PRIMARY KEY CHECK (id = 1),
      last_rowid  INTEGER NOT NULL,
      max_rowid   INTEGER NOT NULL,
      done        INTEGER NOT NULL DEFAULT 0,
      started_at  TEXT    NOT NULL,
      finished_at TEXT
    );
  `);
}

/** U+0300..U+036F, the combining diacritical marks NFKD splits off. */
const COMBINING_MARKS = new RegExp(`[${String.fromCharCode(0x300)}-${String.fromCharCode(0x36f)}]`, "g");
const NAMED_ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };

/**
 * The headline as the identity key sees it: entities decoded, accents folded
 * (NFKD, combining marks dropped), lowercase, every run of non-[a-z0-9]
 * characters collapsed to one space. So a curly-quote swap, an `&amp;` vs
 * `&`, or a trailing period is the same headline; any change to a word is a
 * different one.
 */
export function normalizeRssTitle(title: string | null | undefined): string {
  return String(title ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED_ENTITIES[n.toLowerCase()] ?? m)
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The item's identity key: its feed GUID (falling back to its link) plus its
 * normalized headline, or null when it has neither GUID nor link.
 */
export function rssGuidKey(sourceId: string, guid: string | null | undefined, title: string | null | undefined): string | null {
  const id = String(guid ?? "").trim();
  if (!id) return null;
  return "g:" + createHash("sha1").update(`${sourceId}|${id}|${normalizeRssTitle(title)}`).digest("hex").substring(0, 24);
}

export function rssLegacyKey(dedupHash: string): string {
  return "h:" + dedupHash;
}

const statements = new WeakMap<Database.Database, { has: Database.Statement; put: Database.Statement }>();

function prepared(db: Database.Database) {
  let s = statements.get(db);
  if (!s) {
    ensureRssSeenItemsSchema(db);
    s = {
      has: db.prepare("SELECT 1 FROM rss_seen_items WHERE item_key = ?"),
      put: db.prepare("INSERT OR IGNORE INTO rss_seen_items (item_key, source_id, first_seen_at) VALUES (?, ?, ?)"),
    };
    statements.set(db, s);
  }
  return s;
}

export function hasRssSeenItem(key: string | null, db: Database.Database = getPipelineDb()): boolean {
  return key != null && prepared(db).has.get(key) !== undefined;
}

export function recordRssSeenItem(sourceId: string, keys: readonly (string | null)[], db: Database.Database = getPipelineDb()): void {
  const { put } = prepared(db);
  const now = Math.floor(Date.now() / 1000);
  for (const key of keys) if (key) put.run(key, sourceId, now);
}

export interface RssSeedResult {
  readonly already_done: boolean;
  readonly resumed_from_rowid: number;
  readonly max_rowid: number;
  readonly rows_scanned: number;
  readonly keys_inserted: number;
  readonly chunks: number;
  readonly total_ms: number;
  readonly max_chunk_ms: number;
}

/**
 * Seed legacy keys from every RSS raw_event at or below the rowid high-water
 * mark taken when the seed first starts. Rows above it were written by the new
 * code, which records its own keys.
 */
export async function seedRssSeenItems(opts: {
  db?: Database.Database;
  chunkRowids?: number;
  yieldBetweenChunks?: () => Promise<void>;
} = {}): Promise<RssSeedResult> {
  const db = opts.db ?? getPipelineDb();
  const chunk = opts.chunkRowids ?? 5_000;
  const pause = opts.yieldBetweenChunks ?? (() => new Promise<void>((resolve) => setImmediate(resolve)));
  ensureRssSeenItemsSchema(db);

  let state = db.prepare("SELECT last_rowid, max_rowid, done FROM rss_seen_items_seed WHERE id = 1").get() as
    { last_rowid: number; max_rowid: number; done: number } | undefined;
  if (!state) {
    const max = (db.prepare("SELECT COALESCE(MAX(rowid), 0) m FROM raw_events").get() as { m: number }).m;
    db.prepare("INSERT OR IGNORE INTO rss_seen_items_seed (id, last_rowid, max_rowid, done, started_at) VALUES (1, 0, ?, 0, ?)")
      .run(max, new Date().toISOString());
    state = { last_rowid: 0, max_rowid: max, done: 0 };
  }
  const resumedFrom = state.last_rowid;
  if (state.done) {
    return { already_done: true, resumed_from_rowid: resumedFrom, max_rowid: state.max_rowid, rows_scanned: 0, keys_inserted: 0, chunks: 0, total_ms: 0, max_chunk_ms: 0 };
  }

  const select = db.prepare(`
    SELECT source_id, json_extract(payload, '$.dedup_hash') AS h
    FROM raw_events
    WHERE rowid > ? AND rowid <= ? AND source_type = 'rss' AND substr(source_id, 1, 4) = 'rss_'
  `);
  const put = db.prepare("INSERT OR IGNORE INTO rss_seen_items (item_key, source_id, first_seen_at) VALUES (?, ?, ?)");
  const advance = db.prepare("UPDATE rss_seen_items_seed SET last_rowid = ? WHERE id = 1");
  const runChunk = db.transaction((from: number, to: number) => {
    const rows = select.all(from, to) as Array<{ source_id: string; h: string | null }>;
    const now = Math.floor(Date.now() / 1000);
    let inserted = 0;
    for (const row of rows) if (row.h) inserted += put.run(rssLegacyKey(row.h), row.source_id, now).changes;
    advance.run(to);
    return { scanned: rows.length, inserted };
  });

  const started = Date.now();
  let from = state.last_rowid;
  let scanned = 0;
  let inserted = 0;
  let chunks = 0;
  let maxChunkMs = 0;
  while (from < state.max_rowid) {
    const to = Math.min(from + chunk, state.max_rowid);
    const t0 = Date.now();
    const r = runChunk(from, to);
    maxChunkMs = Math.max(maxChunkMs, Date.now() - t0);
    scanned += r.scanned;
    inserted += r.inserted;
    chunks++;
    from = to;
    await pause();
  }
  db.prepare("UPDATE rss_seen_items_seed SET done = 1, finished_at = ? WHERE id = 1").run(new Date().toISOString());
  const result = {
    already_done: false, resumed_from_rowid: resumedFrom, max_rowid: state.max_rowid, rows_scanned: scanned,
    keys_inserted: inserted, chunks, total_ms: Date.now() - started, max_chunk_ms: maxChunkMs,
  };
  console.log(
    `[rss-seen-items] seed done: rss rows ${scanned}, keys ${inserted}, rowids ${resumedFrom}..${state.max_rowid}` +
    ` in ${chunks} chunks, ${result.total_ms}ms total, longest chunk ${maxChunkMs}ms`,
  );
  return result;
}

let seeding: Promise<boolean> | null = null;

/**
 * Resolves true once the legacy seed has finished (one run shared by every
 * caller), false if it failed. A failure is logged and retried on the next poll;
 * meanwhile ingestion keeps the old 72h dedupe, as before this change.
 */
export function ensureRssSeenItemsSeeded(): Promise<boolean> {
  if (!seeding) {
    seeding = seedRssSeenItems().then(
      () => true,
      (err: Error) => {
        console.error(`[rss-seen-items] seed failed, will retry next poll: ${err.message}`);
        seeding = null;
        return false;
      },
    );
  }
  return seeding;
}

/** Test-only: forget the shared seed run so a fresh "boot" seeds again. */
export function resetRssSeenItemsSeedForTests(): void {
  seeding = null;
}
