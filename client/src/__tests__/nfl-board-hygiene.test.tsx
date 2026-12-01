/**
 * NFL board hygiene, pinned with the prod cards that prompted each rule
 * (edgesetter.net/nfl, captured 2026-12-01):
 *
 *   1. In-game injury recaps rendered as a current status. Cody Simon (ARI) and
 *      Walker Little (JAX) carried ESPN's "Out" from a note that says he
 *      "exited ... will not return" / was ruled out "for the rest of Sunday's
 *      contest", a day after that game went final — OUT badge, "Reported out".
 *   2. Literal filler: "What happened: out" (3 cards), "<player> update changed
 *      the availability read." (2), "Watch next: Early market reaction" (17),
 *      "Watch next: Reported out" (5) and "ES Agents verified" (1).
 *   3. "DEN operator note" (139 events) and "Devon Key operator note", whose
 *      only fact is "DEN — coaching change".
 */
import { describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { buildBoardSituations, type BoardGameInput, type BoardSituation } from "@/lib/boardSituations";
import {
  isCoachingLabelOperatorNote,
  isInGameInjuryRecap,
  withdrawFinishedInGameDesignations,
} from "@/lib/boardStoryGame";
import { canonicalSituationToBoardSituation } from "@/lib/situationAdapters";
import type { CanonicalSituation } from "@/lib/situationsApi";
import { toSituationRowData, toSituationStoryCardData } from "@/components/board/boardAdapters";
import { SituationStoryCard } from "@/components/board/SituationStoryCard";

const NOW = Date.parse("2026-12-01T09:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

/* ── Prod text, verbatim ─────────────────────────────────────────────────── */

const SIMON =
  "Simon exited the second quarter of Sunday's contest after sustaining a shoulder injury. The linebacker will not return for the second half of Sunday's game, leaving another linebacker to fulfill his special teams obligations.";
const LITTLE =
  "Little injured his knee in the second half and went to the locker room to be evaluated by medical staff, who have ruled out the sixth-year offensive lineman for the rest of Sunday's contest. In little's absence, Cole Van Lanen has shifted from right tackle to left, with Daniel Faalele now in the game at right tackle.";
const WATSON =
  "Watson sustained what coach Todd Monken described as a \"significant\" knee injury during the fourth quarter of Sunday night's 16-13 loss to the Raiders, and it's now confirmed that the QB will miss the remainder of the season, with a lengthy recovery period ahead.";
const LOVELAND =
  "Though there were initial fears that Loveland could be IR-bound, Larry Mayer of the Bears' official site relayed Friday that the tight end is viewed as week-to week. It seems safe to say that Loveland will be out this coming Sunday, at a minimum.";
const WAXTER =
  "Waxter will not suit up for Sunday's game while attending to a personal matter.";

/* ── Fixtures, prod-shaped ───────────────────────────────────────────────── */

function game(overrides: Partial<BoardGameInput> & { id: string; league?: string }) {
  return {
    league: "NFL",
    away_team: "WSH",
    home_team: "ARI",
    status: "final",
    game_time: hoursAgo(36),
    ...overrides,
  } as BoardGameInput & { id: string; league: string };
}

/** An adapted NFL injury signal, as adaptToNFLSignal hands it to the board. */
function injury(overrides: Record<string, unknown> = {}) {
  return {
    id: "sig-simon",
    type: "injury",
    team: "ARI",
    player: "Cody Simon",
    headline: "Cody Simon (Shoulder) — OUT",
    detail: SIMON,
    why_it_matters: "Cody Simon is a confirmed scratch — direct market impact expected.",
    verdict: "likely",
    confidence: 84,
    source_count: 1,
    injuryDesignation: "OUT",
    injuryDesignationSource: "api:espn:NFL:payload.designation",
    timestamp: "10h ago",
    isoTimestamp: hoursAgo(10),
    ...overrides,
  };
}

const rows = (signals: object[]) =>
  buildBoardSituations({ league: "NFL", games: [], signals: signals as never[], allGames: [] })
    .filter((s) => s.kind === "signal");

const storyOf = (situation: BoardSituation) => toSituationStoryCardData(toSituationRowData(situation), []);

const designationOf = (situation: BoardSituation) =>
  (situation.signal as { injuryDesignation?: string } | undefined)?.injuryDesignation;

/* ── 1. in-game recaps ───────────────────────────────────────────────────── */

describe("1. an in-game recap's OUT stops being a status once that game is final", () => {
  it("recognizes the two prod recaps", () => {
    expect(isInGameInjuryRecap(SIMON)).toBe(true);
    expect(isInGameInjuryRecap(LITTLE)).toBe(true);
    expect(isInGameInjuryRecap("He exited Sunday's game in the third quarter.")).toBe(true);
    expect(isInGameInjuryRecap("Smith hurt his ankle and will not return.")).toBe(true);
  });

  it("does not read a real status, a pregame note or a practice note as a recap", () => {
    expect(isInGameInjuryRecap(WATSON)).toBe(false); // "remainder of the season"
    expect(isInGameInjuryRecap(LOVELAND)).toBe(false);
    expect(isInGameInjuryRecap(WAXTER)).toBe(false);
    expect(isInGameInjuryRecap("out")).toBe(false);
    expect(isInGameInjuryRecap("inactive")).toBe(false);
    expect(isInGameInjuryRecap("He did not return to practice Thursday.")).toBe(false);
    expect(isInGameInjuryRecap("He exited practice early on Wednesday.")).toBe(false);
    // The game noun must sit in the same sentence as the verb.
    expect(isInGameInjuryRecap("He exited early. The game resumes Sunday.")).toBe(false);
  });

  it("withdraws the designation when the team's last game is final", () => {
    const [simon] = rows([injury()]);
    const [after] = withdrawFinishedInGameDesignations([simon], [game({ id: "WSH@ARI" })]);
    expect(designationOf(simon)).toBe("OUT");
    expect(designationOf(after)).toBeUndefined();
    // The story itself stays where it was ranked.
    expect(after.id).toBe(simon.id);
    expect(after.lane).toBe(simon.lane);
    expect(after.score).toBe(simon.score);
  });

  it("prints no OUT badge and no 'Reported out' on the withdrawn card", () => {
    const [simon] = rows([injury()]);
    const [after] = withdrawFinishedInGameDesignations([simon], [game({ id: "WSH@ARI" })]);
    const story = storyOf(after);
    expect(story.injuryDesignation).toBeUndefined();
    expect(JSON.stringify(story)).not.toMatch(/Reported out/i);
    render(<SituationStoryCard story={story} />);
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/\bOUT\b/);
    expect(text).not.toMatch(/Reported out/i);
    // The recap describes the finished game, so it is not the deck either.
    expect(story.dek).toBeUndefined();
    expect(text).not.toContain("Simon exited the second quarter");
    cleanup();
  });

  it("keeps the designation while the game is still being played", () => {
    const [simon] = rows([injury()]);
    const [after] = withdrawFinishedInGameDesignations([simon], [game({ id: "WSH@ARI", status: "live", game_time: hoursAgo(12) })]);
    expect(designationOf(after)).toBe("OUT");
  });

  it("keeps the designation when no game of the team's kicked off within 72h before the report", () => {
    const [simon] = rows([injury()]);
    const stale = game({ id: "old", game_time: hoursAgo(10 + 80) });
    const later = game({ id: "next", status: "scheduled", game_time: hoursAgo(-200) });
    const [after] = withdrawFinishedInGameDesignations([simon], [stale, later]);
    expect(designationOf(after)).toBe("OUT");
  });

  it("only touches recaps: Watson's season-ending report keeps its OUT", () => {
    const [watson] = rows([injury({ id: "sig-watson", team: "CLE", player: "Deshaun Watson", headline: "Deshaun Watson (Knee) — OUT", detail: WATSON })]);
    const [after] = withdrawFinishedInGameDesignations([watson], [game({ id: "CLE@LV", home_team: "LV", away_team: "CLE" })]);
    expect(designationOf(after)).toBe("OUT");
  });

  it("does not place a story on another team's or another league's game", () => {
    const [simon] = rows([injury()]);
    const otherTeam = game({ id: "TEN@JAX", away_team: "TEN", home_team: "JAX" });
    const otherLeague = game({ id: "nba", league: "NBA", away_team: "WSH", home_team: "ARI" });
    expect(designationOf(withdrawFinishedInGameDesignations([simon], [otherTeam, otherLeague])[0])).toBe("OUT");
  });
});

/* ── 2. filler ───────────────────────────────────────────────────────────── */

describe("2. a field with no specific content is omitted", () => {
  it("omits 'What happened' when the note is only a designation word", () => {
    for (const note of ["out", "inactive", "Questionable."]) {
      const [row] = rows([injury({ id: `sig-${note}`, player: "James Neal III", team: "HOU", headline: "James Neal III (Undisclosed) — OUT", detail: note })]);
      const story = storyOf(row);
      expect(story.whatHappened).toBeUndefined();
    }
  });

  it("omits 'What happened' instead of the availability-read template on a long report", () => {
    const [row] = rows([injury()]);
    const story = storyOf(row);
    expect(story.whatHappened).toBeUndefined();
    expect(JSON.stringify(story)).not.toMatch(/changed the availability read/);
    expect(story.dek).toContain("Simon exited the second quarter");
  });

  it("keeps a short, specific What happened", () => {
    const [row] = rows([injury({ detail: "Limited in Thursday's practice with a shoulder injury." })]);
    expect(storyOf(row).whatHappened).toMatch(/Limited in Thursday's practice/);
  });

  it("prints neither 'What happened' nor 'Watch next' tiles when both are empty", () => {
    const [row] = rows([injury({ detail: "out", player: "Anthony Lucas", team: "DET", headline: "Anthony Lucas (Undisclosed) — OUT" })]);
    render(<SituationStoryCard story={storyOf(row)} />);
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("What happened");
    expect(text).not.toContain("Watch next");
    expect(text).not.toMatch(/Reported out/i);
    cleanup();
  });

  it("does not put 'Early market reaction' under Watch next on a line move", () => {
    const [move] = buildBoardSituations({
      league: "NFL",
      games: [],
      allGames: [],
      signals: [{
        id: "sig-total", type: "line_move", team: "PHI", opponent: "ARI",
        headline: "PHI: 36.5 → 38.5 — market movement", detail: "Line moved 2 points up from open.",
        verdict: "likely", confidence: 70, source_count: 1,
        lineMovement: { open: "36.5", current: "38.5", note: "Moved +2 pts" },
        timestamp: "9h ago", isoTimestamp: hoursAgo(9),
      }] as never[],
    }).filter((s) => s.kind === "signal");
    const story = storyOf(move);
    expect(story.watchNext).toBeUndefined();
  });
});

/* ── 3. coaching-label operator notes ────────────────────────────────────── */

function operatorNote(overrides: Partial<CanonicalSituation>): BoardSituation {
  return canonicalSituationToBoardSituation({
    id: "sit_662a266ffd72d6e98f848393",
    title: "DEN operator note",
    summary: "DEN — coaching change",
    sport: "football",
    league: "NFL",
    teams: ["DEN"],
    players: [],
    situationType: "operator_note",
    lifecycleState: "escalating",
    lifecycleExplanation: "",
    confidence: 55,
    confidenceLabel: "medium",
    confidenceFactors: {
      scores: { source_reliability: 12, independent_confirmations: 0, market_alignment: 0, validator_agreement: 7, official_confirmation: 0, freshness: 10, contradiction_penalty: 0 },
      whyConfidenceIncreased: [], whyConfidenceDecreased: [], evidenceThatMattersMost: [], whatRemainsUncertain: [],
    },
    severity: "medium",
    escalationScore: 60,
    timingPressure: "low",
    operationalVisibilityScore: 90,
    lastUpdatedAt: hoursAgo(53),
    firstSeenAt: hoursAgo(900),
    evidenceCount: 139,
    sourceCount: 2,
    latestEvidence: [],
    stateHistoryPreview: [],
    confidenceHistoryPreview: [],
    replayHash: "r",
    ...overrides,
  } as CanonicalSituation);
}

describe("3. an operator note whose only fact is a coaching label is hidden", () => {
  it("hides the prod shapes", () => {
    expect(isCoachingLabelOperatorNote(operatorNote({}))).toBe(true);
    expect(isCoachingLabelOperatorNote(operatorNote({ title: "Devon Key operator note", players: ["Devon Key"] }))).toBe(true);
    expect(isCoachingLabelOperatorNote(operatorNote({ title: "Monday Press Conference operator note", summary: "Monday Press Conference (SEA) — coaching change" }))).toBe(true);
    expect(isCoachingLabelOperatorNote(operatorNote({ title: "SEA operator note", summary: "SEA — coaching hire" }))).toBe(true);
  });

  it("keeps a note that says anything besides the label", () => {
    expect(isCoachingLabelOperatorNote(operatorNote({ title: "PHI operator note", summary: "Player (PHI) — eligibility ruling: cleared to play" }))).toBe(false);
    expect(isCoachingLabelOperatorNote(operatorNote({ title: "DEN operator note", summary: "DEN — coaching change: Vance Joseph named interim head coach" }))).toBe(false);
    expect(isCoachingLabelOperatorNote(operatorNote({ title: "Broncos fire defensive coordinator", summary: "DEN — coaching change" }))).toBe(false);
  });

  it("never touches a signal row", () => {
    const [row] = rows([injury({ headline: "DEN operator note", detail: "DEN — coaching change" })]);
    expect(isCoachingLabelOperatorNote(row)).toBe(false);
  });
});
