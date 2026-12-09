/**
 * Card honesty pass, server side:
 *   - situation titles: "<player> <type>" or "<TEAM>: <plain event>", never
 *     "<TEAM> operator note" and never a placeholder "Player";
 *   - processor headlines for an unnamed subject: no "Player (<TEAM>)";
 *   - source trail: engine rows left out, one entry per source, and its length
 *     is the report count.
 */
import { describe, expect, it } from "vitest";
import { buildSituationTitle, plainEventFromHeadline } from "../situations-api";
import { routeEventToFields } from "../processor";
import { deriveSourceTrail, sourceDisplayName, type SourceTimingRawRow } from "../source-timing";
import type { RawEvent } from "../types";

const INTERNAL = /operator|validator|snapshot_created|scrape/i;
const T = (hhmm: string, day = "2026-12-08") => `${day}T${hhmm}:00.000Z`;

const note = (summary: string) => [{ kind: "situation_created", payload: { normalized_event: { summary } } }] as never[];

describe("buildSituationTitle", () => {
  const record = (over: Record<string, unknown>) => ({ players: [], teams: ["LAC"], league: "NFL", situation_type: "operator_note", ...over }) as never;

  it("'<TEAM>: <plain event>' for an operator note with no player", () => {
    expect(buildSituationTitle(record({}), note("LAC — coaching firing"))).toBe("LAC: coaching firing");
    expect(buildSituationTitle(record({}), note("Player (LAC) — coaching firing"))).toBe("LAC: coaching firing");
    expect(buildSituationTitle(record({}), note("no dash here"))).toBe("LAC: team news");
    expect(buildSituationTitle(record({ teams: [] }), [])).toBe("NFL: team news");
  });

  it("uses the real player, and ignores a placeholder one", () => {
    expect(buildSituationTitle(record({ players: ["Josh Allen"], situation_type: "injury" }))).toBe("Josh Allen injury");
    expect(buildSituationTitle(record({ players: ["Brendan Sorsby"] }), note("Brendan Sorsby (TTU) — eligibility ruling: cleared to play")))
      .toBe("Brendan Sorsby: eligibility ruling: cleared to play");
    expect(buildSituationTitle(record({ players: ["Player"], situation_type: "injury" }))).toBe("LAC: injury");
  });

  it("never prints an internal type name", () => {
    for (const situation_type of ["injury", "lineup", "roster", "market", "weather", "scheme", "operator_note"]) {
      expect(buildSituationTitle(record({ situation_type }))).not.toMatch(INTERNAL);
      expect(buildSituationTitle(record({ situation_type }))).not.toMatch(/_/);
    }
  });

  it("reads the event only from a '<subject> — <event>' headline", () => {
    expect(plainEventFromHeadline("DEN — coaching change")).toBe("coaching change");
    expect(plainEventFromHeadline("Broncos fire defensive coordinator")).toBeUndefined();
    expect(plainEventFromHeadline(null)).toBeUndefined();
  });
});

describe("processor headlines with no named player", () => {
  const raw = (over: Partial<RawEvent>) => ({
    id: "r", source_id: "test", source_type: "api", league: "NFL", game_id: null, team: "LAC", player: null,
    event_type: "manual", payload: {}, processed: false, processed_at: null,
    created_at: T("12:00"), received_at: T("12:00"), ...over,
  }) as RawEvent;

  it("injury: '<TEAM>: injury update — <designation>'", () => {
    const h = routeEventToFields(raw({ event_type: "injury_update", payload: { designation: "OUT", body_part: "knee" } })).headline;
    expect(h).toBe("LAC: injury update — OUT");
  });

  it("eligibility ruling and coaching change: '<TEAM>: <event>'", () => {
    expect(routeEventToFields(raw({ event_type: "eligibility_ruling" })).headline).toBe("LAC: eligibility ruling — cleared to play");
    expect(routeEventToFields(raw({ event_type: "coaching_change" as never, payload: { headline: "Chargers fired their coordinator" } })).headline)
      .toBe("LAC: coaching firing");
  });

  it("lineup: no placeholder subject", () => {
    expect(routeEventToFields(raw({ event_type: "lineup_change" })).headline).not.toMatch(/\bPlayer\b/);
  });

  it("a named player keeps the named headline", () => {
    expect(routeEventToFields(raw({ event_type: "injury_update", player: "Justin Herbert", payload: { designation: "OUT", body_part: "knee" } })).headline)
      .toBe("Justin Herbert (knee) — OUT");
  });
});

describe("deriveSourceTrail", () => {
  const rows = new Map<string, SourceTimingRawRow>([
    ["x1", { id: "x1", source_id: "x_adamschefter", author_handle: "AdamSchefter", received_at: T("14:03"), processed_at: T("14:03"), published_at: T("14:00") }],
    ["x2", { id: "x2", source_id: "x_adamschefter", author_handle: "AdamSchefter", received_at: T("15:10"), processed_at: T("15:10"), published_at: T("15:05") }],
    ["e1", { id: "e1", source_id: "espn", received_at: T("14:20"), processed_at: T("14:20"), published_at: null }],
    ["e2", { id: "e2", source_id: "espn", received_at: T("16:00"), processed_at: T("16:00"), published_at: null }],
    ["r1", { id: "r1", source_id: "rss_pft", source_name: "Pro Football Talk", received_at: T("13:00"), processed_at: T("13:00"), published_at: "2026-12-08" }],
  ]);
  const ev = (raw_event_id: string | null, kind = "evidence_attached", source_id: string | null = null, recorded_at = T("23:00")) => ({ kind, raw_event_id, source_id, recorded_at });
  const events = [
    ev("x1"), ev("x2"), ev("e1"), ev("e2"), ev("r1"),
    ev(null, "snapshot_created", "canonical_situation_engine"),
    ev(null, "state_changed", "canonical_situation_engine"),
  ];

  it("one entry per real source; engine rows (snapshot_created, no raw event) are left out", () => {
    const trail = deriveSourceTrail(events, rows);
    expect(trail.map((e) => e.source_id)).toEqual(["rss_pft", "x_adamschefter", "espn"]);
    expect(trail.some((e) => e.source_id === "canonical_situation_engine")).toBe(false);
  });

  it("each entry carries the source's name, earliest valid Posted time, earliest Spotted time", () => {
    const [rss, x, espn] = deriveSourceTrail(events, rows);
    expect(x).toEqual({ source_id: "x_adamschefter", source_name: "@AdamSchefter", source_published_at: T("14:00"), spotted_at: T("14:03"), older_post: false });
    expect(espn).toMatchObject({ source_name: "ESPN", source_published_at: null, spotted_at: T("14:20") });
    // Date-only pubDate is not a publish time.
    expect(rss).toMatchObject({ source_name: "Pro Football Talk", source_published_at: null, spotted_at: T("13:00") });
  });

  it("keeps a source whose raw row was pruned, with the link's recorded_at", () => {
    const trail = deriveSourceTrail([ev("gone", "evidence_attached", "espn", T("09:00"))], new Map());
    expect(trail).toEqual([{ source_id: "espn", source_name: "ESPN", source_published_at: null, spotted_at: T("09:00"), older_post: false }]);
  });

  it("names never leak an internal term", () => {
    for (const id of ["espn", "the_odds_api", "mlb_statsapi", "rss_espn_nfl", "sid_osu", "x_someone"]) {
      expect(sourceDisplayName(id)).not.toMatch(INTERNAL);
      expect(sourceDisplayName(id)).not.toMatch(/_/);
    }
  });
});

describe("lineup action_note with no named player", () => {
  const raw = (over: Partial<RawEvent>) => ({
    id: "r", source_id: "test", source_type: "api", league: "MLB", game_id: null, team: "NYY", player: null,
    event_type: "lineup_change", payload: {}, processed: false, processed_at: null,
    created_at: T("12:00"), received_at: T("12:00"), ...over,
  }) as RawEvent;

  it("never prints 'undefined'", () => {
    for (const event_type of ["lineup_change", "lineup_confirm"] as const) {
      for (const team of ["NYY", null]) {
        const f = routeEventToFields(raw({ event_type, team }));
        expect(`${f.action_note} ${f.body} ${f.headline}`).not.toMatch(/undefined|null/);
      }
    }
    expect(routeEventToFields(raw({})).action_note).toBe("Reassess roster and availability context — NYY's lineup changed.");
    expect(routeEventToFields(raw({ event_type: "lineup_confirm" })).action_note).toBe("NYY lineup confirmed — monitor as verified context.");
  });

  it("keeps the named-player note", () => {
    expect(routeEventToFields(raw({ player: "Aaron Judge" })).action_note).toBe("Reassess roster and availability context — Aaron Judge is out.");
  });

  it("an OUT injury with no team does not print 'undefined games'", () => {
    const f = routeEventToFields(raw({ event_type: "injury_update", team: null, player: "Someone", payload: { designation: "OUT" } }));
    expect(f.action_note).not.toMatch(/undefined/);
  });
});
