import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import {
  deriveSourceTiming,
  getRawEventTimingRows,
  type SourceTimingEvent,
  type SourceTimingRawRow,
} from "../source-timing";

const T = (hhmm: string, day = "2026-12-08") => `${day}T${hhmm}:00.000Z`;

function raw(id: string, over: Partial<SourceTimingRawRow>): SourceTimingRawRow {
  return { id, source_id: "x_reporter", received_at: T("14:05"), processed_at: T("14:05"), published_at: null, ...over };
}
const ev = (raw_event_id: string | null, source_id: string | null = null, recorded_at = T("23:00")): SourceTimingEvent =>
  ({ kind: raw_event_id ? "evidence_attached" : "snapshot_created", raw_event_id, source_id, recorded_at });

function derive(rows: SourceTimingRawRow[], extra: SourceTimingEvent[] = []) {
  const map = new Map(rows.map((r) => [r.id, r]));
  return deriveSourceTiming([...rows.map((r) => ev(r.id, r.source_id)), ...extra], map);
}

describe("source_published_at", () => {
  it("is the earliest VALID published_at among X/RSS rows, with its source_id", () => {
    const t = derive([
      raw("a", { source_id: "x_late", published_at: T("14:10"), received_at: T("14:12"), processed_at: T("14:12") }),
      raw("b", { source_id: "rss_pft", published_at: T("14:00"), received_at: T("14:03"), processed_at: T("14:03"), source_name: "Pro Football Talk" }),
      // Invalid ones that would otherwise be earliest:
      raw("c", { source_id: "x_dateonly", published_at: "2026-12-08", received_at: T("14:20"), processed_at: T("14:20") }),
      raw("d", { source_id: "x_future", published_at: T("13:00"), received_at: T("12:00"), processed_at: T("12:00") }),
      raw("e", { source_id: "x_garbage", published_at: "not a date", received_at: T("14:30"), processed_at: T("14:30") }),
    ]);
    expect(t.source_published_at).toBe(T("14:00"));
    expect(t.source_published_by).toBe("rss_pft");
    expect(t.source_published_name).toBe("Pro Football Talk");
    expect(t.older_post).toBe(false);
  });

  it("never uses received_at, occurred_at or event_time as a publish time", () => {
    const t = derive([
      raw("a", { source_id: "x_reporter", published_at: null, received_at: T("14:00"), processed_at: T("14:00") }),
    ]);
    expect(t.source_published_at).toBeNull();
    // The reporter is still named, for "time unknown".
    expect(t.source_published_by).toBe("x_reporter");
    expect(t.source_published_name).toBe("@reporter");
  });

  it("counts SID, On3 and 247Sports rows as reporter rows", () => {
    for (const source_id of ["sid_osu", "on3_buckeyes", "247sports_texas"]) {
      const t = derive([raw("a", { source_id, published_at: T("14:00") })]);
      expect(t.source_published_by).toBe(source_id);
    }
  });

  it("prefers the X handle with its casing for display", () => {
    const t = derive([raw("a", { source_id: "x_adamschefter", author_handle: "AdamSchefter", published_at: T("14:00") })]);
    expect(t.source_published_name).toBe("@AdamSchefter");
  });
});

describe("ESPN-only", () => {
  it("has null source_published_at and source_published_by, and a spotted_at", () => {
    const t = derive([
      raw("a", { source_id: "espn", published_at: null, received_at: T("14:03"), processed_at: T("14:03") }),
      raw("b", { source_id: "espn", published_at: null, received_at: T("15:00"), processed_at: T("15:00") }),
    ]);
    expect(t.source_published_at).toBeNull();
    expect(t.source_published_by).toBeNull();
    expect(t.source_published_name).toBeNull();
    expect(t.spotted_at).toBe(T("14:03"));
  });

  it("ignores a published_at on a non-reporter row", () => {
    const t = derive([raw("a", { source_id: "espn", published_at: T("13:00"), received_at: T("14:03"), processed_at: T("14:03") })]);
    expect(t.source_published_at).toBeNull();
  });
});

describe("older_post (48h)", () => {
  it("flags a post published more than 48h before we received it, and keeps it", () => {
    const t = derive([raw("a", { published_at: T("13:59", "2026-12-06"), received_at: T("14:00"), processed_at: T("14:00") })]);
    expect(t.source_published_at).toBe(T("13:59", "2026-12-06"));
    expect(t.older_post).toBe(true);
  });

  it("does not flag one exactly 48h old", () => {
    const t = derive([raw("a", { published_at: T("14:00", "2026-12-06"), received_at: T("14:00"), processed_at: T("14:00") })]);
    expect(t.older_post).toBe(false);
  });
});

describe("backdated rows (eventTime adapters)", () => {
  it("ignores a backdated row's published_at and uses its processed_at as the sighting", () => {
    const t = derive([
      // processed 3h after received_at: the adapter wrote the source's date into received_at.
      raw("a", { source_id: "x_backdated", published_at: T("08:00"), received_at: T("08:00"), processed_at: T("11:00") }),
      raw("b", { source_id: "x_live", published_at: T("12:00"), received_at: T("12:01"), processed_at: T("12:01") }),
    ]);
    expect(t.source_published_by).toBe("x_live");
    expect(t.source_published_at).toBe(T("12:00"));
    expect(t.spotted_at).toBe(T("11:00"));
  });
});

describe("spotted_at", () => {
  it("is the earliest received_at over all non-odds rows, ignoring odds and engine snapshots", () => {
    const t = derive(
      [
        raw("odds", { source_id: "the_odds_api", received_at: T("09:00"), processed_at: T("09:00") }),
        raw("a", { source_id: "espn", received_at: T("14:03"), processed_at: T("14:03") }),
        raw("b", { source_id: "x_reporter", published_at: T("14:00"), received_at: T("14:04"), processed_at: T("14:04") }),
      ],
      [ev(null, "canonical_situation_engine", T("08:00"))],
    );
    expect(t.spotted_at).toBe(T("14:03"));
  });

  it("falls back to the link's recorded_at when the raw row is gone", () => {
    const t = deriveSourceTiming([ev("pruned", "espn", T("10:00"))], new Map());
    expect(t.spotted_at).toBe(T("10:00"));
    expect(t.source_published_at).toBeNull();
  });

  it("is null only when there is no evidence at all", () => {
    expect(deriveSourceTiming([ev(null, "canonical_situation_engine")], new Map()).spotted_at).toBeNull();
    expect(deriveSourceTiming([], new Map()).spotted_at).toBeNull();
  });
});

describe("getRawEventTimingRows", () => {
  it("reads published_at, handle and outlet name from the payload, by id", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE raw_events (id TEXT PRIMARY KEY, source_id TEXT, received_at TEXT, processed_at TEXT, payload TEXT)`);
    const ins = db.prepare("INSERT INTO raw_events VALUES (?, ?, ?, ?, ?)");
    ins.run("r1", "x_a", T("14:01"), T("14:01"), JSON.stringify({ published_at: T("14:00"), author_handle: "A" }));
    ins.run("r2", "rss_b", T("14:02"), T("14:02"), JSON.stringify({ published_at: T("13:00"), sources: [{ name: "Outlet B" }] }));
    ins.run("r3", "espn", T("14:03"), T("14:03"), "not json");
    const rows = getRawEventTimingRows(["r1", "r2", "r3", "missing", null, "r1"], db);
    expect(rows.size).toBe(3);
    expect(rows.get("r1")).toMatchObject({ published_at: T("14:00"), author_handle: "A" });
    expect(rows.get("r2")).toMatchObject({ published_at: T("13:00"), source_name: "Outlet B" });
    expect(rows.get("r3")?.published_at).toBeNull();
  });
});

describe("latest_published_at (the stale-post rule's input)", () => {
  it("is the NEWEST valid publish time; source_published_at stays the earliest", () => {
    const t = derive([
      raw("old", { source_id: "rss_pft", published_at: T("10:00", "2026-08-01"), received_at: T("14:00"), processed_at: T("14:00") }),
      raw("new", { source_id: "x_reporter", published_at: T("13:55"), received_at: T("14:01"), processed_at: T("14:01") }),
    ]);
    expect(t.source_published_at).toBe(T("10:00", "2026-08-01"));
    expect(t.latest_published_at).toBe(T("13:55"));
  });

  it("only old posts: the newest of them", () => {
    const t = derive([
      raw("a", { published_at: T("10:00", "2026-08-01"), received_at: T("14:00"), processed_at: T("14:00") }),
      raw("b", { source_id: "x_other", published_at: T("10:00", "2026-08-05"), received_at: T("14:00"), processed_at: T("14:00") }),
    ]);
    expect(t.latest_published_at).toBe(T("10:00", "2026-08-05"));
  });

  it("uses the same validity rules and ignores backdated rows", () => {
    const t = derive([
      raw("ok", { published_at: T("09:00"), received_at: T("09:05"), processed_at: T("09:05") }),
      raw("future", { source_id: "x_f", published_at: T("20:00"), received_at: T("12:00"), processed_at: T("12:00") }),
      raw("dateonly", { source_id: "x_d", published_at: "2026-12-08", received_at: T("12:00"), processed_at: T("12:00") }),
      raw("back", { source_id: "x_b", published_at: T("11:00"), received_at: T("11:00"), processed_at: T("15:00") }),
      raw("espn", { source_id: "espn", published_at: T("13:00"), received_at: T("13:00"), processed_at: T("13:00") }),
    ]);
    expect(t.latest_published_at).toBe(T("09:00"));
  });

  it("is null when there is no valid publish time (ESPN-only, time unknown)", () => {
    expect(derive([raw("e", { source_id: "espn", received_at: T("14:00") })]).latest_published_at).toBeNull();
    expect(derive([raw("r", { source_id: "rss_x", published_at: "2026-12-08" })]).latest_published_at).toBeNull();
  });
});
