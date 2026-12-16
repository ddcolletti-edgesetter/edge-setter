// @vitest-environment node
/**
 * Demo review fixes: Designated to return, the credit line, same-organization
 * sources, and the audit's status map. Invented players, handles and
 * organizations only; no snapshot file is read.
 */
import { describe, expect, it } from "vitest";
import { DEMO_FIXES_ALL, buildDemoSnapshot, type DemoNewsDrop, type DemoNewsKeep, type DemoNewsRow } from "../build-snapshot";
import { STATUS, explainStatusFromText, statusFromText } from "../status-from-text";
import { creditedHandles, demoOrgOfOutlet, demoOrgOfRssFeed } from "../source-org";
import { maskPlayerNames, writeStatusMap } from "../audit-status-map";
import type { DemoHomeRow } from "../../../shared/demo-snapshot";
import { buildStoryCard, buildStoryCards, pickLeadCard, storyCreditLine } from "../../../shared/demo-story";
import { demoOrgKey } from "../../../shared/demo-snapshot";
import { writeCardReview } from "../audit-cards";
import { buildPlayerView } from "../views";

const WEEK = { week: 14, windowStart: "2026-12-08T11:00:00Z", windowEnd: "2026-12-15T11:00:00Z", clock: "2026-12-13T16:00:00Z", generatedAt: "2026-12-15T00:00:00Z" };
const WIN = { windowStart: WEEK.windowStart, windowEnd: WEEK.windowEnd };

const x = (id: string, handle: string, player: string, team: string, at: string, text: string, extra: Record<string, unknown> = {}): DemoNewsRow =>
  ({ id, source_id: `x_${handle.toLowerCase()}`, team, player, player_candidate: null, received_at: at,
     payload: { notes: text, headline: text.slice(0, 200), published_at: at, author: `Name of ${handle}`, author_handle: handle, source_url: `https://x.com/${handle}/status/${id}`, ...extra } });
const rss = (id: string, label: string, sourceName: string, player: string, team: string, at: string, headline: string, notes = headline): DemoNewsRow =>
  ({ id, source_id: `rss_${label}`, team, player, player_candidate: null, received_at: at,
     payload: { headline, notes, published_at: at, source_url: `https://example.com/${id}`, source_labels: [sourceName], sources: [{ id: `rss_${label}`, name: sourceName, type: "rss" }] } });

/* ── 1. Designated to return ───────────────────────────────────────────── */

describe("Designated to return is its own status, not Activated", () => {
  it.each([
    "Tyler Sampleton Designated for Return",
    "Vikings designated Tyler Sampleton to return from IR",
    "Sampleton was designated for return Wednesday",
  ])("%s → Designated to return", (text) => {
    expect(statusFromText(text)?.key).toBe("designated_return");
    expect(statusFromText(text)?.label).toBe("Designated to return");
  });

  it("before the fix (designatedReturn: false) the same text was Activated: what the audit compares against", () => {
    expect(statusFromText("Tyler Sampleton Designated for Return", { designatedReturn: false })?.key).toBe("activated");
  });

  it.each([
    ["Vikings activated Tyler Sampleton from injured reserve", "activated"],
    ["Vikings activate WR Tyler Sampleton off IR", "activated"],
    ["Vikings activated Tyler Sampleton to the active roster", "activated"],
    ["Sampleton promoted to the active roster", "activated"],
    ["Vikings promote LB Tyler Sampleton to their active roster", "activated"],
  ])("%s → Activated", (text, key) => {
    expect(statusFromText(text)?.key).toBe(key);
  });

  it.each([
    "Tyler Sampleton activated",                         // no from IR / active roster: not enough to say
    "Sampleton nearing activation",
    "Sampleton returns to practice",
    "Sampleton promoted to the practice squad",
    "Sampleton has not been designated to return",       // negated
    "Sampleton activated to the practice squad",
  ])("%s → no Activated", (text) => {
    expect(statusFromText(text)?.key).not.toBe("activated");
  });

  it("negated designation is refused, not read as a status", () => {
    expect(explainStatusFromText("Sampleton has not been designated to return").reason).toBe("negated");
  });

  it("the phrase that gave the status is reported, as written", () => {
    expect(explainStatusFromText("Tyler Sampleton Designated for Return (knee)").phrase).toBe("Designated for Return");
    expect(explainStatusFromText("Vikings activated WR Tyler Sampleton from injured reserve").phrase).toBe("activated WR Tyler Sampleton from injured reserve");
  });

  it("card copy: \"… was designated to return\"", () => {
    const snap = buildDemoSnapshot({
      ...WEEK, games: [], espnRows: [],
      newsRows: [x("d1", "fixture_beat", "Tyler Sampleton", "MIN", "2026-12-10T15:00:00Z", "Tyler Sampleton Designated for Return")],
    });
    expect(snap.items[0].status).toBe("designated_return");
    const src = snap.sources[0];
    const { storyCount: _c, ...source } = src;
    const card = buildStoryCard([{ ...snap.items[0], source }], WIN)!;
    expect(card.headline).toBe("Vikings' Tyler Sampleton designated to return");
    expect(card.description).toContain("that Minnesota's Sampleton was designated to return.");
    expect(card.description).not.toMatch(/activat/i);
  });
});

/* ── 2. Credit line ─────────────────────────────────────────────────────── */

describe("credit line: handles the stored text credits, verbatim", () => {
  it.each([
    ["Sampleton (knee) ruled out, as @Fixture_Insider reported", ["Fixture_Insider"]],
    ["Sampleton is out per @fixture_wire", ["fixture_wire"]],
    ["Sampleton out Sunday, via @SampleBeat99", ["SampleBeat99"]],
    ["Sampleton questionable (h/t @made_up_writer)", ["made_up_writer"]],
    ["Sampleton out, according to @Invented_Desk.", ["Invented_Desk"]],
    ["Per @a_fixture and via @b_fixture: Sampleton out", ["a_fixture", "b_fixture"]],
    ["Sampleton out per @dup_fixture; again per @DUP_FIXTURE", ["dup_fixture"]],
  ])("%s → %j", (text, handles) => {
    expect(creditedHandles(text)).toEqual(handles);
  });

  it.each([
    "Sampleton (knee) ruled out Sunday",                           // no credit at all
    "Sampleton ruled out, Fixture Insider reported",              // a name, not a handle: never guessed
    "Sampleton ruled out. @fixture_insider reported it first",    // no credit form
    "Sampleton ruled out, as reported by the team",               // no handle
    "Sampleton ruled out super@fixture_mail",                      // not a credit form
    "Sampleton out (email: per@fixture.example)",                 // "per@" without a space
    "Sampleton out per @sixteen_chars_xx",                        // 16 characters: not an X handle
  ])("no credit: %s", (text) => {
    expect(creditedHandles(text)).toEqual([]);
  });

  it("builder stores the credited handles on the row; no text is stored", () => {
    const snap = buildDemoSnapshot({
      ...WEEK, games: [], espnRows: [],
      newsRows: [
        x("c1", "fixture_beat", "Tyler Sampleton", "MIN", "2026-12-10T15:00:00Z", "Tyler Sampleton (knee) ruled out, per @Fixture_Insider"),
        rss("c2", "rotowire_nfl", "RotoWire", "Corin Vale", "MIN", "2026-12-10T16:00:00Z", "Corin Vale ruled out", "Vale will miss Sunday, according to @invented_desk."),
        x("c3", "fixture_beat", "Andrew Example", "MIN", "2026-12-10T17:00:00Z", "Andrew Example ruled out Sunday"),
      ],
    });
    const by = (id: string) => snap.items.find((i) => i.id === id)!;
    expect(by("c1").credits).toEqual(["Fixture_Insider"]);
    expect(by("c2").credits).toEqual(["invented_desk"]);
    expect(by("c3").credits).toEqual([]);
    expect(JSON.stringify(snap)).not.toMatch(/ruled out|will miss/);
  });

  it("the line: \"The post credits @handle.\"; none when nothing is credited or the field is missing (older snapshot)", () => {
    expect(storyCreditLine({ credits: ["Fixture_Insider"] })).toBe("The post credits @Fixture_Insider.");
    expect(storyCreditLine({ credits: ["a_fixture", "b_fixture"] })).toBe("The post credits @a_fixture and @b_fixture.");
    expect(storyCreditLine({ credits: [] })).toBeNull();
    expect(storyCreditLine({})).toBeNull();
  });
});

/* ── 3. Same organization ───────────────────────────────────────────────── */

describe("organization from our own source lists", () => {
  it("X outlet as written; known aliases; a beat is not an organization; team official → team", () => {
    expect(demoOrgOfOutlet("ESPN")).toBe("ESPN");
    expect(demoOrgOfOutlet("Pro Football Talk / NBC")).toBe("Pro Football Talk");
    expect(demoOrgOfOutlet("Sample beat")).toBeNull();
    expect(demoOrgOfOutlet("Vikings Official")).toBe("Minnesota Vikings");
    expect(demoOrgOfOutlet(undefined)).toBeNull();
  });
  it("RSS: fixed table, team official feeds → the team; unknown → null", () => {
    expect(demoOrgOfRssFeed("espn_nfl_rss", "ESPN NFL")).toBe("ESPN");
    expect(demoOrgOfRssFeed("profootballtalk", "Pro Football Talk")).toBe("Pro Football Talk");
    expect(demoOrgOfRssFeed("chiefs_official", "Kansas City Chiefs Official")).toBe("Kansas City Chiefs");
    expect(demoOrgOfRssFeed("made_up_feed", "Made Up Feed")).toBeNull();
  });
});

describe("same-organization sources: \"Also reported by\", never \"Same status from\"", () => {
  const WIRE = { id: "x_fixture_insider", name: "Fixture Insider", handle: "fixture_insider", type: "wire" as const, org: "Sample Sports Network" };
  const SITE = { id: "rss_sample_site", name: "Sample Sports Network NFL", handle: null, type: "wire" as const, org: "Sample Sports Network" };
  const OTHER = { id: "rss_other_site", name: "Other Daily", handle: null, type: "wire" as const, org: "Other Daily" };
  const UNKNOWN = { id: "rss_unknown", name: "Unknown Feed", handle: null, type: "wire" as const, org: null };
  const r = (id: string, source: DemoHomeRow["source"], postedAt: string): DemoHomeRow => ({
    id, kind: source.handle ? "x" : "rss", playerId: "corin-vale-min", player: "Corin Vale", team: "MIN",
    status: "out", statusLabel: "Out", summary: "Out", sourceId: source.id, source,
    postedAt, spottedAt: postedAt, link: null, lifecycle: "Reported", statusSourceCount: 1, playerSourceCount: 1,
  });

  it("reporter's X account then his employer's story", () => {
    const c = buildStoryCard([r("a", WIRE, "2026-12-09T16:20:00Z"), r("b", SITE, "2026-12-09T18:00:00Z")], WIN)!;
    expect(c.description).toBe(
      "Fixture Insider (@fixture_insider) reported Wednesday at 11:20 AM ET that Minnesota's Vale is out."
      + " Also reported by Sample Sports Network NFL (posted Wednesday at 1:00 PM ET).");
    expect(c.description).not.toMatch(/Same status from|confirm|corroborat|independ/i);
  });

  it("a different organization keeps \"Same status from\"; mixed run gets both sentences", () => {
    const c = buildStoryCard([r("a", WIRE, "2026-12-09T16:20:00Z"), r("b", OTHER, "2026-12-09T17:00:00Z"), r("c", SITE, "2026-12-09T18:00:00Z")], WIN)!;
    expect(c.description).toBe(
      "Fixture Insider (@fixture_insider) reported Wednesday at 11:20 AM ET that Minnesota's Vale is out."
      + " Same status from Other Daily (posted Wednesday at 12:00 PM ET)."
      + " Also reported by Sample Sports Network NFL (posted Wednesday at 1:00 PM ET).");
  });

  it("organization unknown on either side: current wording", () => {
    const c = buildStoryCard([r("a", WIRE, "2026-12-09T16:20:00Z"), r("b", UNKNOWN, "2026-12-09T18:00:00Z")], WIN)!;
    expect(c.description).toContain(" Same status from Unknown Feed (posted Wednesday at 1:00 PM ET).");
    const { org: _o, ...noOrg } = WIRE; // snapshot written before the review fixes: no org field
    const old = buildStoryCard([r("a", noOrg, "2026-12-09T16:20:00Z"), r("b", { ...SITE, org: undefined }, "2026-12-09T18:00:00Z")], WIN)!;
    expect(old.description).toContain(" Same status from Sample Sports Network NFL");
  });

  it("builder: an X account's stored outlet and the same publisher's feed are one organization", () => {
    const snap = buildDemoSnapshot({
      ...WEEK, games: [], espnRows: [],
      newsRows: [
        x("o1", "fixture_insider", "Corin Vale", "MIN", "2026-12-10T15:00:00Z", "Corin Vale ruled out Sunday", { outlet: "ESPN" }),
        rss("o2", "espn_nfl_rss", "ESPN NFL", "Corin Vale", "MIN", "2026-12-10T16:00:00Z", "Corin Vale ruled out Sunday"),
      ],
    });
    const src = new Map(snap.sources.map(({ storyCount: _c, ...s }) => [s.id, s]));
    expect(src.get("x_fixture_insider")?.org).toBe("ESPN");
    expect(src.get("rss_espn_nfl_rss")?.org).toBe("ESPN");
    const rows = snap.items.map((i) => ({ ...i, source: src.get(i.sourceId)! }));
    const c = buildStoryCard(rows, WIN)!;
    expect(c.description).toContain(" Also reported by ESPN NFL (posted Thursday at 11:00 AM ET).");
    expect(c.description).not.toContain("Same status from");
  });
});

/* ── 4. Status map ──────────────────────────────────────────────────────── */

describe("audit --status-map", () => {
  it("masks player names, full or surname, inside a phrase", () => {
    expect(maskPlayerNames("activated WR Tyler Sampleton from injured reserve", ["Tyler Sampleton", "Sampleton"])).toBe("activated WR [P] from injured reserve");
    expect(maskPlayerNames("rules out Sampleton", ["Tyler Sampleton", "Sampleton"])).toBe("rules out [P]");
  });

  it("per status: distinct phrases with counts and one example source; old Activated rows listed with text and what they are now", () => {
    const newsRows = [
      x("s1", "fixture_beat", "Tyler Sampleton", "MIN", "2026-12-10T15:00:00Z", "Tyler Sampleton Designated for Return"),
      x("s2", "fixture_beat", "Corin Vale", "MIN", "2026-12-10T16:00:00Z", "Vikings activated Corin Vale from injured reserve"),
      rss("s3", "rotowire_nfl", "RotoWire", "Andrew Example", "MIN", "2026-12-10T17:00:00Z", "Vikings rule out Andrew Example"),
      rss("s4", "rotowire_nfl", "RotoWire", "Ben Sample", "MIN", "2026-12-10T18:00:00Z", "Vikings rule out Ben Sample"),
    ];
    const espnRows = [{ id: "e1", player: "Dan Fixture", team: "MIN", received_at: "2026-12-09T12:00:00Z", designation: "QUESTIONABLE", body_part: null }];
    const base = { ...WEEK, games: [], espnRows, newsRows, knownPlayerNames: ["Tyler Sampleton", "Corin Vale", "Andrew Example", "Ben Sample"] };
    const keeps: DemoNewsKeep[] = [];
    const drops: DemoNewsDrop[] = [];
    const snapshot = buildDemoSnapshot({ ...base, onNewsKeep: (k) => keeps.push(k), onNewsDrop: (d) => drops.push(d) });
    const beforeKeeps: DemoNewsKeep[] = [];
    const before = buildDemoSnapshot({ ...base, fixes: { ...DEMO_FIXES_ALL, designatedReturn: false }, onNewsKeep: (k) => beforeKeeps.push(k) });
    const md = writeStatusMap({ snapshot, keeps, espnRows, knownPlayerNames: base.knownPlayerNames, before: { snapshot: before, keeps: beforeKeeps }, drops }).join("\n");

    expect(md).toContain(`### ${STATUS.out.label} (out): 2 rows`);
    expect(md).toContain("| rule out | 2 | 0 | 2 | 0 | RotoWire [rss_rotowire_nfl, row s3] |");
    expect(md).toContain("### Designated to return (designated_return): 1 rows");
    expect(md).toContain("| Designated for Return | 1 | 1 | 0 | 0 | Name of fixture_beat (@fixture_beat) [x_fixture_beat, row s1] |");
    expect(md).toContain("| activated [P] from injured reserve | 1 | 1 | 0 | 0 |");
    expect(md).toContain("| ESPN designation \"QUESTIONABLE\" | 1 | 0 | 0 | 1 | ESPN injury list [row e1] |");
    expect(md).toContain("### Probable (probable): 0 rows"); // every status listed, even with none
    expect(md).not.toMatch(/\| [^|]*(Sampleton|Corin Vale|Andrew Example|Ben Sample)[^|]* \| \d+ \|/); // no names in phrase cells

    expect(md).toContain("## Rows kept as Activated before the review fixes: 2");
    expect(md).toMatch(/\| 2026-12-10T15:00:00Z \| Name of fixture_beat \(@fixture_beat\) \| Tyler Sampleton \| MIN \| Designated for Return \| Designated to return \| Tyler Sampleton Designated for Return \|/);
    expect(md).toMatch(/\| 2026-12-10T16:00:00Z \| [^|]+ \| Corin Vale \| MIN \| activated Corin Vale from injured reserve \| Activated \|/);
  });
});

describe("ESPN injury list keeps \"Same status from\" (its rows are Seen, never reported)", () => {
  it("an ESPN-outlet X account and an ESPN injury-list row", () => {
    const snap = buildDemoSnapshot({
      ...WEEK, games: [],
      espnRows: [{ id: "e9", player: "Corin Vale", team: "MIN", received_at: "2026-12-10T19:00:00Z", designation: "OUT", body_part: null }],
      newsRows: [x("o9", "fixture_insider", "Corin Vale", "MIN", "2026-12-10T15:00:00Z", "Corin Vale ruled out Sunday", { outlet: "ESPN" })],
    });
    const src = new Map(snap.sources.map(({ storyCount: _c, ...s }) => [s.id, s]));
    expect(src.get("espn")?.org).toBeNull();
    const c = buildStoryCard(snap.items.map((i) => ({ ...i, source: src.get(i.sourceId)! })), WIN)!;
    expect(c.description).toContain(" Same status from ESPN injury list (seen Thursday at 2:00 PM ET).");
    expect(c.description).not.toContain("Also reported by");
  });
});

/* ── 5. "N sources" counts organizations ──────────────────────────────────── */

describe("\"N sources\" counts distinct organizations, not source ids", () => {
  const WIRE = { id: "x_fixture_insider", name: "Fixture Insider", handle: "fixture_insider", type: "wire" as const, org: "Sample Sports Network" };
  const WIRE2 = { id: "x_fixture_analyst", name: "Fixture Analyst", handle: "fixture_analyst", type: "wire" as const, org: "Sample Sports Network" };
  const SITE = { id: "rss_sample_site", name: "Sample Sports Network NFL", handle: null, type: "wire" as const, org: "sample  sports network" };
  const OTHER = { id: "rss_other_site", name: "Other Daily", handle: null, type: "wire" as const, org: "Other Daily" };
  const UNKNOWN = { id: "rss_unknown", name: "Unknown Feed", handle: null, type: "wire" as const, org: null };
  const UNKNOWN2 = { id: "rss_unknown_2", name: "Second Unknown Feed", handle: null, type: "wire" as const };
  const TEAM = { id: "x_vikings_fixture", name: "Minnesota Vikings", handle: "vikings_fixture", type: "team_official" as const, org: "Minnesota Vikings" };
  const ESPN = { id: "espn", name: "ESPN injury list", handle: null, type: "espn_structured" as const, org: null };
  let n = 0;
  const r = (source: DemoHomeRow["source"], postedAt: string, over: Partial<DemoHomeRow> = {}): DemoHomeRow => ({
    id: `n${++n}`, kind: source.type === "espn_structured" ? "espn" : source.handle ? "x" : "rss",
    playerId: "corin-vale-min", player: "Corin Vale", team: "MIN",
    status: "out", statusLabel: "Out", summary: "Out", sourceId: source.id, source,
    postedAt: source.type === "espn_structured" ? null : postedAt, spottedAt: postedAt, link: null,
    lifecycle: source.type === "espn_structured" ? null : "Reported", statusSourceCount: 1, playerSourceCount: 1, ...over,
  });
  const chipOf = (rows: DemoHomeRow[]) => { const c = buildStoryCard(rows, WIN)!; return [c.chip, c.sourceCount] as const; };

  it("the key: known organization (case and spacing ignored), else the source on its own", () => {
    expect(demoOrgKey(WIRE)).toBe(demoOrgKey(SITE));
    expect(demoOrgKey(UNKNOWN)).toBe("source:rss_unknown");
    expect(demoOrgKey(UNKNOWN2)).toBe("source:rss_unknown_2");
    expect(demoOrgKey({ id: "rss_blank", org: "  " })).toBe("source:rss_blank");
  });

  it("all sources from one organization: Reported, not N sources", () => {
    expect(chipOf([r(WIRE, "2026-12-09T16:20:00Z"), r(SITE, "2026-12-09T18:00:00Z")])).toEqual(["Reported", 1]);
    expect(chipOf([r(WIRE, "2026-12-09T16:20:00Z"), r(WIRE2, "2026-12-09T17:00:00Z"), r(SITE, "2026-12-09T18:00:00Z")])).toEqual(["Reported", 1]);
  });

  it("two organizations among three sources: 2 sources", () => {
    expect(chipOf([r(WIRE, "2026-12-09T16:20:00Z"), r(OTHER, "2026-12-09T17:00:00Z"), r(SITE, "2026-12-09T18:00:00Z")])).toEqual(["2 sources", 2]);
  });

  it("unknown organization counts on its own, as before", () => {
    expect(chipOf([r(WIRE, "2026-12-09T16:20:00Z"), r(UNKNOWN, "2026-12-09T18:00:00Z")])).toEqual(["2 sources", 2]);
    expect(chipOf([r(UNKNOWN, "2026-12-09T16:20:00Z"), r(UNKNOWN2, "2026-12-09T18:00:00Z")])).toEqual(["2 sources", 2]);
    const { org: _o, ...noOrg } = WIRE; // snapshot written before the review fixes
    const { org: _p, ...noOrgSite } = SITE;
    expect(chipOf([r(noOrg, "2026-12-09T16:20:00Z"), r(noOrgSite, "2026-12-09T18:00:00Z")])).toEqual(["2 sources", 2]);
  });

  it("ESPN's injury list has no organization: next to an ESPN-outlet reporter it still counts", () => {
    const espnWriter = { ...WIRE, org: "ESPN" };
    expect(chipOf([r(espnWriter, "2026-12-09T16:20:00Z"), r(ESPN, "2026-12-09T18:00:00Z")])).toEqual(["2 sources", 2]);
  });

  it("Official still wins over the count", () => {
    expect(chipOf([r(WIRE, "2026-12-09T16:20:00Z"), r(TEAM, "2026-12-09T18:00:00Z", { lifecycle: "Official" })])).toEqual(["Official", 2]);
  });

  it("lead card: most organizations first, then the longest timeline", () => {
    // A: three accounts, one organization, five rows. B: two organizations, two rows.
    const a = [
      r(WIRE, "2026-12-09T13:00:00Z", { status: "limited", statusLabel: "Limited practice" }),
      r(WIRE, "2026-12-09T14:00:00Z", { status: "dnp", statusLabel: "Did not practice" }),
      r(WIRE, "2026-12-09T16:20:00Z"), r(WIRE2, "2026-12-09T17:00:00Z"), r(SITE, "2026-12-09T18:00:00Z"),
    ];
    const b = [r(OTHER, "2026-12-09T15:00:00Z"), r(UNKNOWN, "2026-12-09T15:30:00Z")]
      .map((x) => ({ ...x, playerId: "ben-sample-min", player: "Ben Sample" }));
    const cards = buildStoryCards([...a, ...b], WIN);
    expect(cards.map((c) => [c.player, c.chip, c.sourceCount, c.timeline.length])).toEqual([
      ["Ben Sample", "2 sources", 2, 2],
      ["Corin Vale", "Reported", 1, 5],
    ]);
    expect(pickLeadCard(cards)?.player).toBe("Ben Sample");
    // Same organization count: the longer timeline leads.
    const c2 = buildStoryCards([...a, ...b.slice(0, 1)], WIN);
    expect(pickLeadCard(c2)?.player).toBe("Corin Vale");
  });

  it("builder: row chips and the audit's \"sources for this status\" count organizations", () => {
    const newsRows = [
      x("q1", "fixture_insider", "Corin Vale", "MIN", "2026-12-10T15:00:00Z", "Corin Vale ruled out Sunday", { outlet: "ESPN" }),
      rss("q2", "espn_nfl_rss", "ESPN NFL", "Corin Vale", "MIN", "2026-12-10T16:00:00Z", "Corin Vale ruled out Sunday"),
    ];
    const snap = buildDemoSnapshot({ ...WEEK, games: [], espnRows: [], newsRows });
    expect(snap.items.map((i) => [i.id, i.lifecycle, i.statusSourceCount, i.playerSourceCount])).toEqual([
      ["q2", "Reported", 1, 2], // the player count still counts source ids
      ["q1", "Reported", 1, 1],
    ]);
    const md = writeCardReview({ snapshot: snap, newsRows, espnRows: [] }).join("\n");
    expect(md).toContain("chip: Reported; sources for this status: 1");
  });
});

describe("player page \"Every report this week (N rows, M sources)\": M counts organizations", () => {
  it("reporter + his employer's feed = 1; another site and ESPN's injury list each add one; unknown counts on its own", () => {
    const base = { ...WEEK, games: [] };
    const sameOrg = [
      x("v1", "fixture_insider", "Corin Vale", "MIN", "2026-12-10T15:00:00Z", "Corin Vale ruled out Sunday", { outlet: "ESPN" }),
      rss("v2", "espn_nfl_rss", "ESPN NFL", "Corin Vale", "MIN", "2026-12-10T16:00:00Z", "Corin Vale ruled out Sunday"),
    ];
    const one = buildDemoSnapshot({ ...base, espnRows: [], newsRows: sameOrg });
    const v1 = buildPlayerView(one, one.items[0].playerId)!;
    expect([v1.timeline.length, v1.sourceCount]).toEqual([2, 1]);

    const more = buildDemoSnapshot({
      ...base,
      espnRows: [{ id: "v3", player: "Corin Vale", team: "MIN", received_at: "2026-12-10T19:00:00Z", designation: "OUT", body_part: null }],
      newsRows: [
        ...sameOrg,
        rss("v4", "rotowire_nfl", "RotoWire", "Corin Vale", "MIN", "2026-12-10T17:00:00Z", "Corin Vale ruled out Sunday"),
        rss("v5", "unlisted_fixture_feed", "Unlisted Fixture Feed", "Corin Vale", "MIN", "2026-12-10T17:30:00Z", "Corin Vale ruled out Sunday"),
      ],
    });
    const v2 = buildPlayerView(more, more.items[0].playerId)!;
    // ESPN (X + feed) = 1, RotoWire = 1, unknown feed = 1, ESPN injury list = 1 (no organization).
    expect([v2.timeline.length, v2.sourceCount]).toEqual([5, 4]);
  });
});
