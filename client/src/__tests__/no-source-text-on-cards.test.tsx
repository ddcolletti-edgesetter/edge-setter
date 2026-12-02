/**
 * No text copied from a source prints on a card, row, lead, drawer or story.
 *
 * Prod /nfl, 2026-12-02: the Colston Loveland card (CHI, knee) printed ESPN's
 * injury `notes` paragraph as its body: "Though there were initial fears that
 * Loveland could be IR-bound, ...". It reached the page as the signal's
 * `body`, which every adapter copied into `detail` and the homepage copied
 * into `currentRead`.
 *
 * Rule (lib/sourceText): a card prints only facts built from structured
 * fields (story type, player, team, body part, designation). The feed's prose
 * is carried as `sourceText` for classifiers and never rendered.
 *
 * Two checks per surface:
 * 1. no five-word run of the source paragraph appears anywhere in the output;
 * 2. the guard: no rendered text node is longer than 25 words unless it is
 *    one of the templates listed in TEMPLATE_TEXT.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render, waitFor } from "@testing-library/react";

import {
  adaptToCFBSignal,
  adaptToNFLSignal,
  adaptToV2Signal,
  fetchSignals,
  type LiveSignal,
} from "@/lib/signalsApi";
import { buildBoardSituations } from "@/lib/boardSituations";
import { toSituationRowData, toSituationStoryCardData } from "@/components/board/boardAdapters";
import { SituationStoryCard } from "@/components/board/SituationStoryCard";
import { SituationRow } from "@/components/board/SituationRow";
import { FeaturedSituation } from "@/components/board/FeaturedSituation";
import { BoardSignalRail } from "@/components/BoardSignalRail";
import { SignalDetailDrawer } from "@/components/SignalDetailDrawer";
import { adaptSignalToSituation, fetchLiveGamesForSituations } from "@/lib/intelligenceSituationsApi";
import { RENDERED_TEXT_WORD_LIMIT, structuredSignalDetail, wordCount } from "@/lib/sourceText";
import LiveIntelligenceHome from "@/pages/LiveIntelligenceHome";
import { useAuth } from "@/context/AuthContext";

vi.mock("@/context/AuthContext", () => ({ useAuth: vi.fn() }));
vi.mock("@/lib/signalsApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/signalsApi")>();
  return { ...actual, fetchSignals: vi.fn() };
});
vi.mock("@/lib/intelligenceSituationsApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/intelligenceSituationsApi")>();
  return { ...actual, fetchLiveGamesForSituations: vi.fn() };
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

/** The prod ESPN `notes` text, verbatim. */
const LOVELAND_NOTES =
  "Though there were initial fears that Loveland could be IR-bound, Larry Mayer of the Bears' official site relayed Friday that the tight end is viewed as week-to week. It seems safe to say that Loveland will be out this coming Sunday, at a minimum, but he could be available for 9-2 Chicago's stretch run. While he's sidelined, Sam Roush, who caught all five of his targets for 31 yards after Loveland was limited to seven snaps in this past Thursday's win over the Lions, is slated to serve as the team's primary pass-catching TE.";

/**
 * The same paragraph minus "week-to week": the homepage already hides a story
 * whose feed text fails hasCleanPublicText, and "WEEK-TO WEEK" matches its
 * malformed-matchup pattern (X-Y-X). So on prod the homepage dropped this
 * story outright; the homepage check needs text that passes and renders.
 */
const HOME_NOTES = LOVELAND_NOTES.replace("viewed as week-to week", "viewed as a weekly decision");

/** A Rotowire-style CFB blurb: the other long-body feed on prod. */
const CFB_BLURB =
  "Smith (ankle) did not practice Tuesday and is considered day-to-day ahead of Saturday's conference title game, according to the school's beat writers, who noted he was seen in a walking boot after the session and that the coaching staff declined to give a timeline.";

const now = new Date().toISOString();

function loveland(over: Partial<LiveSignal> = {}): LiveSignal {
  return {
    id: "a52d45eb-d77e-4ac0-9801-a056150f17b3",
    league: "NFL",
    game_id: null,
    signal_type: "injury_update",
    headline: "Colston Loveland (Knee) — OUT",
    body: LOVELAND_NOTES,
    action_note: "Adjust roster exposure immediately. Line implications for CHI games.",
    why_it_matters: "Colston Loveland is a confirmed scratch — direct market impact expected.",
    team: "CHI",
    player: "Colston Loveland",
    matchup: null,
    sources: [{ name: "ESPN NFL", type: "sports_api" }],
    source_count: 1,
    verdict: "confirmed",
    confidence: 84,
    confirmation_strength: "Corroborated",
    line_movement: null,
    injury_designation: "OUT",
    lineup_status: null,
    weather_note: null,
    betting_relevance: true,
    fantasy_relevance: true,
    score: 60.8,
    score_band: "Watchlist",
    urgency_label: "WATCH",
    urgency_reason: "Actionable signal — monitor for confirmation or market movement",
    trust_label: "Corroborated",
    score_explanation: "Ranked Watchlist (60.8/100): injury update signal type (high-impact category) + OUT designation + betting relevance confirmed.",
    breakdown: { confidenceScore: 17, sourceQualityScore: 12, marketImpactScore: 11, recencyBonus: 12, relevanceScore: 8, contextScore: 0 },
    raw_event_ids: ["2a796f73"],
    signal_time: now,
    created_at: now,
    updated_at: now,
    outcome_id: null,
    injury_designation_source: "api:espn:NFL:payload.designation",
    ...over,
  } as LiveSignal;
}

function cfbSignal(): LiveSignal {
  return loveland({
    id: "cfb-smith",
    league: "CFB",
    headline: "Jalen Smith (Ankle) — injury report",
    body: CFB_BLURB,
    team: "UGA",
    player: "Jalen Smith",
    injury_designation: null,
    injury_designation_source: null,
    why_it_matters: "",
    sources: [{ name: "Rotowire CFB", type: "rss" }],
  });
}

/* ── helpers ──────────────────────────────────────────────────────────────── */

const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Every five-word run of `source`. */
function shingles(source: string, size = 5): string[] {
  const words = normalize(source).split(" ");
  const out: string[] = [];
  for (let i = 0; i + size <= words.length; i++) out.push(words.slice(i, i + size).join(" "));
  return out;
}

function textNodes(root: ParentNode): string[] {
  const walker = document.createTreeWalker(root as Node, NodeFilter.SHOW_TEXT);
  const out: string[] = [];
  while (walker.nextNode()) {
    const tag = walker.currentNode.parentElement?.tagName;
    if (tag === "STYLE" || tag === "SCRIPT") continue;
    const text = (walker.currentNode.textContent ?? "").trim();
    if (text) out.push(text);
  }
  return out;
}

/**
 * Body text over 25 words that is ours: fixed copy, written here, never
 * filled from a feed. A long node not on this list fails the guard.
 */
const TEMPLATE_TEXT: RegExp[] = [];

function expectNoSourceText(root: ParentNode, source: string, where: string) {
  const nodes = textNodes(root);
  const joined = ` ${normalize(nodes.join(" \n "))} `;
  const leaked = shingles(source).filter((run) => joined.includes(` ${run} `));
  expect(leaked, `${where}: source text printed`).toEqual([]);

  const long = nodes.filter((text) => wordCount(text) > RENDERED_TEXT_WORD_LIMIT && !TEMPLATE_TEXT.some((re) => re.test(text)));
  expect(long, `${where}: rendered text over ${RENDERED_TEXT_WORD_LIMIT} words that no template built`).toEqual([]);
}

function boardRow(signal: LiveSignal) {
  const adapted = signal.league === "CFB" ? adaptToCFBSignal(signal) : signal.league === "NFL" ? adaptToNFLSignal(signal) : adaptToV2Signal(signal, signal.league as "NBA" | "MLB");
  const row = buildBoardSituations({ league: signal.league as never, games: [], signals: [adapted] }).find((s) => s.kind === "signal");
  if (!row) throw new Error("no signal row");
  return { adapted, row };
}

/* ── the adapters ────────────────────────────────────────────────────────── */

describe("adapters keep source text out of every display field", () => {
  it("detail is built from structured facts; the feed text is carried only as sourceText", () => {
    for (const adapted of [adaptToNFLSignal(loveland()), adaptToV2Signal(loveland(), "NBA"), adaptToCFBSignal(loveland())]) {
      expect(adapted.detail).toBe("Injury update · Colston Loveland · CHI · Knee · OUT");
      expect(adapted.sourceText).toBe(LOVELAND_NOTES);
    }
    const { row } = boardRow(loveland());
    expect(row.detail).toBe("Injury update · Colston Loveland · CHI · Knee · OUT");
    expect(row.sourceText).toBe(LOVELAND_NOTES);
  });

  it("omits a fact it does not hold: no body part from an RSS title, no withheld designation", () => {
    expect(structuredSignalDetail({ signal_type: "injury_update", headline: "Smith (ankle) day-to-day, per beat writers", player: "Jalen Smith", team: "UGA" }))
      .toBe("Injury update · Jalen Smith · UGA");
    // QUESTIONABLE without an official structured source is not badgeable.
    expect(structuredSignalDetail({ signal_type: "injury_update", headline: "x", player: "A B", team: "UGA", injury_designation: "QUESTIONABLE" }))
      .toBe("Injury update · A B · UGA");
  });

  it("homepage: currentRead is the structured line, never the body", () => {
    const situation = adaptSignalToSituation(loveland());
    expect(situation.currentRead).toBe("Injury update · Colston Loveland · CHI · Knee · OUT");
    expect(JSON.stringify({ ...situation, raw: undefined })).not.toContain("IR-bound");
  });
});

/* ── every rendered surface ───────────────────────────────────────────────── */

describe.each([
  ["NFL Loveland (ESPN notes)", loveland, LOVELAND_NOTES],
  ["CFB Rotowire blurb", cfbSignal, CFB_BLURB],
] as const)("%s: no source text on any surface", (_name, make, source) => {
  it("story card", () => {
    const { row } = boardRow(make());
    const { container } = render(<SituationStoryCard story={toSituationStoryCardData(toSituationRowData(row))} />);
    expectNoSourceText(container, source, "story card");
  });

  it("board row, both copy variants", () => {
    const { row } = boardRow(make());
    for (const copyVariant of ["editorial", "legacy"] as const) {
      const { container } = render(<SituationRow situation={toSituationRowData(row)} copyVariant={copyVariant} />);
      expectNoSourceText(container, source, `board row (${copyVariant})`);
      cleanup();
    }
  });

  it("featured lead, both presentations", () => {
    const { row } = boardRow(make());
    for (const presentation of ["default", "story"] as const) {
      const { container } = render(<FeaturedSituation situation={toSituationRowData(row)} presentation={presentation} league={row.league} />);
      expectNoSourceText(container, source, `featured lead (${presentation})`);
      cleanup();
    }
  });

  it("signal feed rail", () => {
    const { row } = boardRow(make());
    const { container } = render(<BoardSignalRail situations={[row]} />);
    expectNoSourceText(container, source, "signal feed");
  });

  it("signal drawer", () => {
    const signal = make();
    const { adapted } = boardRow(signal);
    render(<SignalDetailDrawer open signal={adapted as never} sport={signal.league as never} onClose={() => {}} />);
    expectNoSourceText(document.body, source, "drawer");
  });
});

describe("homepage", () => {
  it("renders the Loveland signal with none of its source text", async () => {
    vi.mocked(useAuth).mockReturnValue({ email: null, user: null, isPro: false, authLoading: false, login: vi.fn(), logout: vi.fn() } as never);
    vi.mocked(fetchSignals).mockResolvedValue([
      loveland({ game_id: "nfl-game-1", matchup: "Chicago Bears @ Philadelphia Eagles", body: HOME_NOTES, score: 92, confidence: 88, score_band: "Strong" }),
    ]);
    vi.mocked(fetchLiveGamesForSituations).mockResolvedValue([]);
    render(<LiveIntelligenceHome />);
    await waitFor(() => expect(document.body.textContent ?? "").toContain("Loveland"));
    expectNoSourceText(document.body, HOME_NOTES, "homepage");
  });
});
