// @vitest-environment node
/**
 * Story-card copy and order. Invented players and sources only; no snapshot
 * file is read.
 */
import { describe, expect, it } from "vitest";
import type { DemoHomeRow } from "../../../shared/demo-snapshot";
import {
  DEMO_STATUS_DISPLAY,
  STORY_STATUS_KEYS,
  demoStatusDisplay,
  demoSummaryDisplay,
  buildStoryCard,
  buildStoryCards,
  pickLeadCard,
  storySurname,
  storyWhen,
  type DemoStoryCard,
} from "../../../shared/demo-story";

/** Week 14 window: Tue Dec 8 6:00 AM ET → Tue Dec 15 6:00 AM ET. */
const WIN = { windowStart: "2026-12-08T11:00:00Z", windowEnd: "2026-12-15T11:00:00Z" };

const WIRE = { id: "x_sample_wire", name: "Sample Wire", handle: "sample_wire", type: "wire" as const };
const ROTO = { id: "rss_rotowire_nfl", name: "RotoWire", handle: null, type: "wire" as const };
const TEAM = { id: "x_vikings_fixture", name: "Minnesota Vikings", handle: "vikings_fixture", type: "team_official" as const };
const ESPN = { id: "espn", name: "ESPN injury list", handle: null, type: "espn_structured" as const };

const LABEL: Record<string, string> = {
  out: "Out", out_season: "Out for season", likely_out: "Likely out", doubtful: "Doubtful", questionable: "Questionable",
  gtd: "Game-time decision", ir: "Injured reserve", pup: "PUP list", activated: "Activated", designated_return: "Designated to return", expected: "Expected to play",
  probable: "Probable", dnp: "Did not practice", limited: "Limited practice", full: "Full practice",
};

let n = 0;
const row = (over: Partial<DemoHomeRow> = {}): DemoHomeRow => {
  const status = over.status ?? "out_season";
  const statusLabel = over.statusLabel ?? LABEL[status];
  return {
    id: `r${++n}`, kind: "x", playerId: "corin-vale-min", player: "Corin Vale", team: "MIN",
    status, statusLabel, summary: `${statusLabel} (shoulder)`,
    sourceId: WIRE.id, source: WIRE,
    postedAt: "2026-12-09T16:20:00.000Z", spottedAt: "2026-12-09T16:24:00.000Z",
    link: "https://x.com/sample_wire/status/1", lifecycle: "Reported", statusSourceCount: 1, playerSourceCount: 1,
    ...over,
  };
};
const espn = (over: Partial<DemoHomeRow> = {}): DemoHomeRow =>
  row({ kind: "espn", sourceId: ESPN.id, source: ESPN, postedAt: null, link: null, lifecycle: null, ...over });
const roto = (over: Partial<DemoHomeRow> = {}): DemoHomeRow =>
  row({ kind: "rss", sourceId: ROTO.id, source: ROTO, link: "https://example.com/roto/1", ...over });

const card = (rows: DemoHomeRow[]): DemoStoryCard => buildStoryCard(rows, WIN)!;

/* ── Exact copy per status ─────────────────────────────────────────────── */

/** headline phrase, description phrase, for an X post at Wed 11:20 AM ET with a shoulder tag. */
const EXPECTED_COPY: Record<string, [string, string]> = {
  out: ["Vikings' Corin Vale out", "is out (shoulder)"],
  out_season: ["Vikings' Corin Vale out for season", "is out for the season (shoulder)"],
  likely_out: ["Vikings' Corin Vale likely out", "is likely out (shoulder)"],
  doubtful: ["Vikings' Corin Vale doubtful", "is doubtful (shoulder)"],
  questionable: ["Vikings' Corin Vale questionable", "is questionable (shoulder)"],
  gtd: ["Vikings' Corin Vale a game-time decision", "is a game-time decision (shoulder)"],
  ir: ["Vikings' Corin Vale on injured reserve", "is on injured reserve (shoulder)"],
  pup: ["Vikings' Corin Vale on PUP list", "is on the PUP list (shoulder)"],
  activated: ["Vikings' Corin Vale activated", "was activated (shoulder)"],
  designated_return: ["Vikings' Corin Vale designated to return", "was designated to return (shoulder)"],
  expected: ["Vikings' Corin Vale expected to play", "is expected to play (shoulder)"],
  probable: ["Vikings' Corin Vale probable", "is probable (shoulder)"],
  dnp: ["Vikings' Corin Vale did not participate", "did not participate (shoulder)"],
  limited: ["Vikings' Corin Vale was a limited participant", "was a limited participant (shoulder)"],
  full: ["Vikings' Corin Vale was a full participant", "was a full participant (shoulder)"],
};

describe("story copy: exact strings per status", () => {
  it("covers every status the templates know", () => {
    expect(Object.keys(EXPECTED_COPY).sort()).toEqual([...STORY_STATUS_KEYS].sort());
  });

  it.each(Object.entries(EXPECTED_COPY))("%s", (status, [headline, says]) => {
    const c = card([row({ status })]);
    expect(c.headline).toBe(headline);
    expect(c.description).toBe(`Sample Wire (@sample_wire) reported Wednesday at 11:20 AM ET that Minnesota's Vale ${says}.`);
  });

  it("the brief's example, with our own wording (no \"will\", no surgery text: the snapshot holds only our status and body-part tag)", () => {
    const c = card([roto({ player: "Andrew Sampleton", playerId: "andrew-sampleton-min", source: { ...ROTO, name: "ESPN" }, postedAt: "2026-12-08T16:20:00.000Z" })]);
    expect(c.headline).toBe("Vikings' Andrew Sampleton out for season");
    expect(c.description).toBe("ESPN reported Tuesday, Dec 8, at 11:20 AM ET that Minnesota's Sampleton is out for the season (shoulder).");
  });

  it("ESPN injury list: \"Seen\", never \"reported\" or \"Posted\"", () => {
    const c = card([espn({ status: "out", spottedAt: "2026-12-10T20:47:00.000Z", summary: "Out (knee)" })]);
    expect(c.headline).toBe("Vikings' Corin Vale out");
    expect(c.description).toBe("Seen on ESPN's injury list Thursday at 3:47 PM ET: Minnesota's Vale, Out (knee).");
    expect(c.description).not.toMatch(/reported|posted/i);
  });

  it("X/RSS with no stored publish time: says so, and when we spotted it", () => {
    const c = card([roto({ status: "questionable", postedAt: null, summary: "Questionable" })]);
    expect(c.description).toBe(
      "RotoWire reported that Minnesota's Vale is questionable. We spotted it Wednesday at 11:24 AM ET; it has no stored publish time.");
  });

  it("no body-part tag: nothing in brackets", () => {
    expect(card([row({ status: "doubtful", summary: "Doubtful" })]).description)
      .toBe("Sample Wire (@sample_wire) reported Wednesday at 11:20 AM ET that Minnesota's Vale is doubtful.");
  });

  it("another source: names and times listed, nothing about independence", () => {
    const c = card([
      row({ status: "out" }),
      roto({ status: "out", postedAt: "2026-12-09T18:00:00.000Z" }),
      espn({ status: "out", spottedAt: "2026-12-10T20:47:00.000Z" }),
    ]);
    expect(c.description).toBe(
      "Sample Wire (@sample_wire) reported Wednesday at 11:20 AM ET that Minnesota's Vale is out (shoulder)."
      + " Same status from RotoWire (posted Wednesday at 1:00 PM ET) and ESPN injury list (seen Thursday at 3:47 PM ET).");
    expect(c.description).not.toMatch(/independ|confirm|corroborat/i);
  });

  it("more than three other sources: three by name, then \"N more\"", () => {
    const others = ["a", "b", "c", "d"].map((h, i) => row({
      status: "out", sourceId: `x_${h}`, source: { ...WIRE, id: `x_${h}`, name: h.toUpperCase(), handle: h },
      postedAt: `2026-12-09T1${7 + i}:00:00.000Z`,
    }));
    const c = card([row({ status: "out" }), ...others]);
    expect(c.description).toContain(" Same status from @a (posted Wednesday at 12:00 PM ET), @b (posted Wednesday at 1:00 PM ET), @c (posted Wednesday at 2:00 PM ET) and 1 more.");
    expect(c.also).toHaveLength(4);
  });

  it("prior status: which source had it, and when", () => {
    const c = card([
      espn({ status: "questionable", spottedAt: "2026-12-08T21:00:00.000Z" }),
      row({ status: "out_season" }),
    ]);
    expect(c.description).toBe(
      "Sample Wire (@sample_wire) reported Wednesday at 11:20 AM ET that Minnesota's Vale is out for the season (shoulder)."
      + " Before that, ESPN injury list had Vale as Questionable (seen Tuesday, Dec 8, at 4:00 PM ET).");
  });

  it("no extra sentence when the data has nothing to add", () => {
    const c = card([row({ status: "out" })]);
    expect(c.description.split(". ").length).toBe(1);
    expect(c.also).toEqual([]);
    expect(c.prior).toBeNull();
  });

  it("an unknown status key prints its label, never a guess", () => {
    const c = card([row({ status: "suspended", statusLabel: "Suspended", summary: "Suspended" })]);
    expect(c.headline).toBe("Vikings' Corin Vale status: Suspended");
    expect(c.description).toContain("that Minnesota's Vale has the status Suspended.");
  });

  it("team words: nickname possessive, city possessive (s-ending names take an apostrophe only)", () => {
    const c = card([row({ team: "LV", status: "out" })]);
    expect(c.headline).toBe("Raiders' Corin Vale out");
    expect(c.description).toContain("that Las Vegas' Vale is out");
    expect(card([row({ team: "SF", status: "out" })]).headline).toBe("49ers' Corin Vale out");
  });

  it("surnames: multi-word surnames kept, suffixes dropped", () => {
    expect(storySurname("Andrew Van Sample")).toBe("Van Sample");
    expect(storySurname("Marvin Fixture Jr.")).toBe("Fixture");
    expect(storySurname("Kenneth Mock III")).toBe("Mock");
    expect(storySurname("Amon-Ra St. Sample")).toBe("St. Sample");
    expect(storySurname("Fixture")).toBe("Fixture");
  });

  it("weekday alone, except the window's first and last weekday (Tuesday here) also print the date", () => {
    expect(storyWhen("2026-12-09T16:20:00.000Z", WIN)).toBe("Wednesday at 11:20 AM ET");
    expect(storyWhen("2026-12-08T16:20:00.000Z", WIN)).toBe("Tuesday, Dec 8, at 11:20 AM ET");
    expect(storyWhen("2026-12-13T18:00:00.000Z", WIN)).toBe("Sunday at 1:00 PM ET");
  });
});

/* ── Banned words ──────────────────────────────────────────────────────── */

/**
 * Never in a headline or description. The status labels "Likely out" and
 * "Expected to play" are what a source said; they are removed before the scan
 * and are the only place "likely" / "expected" may appear.
 */
const BANNED = /\b(?:broke|breaking|first|scoop|exclusive|expected|expects?|likely|should|will|could|would|may|might|boost|impact\w*|predict\w*|project\w*|verified|strong\w*|corroborat\w*|independent\w*|confirm\w*|official(?:ly)?)\b/i;
const STATUS_LABEL_ALLOWED = /\b(?:likely out|expected to play)\b/gi;

function allCards(): DemoStoryCard[] {
  const out: DemoStoryCard[] = [];
  for (const status of STORY_STATUS_KEYS) {
    out.push(card([row({ status })]));
    out.push(card([roto({ status, postedAt: null })]));
    out.push(card([espn({ status })]));
    out.push(card([row({ status, sourceId: TEAM.id, source: TEAM, lifecycle: "Official" })]));
    out.push(card([
      espn({ status: "questionable", spottedAt: "2026-12-08T21:00:00.000Z" }),
      row({ status }),
      roto({ status, postedAt: "2026-12-09T18:00:00.000Z" }),
      espn({ status, spottedAt: "2026-12-10T20:47:00.000Z" }),
    ]));
    for (const prior of STORY_STATUS_KEYS.filter((k) => k !== status)) {
      out.push(card([row({ status: prior, postedAt: "2026-12-08T20:00:00.000Z" }), roto({ status })]));
    }
  }
  return out;
}

describe("story copy: practice participation", () => {
  it("Full, Limited and Did not practice say participant / participate, never \"practiced\" (a source may mean a walkthrough)", () => {
    for (const status of ["full", "limited", "dnp"]) {
      for (const c of [card([row({ status })]), card([roto({ status, postedAt: null })]), card([row({ status: "questionable", postedAt: "2026-12-08T20:00:00.000Z" }), roto({ status })])]) {
        expect(`${c.headline} ${c.description}`).not.toMatch(/practiced|in practice|did not practice/i);
      }
    }
  });
});

describe("status display names (demo pages only; parser labels unchanged)", () => {
  it.each([
    ["dnp", "Did not practice", "Did not participate"],
    ["full", "Full practice", "Full participant"],
    ["limited", "Limited practice", "Limited participant"],
  ])("%s: %s → %s", (status, stored, shown) => {
    expect(demoStatusDisplay({ status, statusLabel: stored })).toBe(shown);
    expect(demoSummaryDisplay({ status, statusLabel: stored, summary: `${stored} (knee)` })).toBe(`${shown} (knee)`);
    expect(demoSummaryDisplay({ status, statusLabel: stored, summary: stored })).toBe(shown);
  });

  it("every other status prints its stored label; only these three are renamed", () => {
    expect(Object.keys(DEMO_STATUS_DISPLAY).sort()).toEqual(["dnp", "full", "limited"]);
    for (const status of STORY_STATUS_KEYS.filter((k) => !(k in DEMO_STATUS_DISPLAY))) {
      expect(demoStatusDisplay({ status, statusLabel: LABEL[status] })).toBe(LABEL[status]);
      expect(demoSummaryDisplay({ status, statusLabel: LABEL[status], summary: `${LABEL[status]} (knee)` })).toBe(`${LABEL[status]} (knee)`);
    }
  });

  it("prior-status sentence uses the display name; the card keeps the stored label as data", () => {
    const c = card([
      row({ status: "dnp", postedAt: "2026-12-09T16:00:00.000Z" }),
      roto({ status: "questionable", postedAt: "2026-12-10T16:00:00.000Z" }),
    ]);
    expect(c.description).toContain("Before that, @sample_wire had Vale as Did not participate (posted Wednesday at 11:00 AM ET).");
    expect(c.prior?.statusLabel).toBe("Did not practice");
    const f = card([row({ status: "full", postedAt: "2026-12-09T16:00:00.000Z" }), roto({ status: "out" })]);
    expect(f.description).toContain("had Vale as Full participant (");
    expect(card([row({ status: "limited", postedAt: "2026-12-09T16:00:00.000Z" }), roto({ status: "out" })]).description).toContain("had Vale as Limited participant (");
  });

  it("no headline or description says \"practice\" for these statuses, as the current or the prior status", () => {
    for (const status of ["dnp", "full", "limited"]) {
      for (const c of [card([row({ status })]), card([row({ status, postedAt: "2026-12-08T20:00:00.000Z" }), roto({ status: "out" })])]) {
        expect(`${c.headline} ${c.description}`).not.toMatch(/practice/i);
      }
    }
  });
});

describe("story copy: banned words", () => {
  const cards = allCards();

  it("builds every status × source kind × extra-sentence combination", () => {
    expect(cards.length).toBe(STORY_STATUS_KEYS.length * (5 + STORY_STATUS_KEYS.length - 1));
  });

  it("no headline or description uses a banned word", () => {
    const hits: string[] = [];
    for (const c of cards) {
      for (const text of [c.headline, c.description]) {
        const scrubbed = text.replace(STATUS_LABEL_ALLOWED, " ").replace(/Minnesota Vikings/g, " ");
        const m = scrubbed.match(BANNED);
        if (m) hits.push(`${m[0]} in: ${text}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("the scan catches each banned word (it is not vacuous)", () => {
    for (const w of ["broke", "first to report", "scoop", "exclusive", "expected", "likely", "should", "will", "could", "boost", "impact", "Verified", "Strong", "Corroborated"]) {
      expect(`X ${w} Y`.replace(STATUS_LABEL_ALLOWED, " ")).toMatch(BANNED);
    }
    expect("is likely out".replace(STATUS_LABEL_ALLOWED, " ")).not.toMatch(BANNED);
  });

  it("chips: never Verified, Strong or Corroborated; one source is never \"N sources\"", () => {
    for (const c of cards) {
      expect(c.chip ?? "").not.toMatch(/verified|strong|corroborat/i);
      if (c.sourceCount < 2) expect(c.chip ?? "").not.toMatch(/sources/);
    }
  });
});

/* ── Card shape and order ──────────────────────────────────────────────── */

describe("story card: rows, chip and tier", () => {
  it("timeline: every row, oldest first by posted time, else seen time", () => {
    const a = espn({ id: "a", status: "questionable", spottedAt: "2026-12-09T15:00:00.000Z" });
    const b = row({ id: "b", status: "questionable", postedAt: "2026-12-09T14:00:00.000Z", spottedAt: "2026-12-09T19:00:00.000Z" });
    const c = roto({ id: "c", status: "out", postedAt: null, spottedAt: "2026-12-10T12:00:00.000Z" });
    const s = card([c, a, b]);
    expect(s.timeline.map((r) => r.id)).toEqual(["b", "a", "c"]); // b posted 9:00, before a seen 10:00
    expect(s.status).toBe("out");
    expect(s.primary.id).toBe("c");
    expect(s.prior?.id).toBe("a");
  });

  it("primary = earliest row of the current run; also = one row per other source; same source twice counts once", () => {
    const s = card([
      row({ id: "p1", status: "out", postedAt: "2026-12-09T14:00:00.000Z" }),
      row({ id: "p2", status: "out", postedAt: "2026-12-09T15:00:00.000Z" }),
      roto({ id: "r1", status: "out", postedAt: "2026-12-09T16:00:00.000Z" }),
    ]);
    expect(s.primary.id).toBe("p1");
    expect(s.also.map((r) => r.id)).toEqual(["r1"]);
    expect(s.sourceCount).toBe(2);
    expect(s.chip).toBe("2 sources");
    expect(s.tier).toBe(0);
  });

  it("a status change ends the run: earlier rows of the same status are history, not sources", () => {
    const s = card([
      roto({ id: "old", status: "out", postedAt: "2026-12-08T20:00:00.000Z" }),
      espn({ id: "mid", status: "questionable", spottedAt: "2026-12-09T12:00:00.000Z" }),
      row({ id: "now", status: "out", postedAt: "2026-12-10T14:00:00.000Z" }),
    ]);
    expect(s.sourceCount).toBe(1);
    expect(s.chip).toBe("Reported");
    expect(s.prior?.id).toBe("mid");
    expect(s.timeline).toHaveLength(3);
  });

  it("chips: Official from a team source; one X/RSS source is Reported; ESPN alone has none and is tier 3", () => {
    expect(card([row({ sourceId: TEAM.id, source: TEAM, lifecycle: "Official" })])).toMatchObject({ chip: "Official", tier: 1 });
    expect(card([row({})])).toMatchObject({ chip: "Reported", tier: 0 });
    expect(card([roto({ postedAt: null })])).toMatchObject({ chip: "Reported", tier: 2 });
    expect(card([espn({})])).toMatchObject({ chip: null, lifecycle: null, tier: 3 });
  });

  it("ESPN plus one more source is \"2 sources\", never stronger", () => {
    const s = card([espn({ status: "out" }), roto({ status: "out", postedAt: null })]);
    expect(s.chip).toBe("2 sources");
    expect(s.tier).toBe(0);
  });
});

describe("home order", () => {
  const player = (id: string, rows: DemoHomeRow[]) => rows.map((r) => ({ ...r, playerId: id, player: `${id} Fixture` }));

  it("lead = most sources, then the longest timeline; never an ESPN-only card", () => {
    const cards = buildStoryCards([
      ...player("two-src", [row({ status: "out" }), roto({ status: "out" })]),
      ...player("long", [espn({ status: "questionable", spottedAt: "2026-12-08T20:00:00.000Z" }), row({ status: "doubtful", postedAt: "2026-12-09T10:00:00.000Z" }), row({ status: "out", postedAt: "2026-12-10T10:00:00.000Z" })]),
      ...player("espn-many", [espn({ status: "questionable", spottedAt: "2026-12-08T20:00:00.000Z" }), espn({ status: "out", spottedAt: "2026-12-09T20:00:00.000Z" })]),
    ], WIN);
    expect(pickLeadCard(cards)?.playerId).toBe("two-src");

    const tie = buildStoryCards([
      ...player("short", [row({ status: "out", postedAt: "2026-12-11T10:00:00.000Z" })]),
      ...player("long", [row({ status: "questionable", postedAt: "2026-12-08T20:00:00.000Z" }), row({ status: "out", postedAt: "2026-12-09T10:00:00.000Z" })]),
    ], WIN);
    expect(pickLeadCard(tie)?.playerId).toBe("long");

    expect(pickLeadCard(buildStoryCards(player("e", [espn({})]), WIN))).toBeNull();
  });

  it("grid: tier, then most sources, then newest", () => {
    const cards = buildStoryCards([
      ...player("official", [row({ sourceId: TEAM.id, source: TEAM, lifecycle: "Official", postedAt: "2026-12-12T10:00:00.000Z" })]),
      ...player("reported-old", [row({ postedAt: "2026-12-09T10:00:00.000Z" })]),
      ...player("reported-new", [row({ postedAt: "2026-12-11T10:00:00.000Z" })]),
      ...player("two-src", [row({ postedAt: "2026-12-08T20:00:00.000Z" }), roto({ postedAt: "2026-12-08T21:00:00.000Z" })]),
      ...player("no-posted", [roto({ postedAt: null, spottedAt: "2026-12-12T12:00:00.000Z" })]),
      ...player("espn", [espn({ spottedAt: "2026-12-12T13:00:00.000Z" })]),
    ], WIN);
    expect(cards.map((c) => c.playerId)).toEqual(["two-src", "reported-new", "reported-old", "official", "no-posted", "espn"]);
  });
});
