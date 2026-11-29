import { describe, expect, it, beforeEach, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * Permanent GUID dedupe for the sports-rss adapter (rss-seen-items.ts).
 *
 * Before: the dedupe key was sha1(label|title|pubDate day), held for 72h in
 * rss_seen_hashes and reloaded from there on boot. Team-official feeds keep
 * ~100 items, weeks deep, so on every deploy each item first seen more than 72h
 * earlier was ingested again (rss_ravens_official "Finalize Trade for Jacoby
 * Brissett": 7 rows, one dedup_hash). A pubDate rewrite onto a new day also
 * minted a new key.
 *
 * "Boot" here is what a deploy does: fresh module state, the same pipeline DB
 * on disk, and rss_seen_hashes rows older than the 72h TTL.
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "es-rss-guid-"));
process.env.PIPELINE_DATA_DIR = TMP_DIR;

vi.mock("../../storage", () => ({
  markBackfillPhase: vi.fn(),
  getBackfillPhase: vi.fn(),
  getAllBackfillProgress: vi.fn(() => []),
  resetBackfillPhases: vi.fn(),
  storage: { recordSignalStateTransition: vi.fn() },
}));

type StoreMod = typeof import("../store");
type AdapterMod = typeof import("../adapters/sports-rss");
type SeenMod = typeof import("../rss-seen-items");

let store: StoreMod;
let adapter: AdapterMod;
let seen: SeenMod;

const RAVENS_URL = "https://www.baltimoreravens.com/rss/news";
const SOURCE = "rss_ravens_official";

interface Item { title: string; guid?: string; link?: string; pubDate: string }

const BRISSETT: Item = {
  title: "Ravens Finalize Trade for Jacoby Brissett",
  guid: "524bfc36-1639-4745-8964-16d5f24cef8c",
  link: "https://www.baltimoreravens.com/news/ravens-finalize-trade-jacoby-brissett",
  pubDate: "Fri, 06 Nov 2026 21:00:00 GMT",
};
const LARVADAIN: Item = {
  title: "Ravens Signed Wide Receiver/Punt Returner to 53-Man Roster",
  guid: "1c091259-ceff-4ba3-a146-a7b759a0f587",
  link: "https://www.baltimoreravens.com/news/ravens-transactions-gage-larvadain",
  pubDate: "Sat, 28 Nov 2026 21:00:00 GMT",
};
const WAIVED: Item = {
  title: "Ravens Waived Linebacker in Roster Move",
  guid: "9e6e3f7a-0000-4000-8000-000000000001",
  link: "https://www.baltimoreravens.com/news/ravens-waived-linebacker",
  pubDate: "Thu, 26 Nov 2026 16:00:00 GMT",
};

let feed: Item[] = [];

function xml(items: Item[]): string {
  const body = items.map((i) => [
    "<item>",
    `<title><![CDATA[${i.title}]]></title>`,
    i.link ? `<link>${i.link}</link>` : "",
    `<pubDate>${i.pubDate}</pubDate>`,
    i.guid ? `<guid isPermaLink="false">${i.guid}</guid>` : "",
    "<description><![CDATA[Roster news.]]></description>",
    "</item>",
  ].join("")).join("");
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${body}</channel></rss>`;
}

global.fetch = vi.fn(async (url: any) => ({
  ok: true,
  status: 200,
  text: async () => (String(url) === RAVENS_URL ? xml(feed) : xml([])),
  json: async () => ({}),
  headers: { get: () => null },
})) as any;

/** A process start: fresh module state over the same DB file. */
async function boot(): Promise<void> {
  if (store) store.getPipelineDb().close();
  vi.resetModules();
  store = await import("../store");
  seen = await import("../rss-seen-items");
  adapter = await import("../adapters/sports-rss");
}

function db() { return store.getPipelineDb(); }

function rssRows(): Array<{ headline: string; dedup_hash: string; rss_guid: string | null }> {
  return db().prepare(`SELECT json_extract(payload,'$.headline') headline, json_extract(payload,'$.dedup_hash') dedup_hash,
    json_extract(payload,'$.rss_guid') rss_guid FROM raw_events WHERE source_id = ? ORDER BY rowid`).all(SOURCE) as any;
}

/**
 * Time passing on prod: the processor has consumed the rows (so the
 * unprocessed-payload dedupe no longer sees them) and every rss_seen_hashes
 * row is past the 72h TTL, as on any deploy more than 3 days after first sight.
 */
function ageLegacyHashes(): void {
  db().prepare("UPDATE raw_events SET processed = 1").run();
  db().prepare("UPDATE rss_seen_hashes SET seen_at = seen_at - 4 * 86400").run();
}

/**
 * Turn the DB into one written by the pre-change adapter: no rss_guid in the
 * payloads and no permanent table contents, only the legacy dedup_hash.
 */
function rewindToLegacyDb(): void {
  db().exec("DELETE FROM rss_seen_items; DELETE FROM rss_seen_items_seed;");
  db().prepare("UPDATE raw_events SET payload = json_remove(payload, '$.rss_guid') WHERE source_id = ?").run(SOURCE);
}

beforeEach(async () => {
  await boot();
  db().exec("DELETE FROM raw_events; DELETE FROM rss_seen_hashes;");
  seen.ensureRssSeenItemsSchema(db());
  db().exec("DELETE FROM rss_seen_items; DELETE FROM rss_seen_items_seed;");
  feed = [];
});

afterAll(() => {
  try { store.getPipelineDb().close(); } catch { /* already closed */ }
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* best effort */ }
});

describe("parseRSS", () => {
  it("reads the GUID, including ESPN's CDATA form", () => {
    const [item] = adapter.parseRSS(
      '<rss><channel><item><title>x</title><guid isPermaLink="false"><![CDATA[US-EN-50595037]]></guid></item></channel></rss>',
    );
    expect(item.guid).toBe("US-EN-50595037");
  });
});

describe("boot over a populated raw_events", () => {
  it("a deploy over rows written by the old adapter ingests zero new rows", async () => {
    feed = [BRISSETT, LARVADAIN, WAIVED];
    expect((await adapter.ingestSportsRSSFeeds()).created).toBe(3);
    rewindToLegacyDb();
    ageLegacyHashes();

    await boot();
    expect(db().prepare("SELECT COUNT(*) n FROM rss_seen_items_seed").get()).toEqual({ n: 0 }); // boot itself did not seed
    const run = await adapter.ingestSportsRSSFeeds();

    expect(run.created).toBe(0);
    expect(rssRows()).toHaveLength(3);
    // Every item still in the feed now also has its GUID on record.
    for (const item of feed) expect(seen.hasRssSeenItem(seen.rssGuidKey(SOURCE, item.guid!, item.title), db())).toBe(true);
  });

  // Control: the scenario above IS the re-ingest. With the legacy seed skipped
  // the same boot re-ingests every item, as prod does on each deploy today.
  it("control: without the legacy seed the same boot re-ingests every item", async () => {
    feed = [BRISSETT, LARVADAIN, WAIVED];
    await adapter.ingestSportsRSSFeeds();
    rewindToLegacyDb();
    ageLegacyHashes();
    db().prepare("INSERT INTO rss_seen_items_seed (id, last_rowid, max_rowid, done, started_at) VALUES (1, 0, 0, 1, 'x')").run();

    await boot();
    expect((await adapter.ingestSportsRSSFeeds()).created).toBe(3);
  });

  it("a second and third deploy ingest nothing either", async () => {
    feed = [BRISSETT, LARVADAIN];
    await adapter.ingestSportsRSSFeeds();
    for (let i = 0; i < 2; i++) {
      ageLegacyHashes();
      await boot();
      expect((await adapter.ingestSportsRSSFeeds()).created).toBe(0);
    }
    expect(rssRows()).toHaveLength(2);
  });
});

describe("GUID identity", () => {
  it("a pubDate rewritten onto a new day is the same item", async () => {
    feed = [BRISSETT];
    await adapter.ingestSportsRSSFeeds();
    feed = [{ ...BRISSETT, pubDate: "Sun, 29 Nov 2026 09:00:00 GMT" }];
    ageLegacyHashes();
    await boot();
    expect((await adapter.ingestSportsRSSFeeds()).created).toBe(0);
  });

  it("an item from before the change keeps its identity through a later pubDate rewrite", async () => {
    feed = [BRISSETT];
    await adapter.ingestSportsRSSFeeds();
    rewindToLegacyDb();
    await boot();
    await adapter.ingestSportsRSSFeeds(); // recognised by legacy hash; its GUID is recorded now
    feed = [{ ...BRISSETT, pubDate: "Sun, 29 Nov 2026 09:00:00 GMT" }];
    expect((await adapter.ingestSportsRSSFeeds()).created).toBe(0);
  });

  // Identity is (GUID, normalized headline). Both tests age the legacy hashes
  // and reboot first, so only the permanent key can decide the outcome.
  it("same GUID with a changed headline ingests as a new event", async () => {
    feed = [BRISSETT];
    await adapter.ingestSportsRSSFeeds();
    ageLegacyHashes();
    await boot();
    feed = [{ ...BRISSETT, title: "Ravens Finalize Trade for Jacoby Brissett, Send Pick to Arizona" }];
    expect((await adapter.ingestSportsRSSFeeds()).created).toBe(1);
    expect(rssRows().map((r) => r.rss_guid)).toEqual([BRISSETT.guid, BRISSETT.guid]);
  });

  it("same GUID, same headline, rewritten pubDate does not ingest", async () => {
    feed = [BRISSETT];
    await adapter.ingestSportsRSSFeeds();
    ageLegacyHashes();
    await boot();
    // New day (new legacy hash) and a cosmetic-only headline difference.
    feed = [{ ...BRISSETT, title: "  RAVENS finalize trade for Jacoby Brissett. ", pubDate: "Sun, 29 Nov 2026 09:00:00 GMT" }];
    expect((await adapter.ingestSportsRSSFeeds()).created).toBe(0);
    expect(rssRows()).toHaveLength(1);
  });

  it("normalizes headlines: entities, quotes, case, punctuation, whitespace", () => {
    expect(seen.normalizeRssTitle("Ravens&#8217; D &amp; O:  Week 13")).toBe(seen.normalizeRssTitle("ravens' d & o week 13"));
    expect(seen.normalizeRssTitle("Acuña Jr. returns")).toBe("acuna jr returns");
    expect(seen.normalizeRssTitle("Ravens sign X")).not.toBe(seen.normalizeRssTitle("Ravens waive X"));
  });

  it("a new GUID is a new item, and the GUID is stored on the row", async () => {
    feed = [BRISSETT];
    await adapter.ingestSportsRSSFeeds();
    feed = [BRISSETT, LARVADAIN];
    expect((await adapter.ingestSportsRSSFeeds()).created).toBe(1);
    expect(rssRows().map((r) => r.rss_guid)).toEqual([BRISSETT.guid, LARVADAIN.guid]);
  });

  it("an item without a GUID is keyed by its link", async () => {
    feed = [{ ...BRISSETT, guid: undefined }];
    await adapter.ingestSportsRSSFeeds();
    feed = [{ ...BRISSETT, guid: undefined, pubDate: "Sun, 29 Nov 2026 09:00:00 GMT" }];
    expect((await adapter.ingestSportsRSSFeeds()).created).toBe(0);
  });

  it("an item with neither falls back to the legacy key, now kept past 72h", async () => {
    const bare = { ...BRISSETT, guid: undefined, link: undefined };
    feed = [bare];
    await adapter.ingestSportsRSSFeeds();
    ageLegacyHashes();
    await boot();
    expect((await adapter.ingestSportsRSSFeeds()).created).toBe(0);
    // The legacy key still includes the pubDate day, as before.
    feed = [{ ...bare, pubDate: "Sun, 29 Nov 2026 09:00:00 GMT" }];
    expect((await adapter.ingestSportsRSSFeeds()).created).toBe(1);
  });
});

describe("legacy seed", () => {
  function legacyRows(n: number): void {
    const insert = db().prepare(`INSERT INTO raw_events (id, source_id, source_type, league, event_type, payload, processed, created_at, received_at)
      VALUES (?, ?, 'rss', 'NFL', 'transaction', ?, 1, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`);
    for (let i = 0; i < n; i++) {
      insert.run(`legacy-${i}`, i % 2 ? SOURCE : "espn", JSON.stringify({ headline: `h${i}`, dedup_hash: `hash${i}` }));
    }
  }

  it("seeds only rss_ rows, in chunks, yielding between every chunk", async () => {
    legacyRows(10); // 5 rss_ravens_official rows, 5 non-RSS rows
    let yields = 0;
    const result = await seen.seedRssSeenItems({ db: db(), chunkRowids: 3, yieldBetweenChunks: async () => { yields++; } });
    expect(result.rows_scanned).toBe(5);
    expect(result.keys_inserted).toBe(5);
    expect(result.chunks).toBe(4); // 10 rowids / 3
    expect(yields).toBe(result.chunks);
    expect(seen.hasRssSeenItem(seen.rssLegacyKey("hash1"), db())).toBe(true);
    expect(seen.hasRssSeenItem(seen.rssLegacyKey("hash0"), db())).toBe(false); // source "espn", not RSS
    expect((await seen.seedRssSeenItems({ db: db() })).already_done).toBe(true);
  });

  it("resumes after a restart mid-seed", async () => {
    legacyRows(10);
    let calls = 0;
    await expect(seen.seedRssSeenItems({
      db: db(), chunkRowids: 3, yieldBetweenChunks: async () => { if (++calls === 2) throw new Error("killed"); },
    })).rejects.toThrow("killed");
    const resumed = await seen.seedRssSeenItems({ db: db(), chunkRowids: 3, yieldBetweenChunks: async () => {} });
    expect(resumed.resumed_from_rowid).toBe(6);
    for (const i of [1, 3, 5, 7, 9]) expect(seen.hasRssSeenItem(seen.rssLegacyKey(`hash${i}`), db())).toBe(true);
  });
});
