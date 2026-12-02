/**
 * The odds feed is ONE source, whichever bookmaker it names.
 *
 * the-odds-api aggregates many bookmakers and the adapter names whichever one
 * it picked (pinnacle, else the first). mergeSignalEvidence deduped sources by
 * name, so when the first bookmaker changed between polls (FanDuel →
 * DraftKings) one feed read as two sources and took the +3 corroboration bump.
 * On 2026-11-29 NBA ORL-DET printed "Consensus forming" from this feed alone.
 *
 * The fix: the adapter stamps a stable `key` ("the_odds_api") on its source,
 * evidence dedupe compares that key, and the bookmaker stays as display name.
 */
import { describe, expect, it } from "vitest";
import { mergeSignalEvidence, sourceIdentityKey } from "../processor";
import { oddsFeedSource } from "../adapters/the-odds-api";
import { ODDS_FEED_SOURCE_KEY, type LiveSignal } from "../types";

function signalWith(sources: unknown[], over: Partial<LiveSignal> = {}): LiveSignal {
  return {
    sources,
    source_count: sources.length,
    raw_event_ids: ["raw-1"],
    confidence: 70,
    ...over,
  } as unknown as LiveSignal;
}

const FANDUEL = { key: "fanduel", title: "FanDuel" };
const DRAFTKINGS = { key: "draftkings", title: "DraftKings" };

describe("(a) two polls of the odds feed with different first bookmakers", () => {
  it("merge to one source with no confidence bump", () => {
    const first = mergeSignalEvidence(null, [oddsFeedSource(FANDUEL)], "raw-1", 70);
    expect(first.source_count).toBe(1);
    expect(first.confidence).toBe(70);

    const second = mergeSignalEvidence(signalWith(first.sources), [oddsFeedSource(DRAFTKINGS)], "raw-2", 70);
    expect(second.source_count).toBe(1);
    expect(second.confidence).toBe(70);
    expect(second.raw_event_ids).toEqual(["raw-1", "raw-2"]);
    // The bookmaker survives as display metadata on the kept entry.
    expect(second.sources[0]).toMatchObject({ key: ODDS_FEED_SOURCE_KEY, name: "FanDuel", type: "sportsbook", bookmaker: "fanduel" });
  });

  it("a row written before the key existed (name only, type sportsbook) is the same feed", () => {
    // What prod holds today, including the JSON-string legacy encoding.
    const legacy = signalWith([{ name: "FanDuel", type: "sportsbook" }, JSON.stringify({ name: "Pinnacle", type: "sportsbook" })]);
    const merged = mergeSignalEvidence(legacy, [oddsFeedSource(DRAFTKINGS)], "raw-2", 70);
    expect(merged.source_count).toBe(1);
    expect(merged.confidence).toBe(70);
  });

  it("the processor's raw.source_id fallback (odds_open events carry no sources) is the same feed", () => {
    // Prod's most common two-"source" line move (NBA, 2026-12-02): the opener
    // event fell back to { id/name: "the_odds_api" }, the move named a book.
    const prodShape = signalWith([{ id: "the_odds_api", name: "the_odds_api", type: "api" }, { name: "DraftKings", type: "sportsbook" }]);
    const merged = mergeSignalEvidence(prodShape, [oddsFeedSource(FANDUEL)], "raw-3", 71);
    expect(merged.source_count).toBe(1);
    expect(merged.confidence).toBe(71);
  });

  it("every odds entry keys to the feed, never to the bookmaker", () => {
    expect(sourceIdentityKey(oddsFeedSource(FANDUEL))).toBe(ODDS_FEED_SOURCE_KEY);
    expect(sourceIdentityKey(oddsFeedSource(DRAFTKINGS))).toBe(ODDS_FEED_SOURCE_KEY);
    expect(sourceIdentityKey({ name: "BetMGM", type: "sportsbook" })).toBe(ODDS_FEED_SOURCE_KEY);
  });
});

describe("(b) two genuinely different sources", () => {
  it("still merge to two and keep the +3 bump", () => {
    const odds = mergeSignalEvidence(null, [oddsFeedSource(FANDUEL)], "raw-1", 70);
    const both = mergeSignalEvidence(signalWith(odds.sources), [{ name: "ESPN NFL", type: "sports_api" }], "raw-2", 70);
    expect(both.source_count).toBe(2);
    expect(both.confidence).toBe(73);
  });

  it("two different non-odds outlets are two, as before", () => {
    const merged = mergeSignalEvidence(signalWith([{ name: "ESPN", type: "league_api" }]), [{ name: "Rotowire", type: "rss" }], "raw-2", 70);
    expect(merged.source_count).toBe(2);
    expect(merged.confidence).toBe(73);
  });
});

describe("(c) mergeSignalEvidence behavior that must not move", () => {
  it("dedupes a re-poll of the same named source (no ratchet)", () => {
    const merged = mergeSignalEvidence(signalWith([{ name: "ESPN NFL", type: "sports_api" }]), [{ name: "espn nfl", type: "sports_api" }], "raw-2", 70);
    expect(merged.source_count).toBe(1);
    expect(merged.confidence).toBe(70);
  });

  it("parses legacy JSON-string entries and dedupes them", () => {
    const legacy = signalWith([JSON.stringify({ name: "ESPN NFL", type: "sports_api" }), JSON.stringify({ name: "ESPN NFL", type: "sports_api" })]);
    const merged = mergeSignalEvidence(legacy, [], "raw-2", 70);
    expect(merged.sources).toEqual([{ name: "ESPN NFL", type: "sports_api" }]);
  });

  it("falls back to id when there is no name; same-feed different authors stay distinct by name", () => {
    const merged = mergeSignalEvidence(null, [
      { id: "247sports_uga", name: "Author A", type: "rss" },
      { id: "247sports_uga", name: "Author B", type: "rss" },
    ], "raw-1", 70);
    expect(merged.source_count).toBe(2);
    expect(sourceIdentityKey({ id: "x_handle", type: "social" })).toBe("x_handle");
  });

  it("caps at 92 and never goes below the base", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ name: `Outlet ${i}`, type: "rss" }));
    expect(mergeSignalEvidence(null, many, "raw-1", 85).confidence).toBe(92);
    expect(mergeSignalEvidence(null, many, "raw-1", 95).confidence).toBe(95);
  });

  it("accumulates raw_event_ids without duplicates", () => {
    const merged = mergeSignalEvidence(signalWith([{ name: "ESPN", type: "league_api" }], { raw_event_ids: ["raw-1", "raw-2"] } as Partial<LiveSignal>), [], "raw-2", 70);
    expect(merged.raw_event_ids).toEqual(["raw-1", "raw-2"]);
  });
});
