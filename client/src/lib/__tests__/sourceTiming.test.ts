import { describe, expect, it } from "vitest";
import { isStalePost, postedAgeLabel, sourceTimingLines } from "../sourceTiming";

// Pinned so the assertions do not depend on the machine's zone. In the app both
// are left undefined and the viewer's own locale and zone apply.
// "Today" is pinned too: 2026-12-08 in UTC.
const NOW = Date.parse("2026-12-08T18:00:00Z");
const UTC = { locale: "en-US", timeZone: "UTC", now: NOW };

describe("sourceTimingLines", () => {
  it("posted + spotted: both lines, side by side, no gap", () => {
    const lines = sourceTimingLines({
      source_published_at: "2026-12-08T14:00:00Z",
      source_published_by: "x_adamschefter",
      source_published_name: "@AdamSchefter",
      spotted_at: "2026-12-08T14:03:00Z",
      older_post: false,
    }, UTC);
    expect(lines).toEqual(["Posted 2:00 PM · @AdamSchefter", "Spotted by ES 2:03 PM"]);
  });

  it("ESPN-only: 'Spotted by ES' only, no Posted line", () => {
    const lines = sourceTimingLines({
      source_published_at: null,
      source_published_by: null,
      spotted_at: "2026-12-08T14:03:00Z",
      older_post: false,
    }, UTC);
    expect(lines).toEqual(["Spotted by ES 2:03 PM"]);
    expect(lines.join(" ")).not.toMatch(/Posted/);
  });

  it("time unknown: the reporter is named with 'time unknown' and there is no Posted line", () => {
    const lines = sourceTimingLines({
      source_published_at: null,
      source_published_by: "rss_pft",
      source_published_name: "Pro Football Talk",
      spotted_at: "2026-12-08T14:03:00Z",
    }, UTC);
    expect(lines).toEqual(["Pro Football Talk · time unknown", "Spotted by ES 2:03 PM"]);
    expect(lines.join(" ")).not.toMatch(/Posted/);
  });

  it("older post: date + time, source, 'older post'", () => {
    const lines = sourceTimingLines({
      source_published_at: "2026-12-05T14:00:00Z",
      source_published_by: "x_reporter",
      spotted_at: "2026-12-08T14:03:00Z",
      older_post: true,
    }, UTC);
    expect(lines).toEqual(["Posted Dec 5, 2:00 PM · @reporter · older post", "Spotted by ES 2:03 PM"]);
  });

  it("renders in the viewer's time zone", () => {
    const lines = sourceTimingLines({
      source_published_at: "2026-12-08T14:00:00Z",
      source_published_by: "x_reporter",
      spotted_at: "2026-12-08T14:03:00Z",
    }, { locale: "en-US", timeZone: "America/New_York", now: NOW });
    expect(lines).toEqual(["Posted 9:00 AM · @reporter", "Spotted by ES 9:03 AM"]);
  });

  it("prints nothing for a payload from an older server (no spotted_at)", () => {
    expect(sourceTimingLines({})).toEqual([]);
    expect(sourceTimingLines(undefined)).toEqual([]);
  });

  it("prints the date on a Posted or Spotted time that is not today", () => {
    const lines = sourceTimingLines({
      source_published_at: "2026-12-07T22:00:00Z",
      source_published_by: "x_reporter",
      spotted_at: "2026-12-08T09:15:00Z",
      older_post: false,
    }, UTC);
    expect(lines).toEqual(["Posted Dec 7, 10:00 PM · @reporter", "Spotted by ES 9:15 AM"]);
  });

  it("judges 'today' in the viewer's zone, not UTC", () => {
    // 02:00Z on Dec 8 is still Dec 7 in New York; "now" (18:00Z) is Dec 8 there.
    const lines = sourceTimingLines({ spotted_at: "2026-12-08T02:00:00Z" }, { locale: "en-US", timeZone: "America/New_York", now: NOW });
    expect(lines).toEqual(["Spotted by ES Dec 7, 9:00 PM"]);
  });
});

describe("stale posts (published > 48h before now)", () => {
  it("is stale past 48h, not at it", () => {
    expect(isStalePost({ source_published_at: "2026-12-06T17:59:00Z" }, NOW)).toBe(true);
    expect(isStalePost({ source_published_at: "2026-12-06T18:00:00Z" }, NOW)).toBe(false);
    expect(isStalePost({ source_published_at: null }, NOW)).toBe(false);
  });

  it("gives the age from the publish time", () => {
    expect(postedAgeLabel({ source_published_at: new Date(NOW - 112 * 86_400_000).toISOString() }, NOW)).toBe("Posted 112d ago");
    expect(postedAgeLabel({ source_published_at: new Date(NOW - 50 * 3_600_000).toISOString() }, NOW)).toBe("Posted 50h ago");
    expect(postedAgeLabel({ source_published_at: null }, NOW)).toBeUndefined();
  });
});
