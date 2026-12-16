// @vitest-environment node
/** Story-card review (audit --cards): invented stored rows, no snapshot file. */
import { describe, expect, it } from "vitest";
import { buildDemoSnapshot, type DemoEspnRow, type DemoNewsRow } from "../build-snapshot";
import { writeCardReview } from "../audit-cards";

const espnRows: DemoEspnRow[] = [
  { id: "e1", player: "Corin Vale", team: "MIN", received_at: "2026-12-08T21:00:00Z", designation: "QUESTIONABLE", body_part: "Knee" },
];
const newsRows: DemoNewsRow[] = [
  { id: "n1", source_id: "rss_rotowire_nfl", team: "MIN", player: "Corin Vale", player_candidate: null, received_at: "2026-12-10T15:05:00Z",
    payload: { headline: "Vikings' Corin Vale ruled out Sunday", published_at: "2026-12-10T15:00:00Z", source_url: "https://example.com/roto/1", source_labels: ["RotoWire"] } },
];
const snapshot = buildDemoSnapshot({
  week: 14, windowStart: "2026-12-08T11:00:00Z", windowEnd: "2026-12-15T11:00:00Z", clock: "2026-12-13T16:00:00Z",
  generatedAt: "2026-12-15T00:00:00Z", games: [], espnRows, newsRows,
});

describe("audit --cards review", () => {
  const md = writeCardReview({ snapshot, newsRows, espnRows }).join("\n");

  it("prints our headline and description for each card", () => {
    expect(md).toContain("## Story cards: 1");
    expect(md).toContain("### 1. Corin Vale (MIN): Out");
    expect(md).toContain("- Headline: Vikings' Corin Vale out");
    expect(md).toContain("- Description: RotoWire reported Thursday at 10:00 AM ET that Minnesota's Vale is out."
      + " Before that, ESPN injury list had Vale as Questionable (seen Tuesday, Dec 8, at 4:00 PM ET).");
  });

  it("prints each stored report: source, stored times, raw status, our status, role on the card", () => {
    expect(md).toContain("| Prior status | ESPN injury list (espn) | espn | — | Seen: 2026-12-08T21:00:00Z | QUESTIONABLE / Knee | Questionable | — |");
    expect(md).toContain("| Who reported it | RotoWire (rss_rotowire_nfl) | rss | 2026-12-10T15:00:00Z | Spotted: 2026-12-10T15:05:00Z | Vikings' Corin Vale ruled out Sunday | Out | https://example.com/roto/1 |");
  });
});
