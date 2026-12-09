import { describe, expect, it } from "vitest";
import { sourceTimingLines } from "../sourceTiming";

// Pinned so the assertions do not depend on the machine's zone. In the app both
// are left undefined and the viewer's own locale and zone apply.
const UTC = { locale: "en-US", timeZone: "UTC" };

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
    }, { locale: "en-US", timeZone: "America/New_York" });
    expect(lines).toEqual(["Posted 9:00 AM · @reporter", "Spotted by ES 9:03 AM"]);
  });

  it("prints nothing for a payload from an older server (no spotted_at)", () => {
    expect(sourceTimingLines({})).toEqual([]);
    expect(sourceTimingLines(undefined)).toEqual([]);
  });
});
