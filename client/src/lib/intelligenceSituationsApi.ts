import { apiRequest } from "./queryClient";
import { fetchSignals, type LiveSignal } from "./signalsApi";
import { publicGamesForLeague } from "./publicDisplayHygiene";
import { publicConfidenceLabel } from "./storyLanguage";
import { evidenceVerificationLabel, liveSignalDistinctSources } from "./reportCount";
import { designationSourceBacksVerified } from "@shared/injury-designation-source";
import { badgeableInjuryDesignation } from "./injuryDesignation";
import { attachSignalsToGames, makeGameView, makeSignalView, type GameAttachView, type SignalAttachView } from "./signalGameAttachment";
import { structuredSignalDetail } from "./sourceText";
import { plainStoryTitle } from "./plainTitle";
import { deriveVerificationState, evidenceFromLiveSignal, type VerificationStateResult } from "@shared/verification-state";

export type EscalationState =
  | "Monitoring"
  | "Emerging"
  | "Escalating"
  | "Significant"
  | "Confirming"
  | "Official";

export type TimingWindow = "New" | "Developing" | "Widely Known" | "Closing" | "Stale";

export type IntelligenceSituation = {
  id: string;
  /** True when this row is a grouped rollup ("11 line moves") rather than a single signal. Grouped rows must never display a single confidence number — max-of-group against the pipeline's 92 cap produces a constant, not information. */
  isSummary?: boolean;
  league: LiveSignal["league"];
  gameId: string | null;
  signalType: string;
  headline: string;
  currentRead: string;
  whyItMatters: string;
  actionWindow: string;
  subject: {
    team: string | null;
    player: string | null;
    matchup: string | null;
  };
  escalationState: EscalationState;
  /**
   * Pre-computed public verification word ("Verified" / "Escalating" /
   * "Developing") from the shared evidence engine. Computed once in the mapper
   * and reused by both escalationState derivation and downstream display, so
   * every consumer sees the same evidence-grounded word rather than re-deriving
   * it (or falling back to a raw confidence number).
   */
  verification: VerificationStateResult;
  confidence: {
    current: number;
    previous: number | null;
    delta: number | null;
    explanation: string;
  };
  timing: {
    firstSeen: string;
    updatedAt: string;
    freshnessLabel: string;
    window: TimingWindow;
  };
  sources: Array<{
    name: string;
    type: string;
    status: string;
  }>;
  sourceSummary: {
    count: number;
    convergence: string;
  };
  validators: {
    label: string;
    agreement: string;
  };
  timeline: Array<{
    at: string;
    label: string;
    detail: string;
    confidence: number;
    state: EscalationState;
  }>;
  implications: string[];
  marketReaction: {
    open: string | null;
    current: string | null;
    delta: string | null;
    note: string | null;
  } | null;
  priority: number;
  raw: LiveSignal;
};

export type LiveGameSituation = {
  id: string;
  league: "NBA" | "MLB" | "NFL" | "CFB";
  homeTeam: string;
  awayTeam: string;
  gameTime: string | null;
  status: string;
  homeScore: number | null;
  awayScore: number | null;
  activeSituations: number;
  topEscalation: EscalationState | null;
  /**
   * Ids of the situations attached to this game by the shared rule (see
   * situationsForGames). The homepage game cards pick their story from these,
   * so a card can only show a story its own count includes. Optional only for
   * hand-built rows.
   */
  situationIds?: string[];
};

type GamesResponse = {
  games?: Array<{
    id: number | string;
    league?: string | null;
    sport?: string | null;
    home_team?: string | null;
    away_team?: string | null;
    game_time?: string | null;
    status?: string | null;
    home_score?: number | null;
    away_score?: number | null;
    source_game_id?: string | null;
  }>;
};

const escalationRank: Record<EscalationState, number> = {
  Monitoring: 1,
  Emerging: 2,
  Escalating: 3,
  Significant: 4,
  Confirming: 5,
  Official: 6,
};

export async function fetchIntelligenceSituations(league?: string): Promise<IntelligenceSituation[]> {
  const signals = await fetchSignals(league);
  return adaptSignalsToSituations(signals).sort((a, b) => b.priority - a.priority);
}

export type GamesTableRow = NonNullable<GamesResponse["games"]>[number];

/**
 * The league's whole games table, unwindowed — what the boards keep as
 * `allGames`. A story's game is often outside the public slate (yesterday's
 * final, a signal's own game_id), so the finished-game filter in
 * lib/boardStoryGame needs every row, not the 12 the homepage shows. Each row
 * is stamped with `league` because that filter only indexes a team's games
 * when the row says which league it is in.
 */
export async function fetchGamesTable(league: "NBA" | "MLB" | "NFL" | "CFB"): Promise<GamesTableRow[]> {
  const res = await apiRequest("GET", `/api/v2/games?league=${league}`);
  const data = (await res.json()) as GamesResponse;
  return (data.games ?? []).map((game) => ({ ...game, league: game.league ?? league }));
}

/**
 * @param table The league's rows from {@link fetchGamesTable}, when the caller
 *   already has them, so the homepage fetches each league once per refresh.
 */
export async function fetchLiveGamesForSituations(
  league: "NBA" | "MLB" | "NFL" | "CFB",
  situations: IntelligenceSituation[],
  table?: GamesTableRow[],
): Promise<LiveGameSituation[]> {
  const rows = table ?? await fetchGamesTable(league);
  const games = publicGamesForLeague(rows, league);

  // Attached against the whole public slate, not the 12 shown: "exactly one
  // game fits" is a claim about every game the team has on the board.
  const attached = situationsForGames(situations, games, league);

  return games.slice(0, 12).map((game, index) => {
    const id = String(game.id ?? game.source_game_id ?? "");
    const gameSituations = attached[index];
    const topEscalation = gameSituations
      .map((situation) => situation.escalationState)
      .sort((a, b) => escalationRank[b] - escalationRank[a])[0] ?? null;

    return {
      id,
      league,
      homeTeam: game.home_team ?? "TBD",
      awayTeam: game.away_team ?? "TBD",
      gameTime: game.game_time ?? null,
      status: normalizeGameStatus(game.status),
      homeScore: game.home_score ?? null,
      awayScore: game.away_score ?? null,
      activeSituations: gameSituations.length,
      topEscalation,
      situationIds: gameSituations.map((situation) => situation.id),
    };
  });
}

/** The other side of "AWAY @ HOME" / "A vs B" from `team`, or null. */
function opponentFromSituationMatchup(matchup: string | null, team: string | null): string | null {
  if (!matchup) return null;
  const sides = matchup.split(/\s+@\s+|\s+vs\.?\s+|\s+at\s+/i).map((side) => side.trim()).filter(Boolean);
  if (sides.length !== 2) return null;
  const norm = (value: string | null) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!team) return null;
  if (norm(sides[0]) === norm(team)) return sides[1];
  if (norm(sides[1]) === norm(team)) return sides[0];
  return null;
}

export function situationAttachView(situation: IntelligenceSituation): SignalAttachView {
  const team = situation.subject.team;
  return makeSignalView({
    gameId: situation.gameId,
    team,
    opponent: opponentFromSituationMatchup(situation.subject.matchup, team),
    time: situation.timing?.firstSeen,
  });
}

export function gamesRowAttachView(game: {
  id?: unknown;
  source_game_id?: unknown;
  away_team?: string | null;
  home_team?: string | null;
  away_team_name?: string | null;
  home_team_name?: string | null;
  game_time?: unknown;
}): GameAttachView {
  return makeGameView({
    ids: [game.id, game.source_game_id],
    away: [game.away_team, game.away_team_name],
    home: [game.home_team, game.home_team_name],
    start: game.game_time,
  });
}

/**
 * Situations grouped under the games they belong to, one array per game in
 * the order of `games`, by the shared rule in lib/signalGameAttachment. It
 * replaced a substring match that put a Mavericks injury on SAS @ MIL because
 * "Marcus Sasser" contains "sas".
 */
export function situationsForGames<G extends Parameters<typeof gamesRowAttachView>[0]>(
  situations: readonly IntelligenceSituation[],
  games: readonly G[],
  league?: string | null,
): IntelligenceSituation[][] {
  return attachSignalsToGames(situations, games, situationAttachView, gamesRowAttachView, league);
}

export function adaptSignalsToSituations(
  signals: LiveSignal[],
  previousConfidenceById: Record<string, number | undefined> = {},
): IntelligenceSituation[] {
  const canonical = new Map<string, LiveSignal>();

  for (const signal of signals) {
    const key = canonicalSignalKey(signal);
    const current = canonical.get(key);
    if (!current || signalCredibilityRank(signal) > signalCredibilityRank(current)) {
      canonical.set(key, signal);
    }
  }

  return Array.from(canonical.values()).map((signal) => adaptSignalToSituation(signal, previousConfidenceById[signal.id]));
}

export function adaptSignalToSituation(
  signal: LiveSignal,
  previousConfidence?: number,
): IntelligenceSituation {
  // Compute the shared verification word ONCE, then reuse it for the
  // escalation-state mapping below and expose it on the situation so display
  // sites read the same evidence-grounded word instead of re-deriving it.
  const verification = deriveVerificationState(evidenceFromLiveSignal(signal));
  const escalationState = deriveEscalationState(signal, verification);
  const ageMinutes = ageInMinutes(signal.signal_time ?? signal.created_at ?? signal.updated_at);
  const timingWindow = deriveTimingWindow(ageMinutes, signal.verdict);
  const sources = signal.sources.map((source) => ({
    name: source.name,
    type: source.type,
    status: "Attached",
  }));
  const currentConfidence = clamp(Math.round(signal.confidence));
  const previous = typeof previousConfidence === "number" ? clamp(Math.round(previousConfidence)) : null;
  const delta = previous === null ? null : currentConfidence - previous;
  const marketReaction = signal.line_movement
    ? {
        open: String(signal.line_movement.open),
        current: String(signal.line_movement.current),
        delta: `${signal.line_movement.delta > 0 ? "+" : ""}${signal.line_movement.delta}`,
        note: `Market moved ${signal.line_movement.direction}`,
      }
    : null;

  return {
    id: signal.id,
    league: signal.league,
    gameId: signal.game_id,
    signalType: signal.signal_type,
    // "Player (LAC) — coaching firing" -> "LAC: coaching firing" (lib/plainTitle).
    headline: plainStoryTitle(signal.headline ?? ""),
    // Never signal.body: that is the feed's own prose (see lib/sourceText).
    currentRead: structuredSignalDetail(signal),
    whyItMatters: signal.why_it_matters || "This situation can affect pricing, availability, roles, or game context before broad confirmation.",
    actionWindow: signal.action_note || timingActionWindow(timingWindow),
    subject: {
      team: signal.team,
      player: signal.player,
      matchup: signal.matchup,
    },
    escalationState,
    verification,
    confidence: {
      current: currentConfidence,
      previous,
      delta,
      explanation: confidenceExplanation(signal, currentConfidence, delta, verification),
    },
    timing: {
      firstSeen: signal.signal_time ?? signal.created_at,
      updatedAt: signal.updated_at,
      freshnessLabel: freshnessLabel(ageMinutes),
      window: timingWindow,
    },
    sources,
    sourceSummary: {
      // Distinct sources by the server's identity rule, not source_count: for
      // the odds feed that was the number of bookmakers quoted. Every count the
      // homepage prints for this story reads this one.
      count: liveSignalDistinctSources(signal),
      convergence: sourceConvergence(signal),
    },
    validators: {
      label: signal.trust_label || signal.confirmation_strength || "Verification pending",
      agreement: validatorAgreement(signal),
    },
    timeline: buildTimeline(signal, escalationState, currentConfidence),
    implications: buildImplications(signal),
    marketReaction,
    priority: situationPriority(signal, escalationState, timingWindow),
    raw: signal,
  };
}

/**
 * Escalation state for the live_signals lineage.
 *
 * The old numeric ladder (confidence >= 85 / >= 75 / >= 60) has been retired:
 * the verification decision now comes from the shared evidence engine
 * (deriveVerificationState via evidenceFromLiveSignal), so state is driven by
 * evidence — verdict, corroboration, official confirmation, market reaction —
 * never by a raw confidence number. The three-word result is mapped back onto
 * the existing six-value EscalationState enum so downstream ranking, timeline,
 * and priority consumers are unchanged.
 *
 * The verification result is computed once by the caller (adaptSignalToSituation)
 * and passed in, so a single situation never derives the shared word twice.
 */
function deriveEscalationState(signal: LiveSignal, verification: VerificationStateResult): EscalationState {
  const ageMinutes = ageInMinutes(signal.signal_time ?? signal.created_at ?? signal.updated_at);
  const official = /official/i.test(`${signal.verdict} ${signal.confirmation_strength}`);
  const { state } = verification;

  // Stale situations that never reached Verified fall back to Monitoring.
  if (state !== "Verified" && !official && ageMinutes !== null && ageMinutes > 1440) return "Monitoring";

  switch (state) {
    case "Verified":
      return official ? "Official" : "Confirming";
    case "Escalating":
      return signal.line_movement || signal.source_count >= 2 ? "Escalating" : "Emerging";
    default: // "Developing"
      return signal.source_count >= 2 ? "Emerging" : "Monitoring";
  }
}

function deriveTimingWindow(ageMinutes: number | null, _verdict: string): TimingWindow {
  if (ageMinutes === null) return "Developing";
  if (ageMinutes <= 45) return "New";
  if (ageMinutes <= 180) return "Developing";
  if (ageMinutes <= 720) return "Widely Known";
  if (ageMinutes <= 1440) return "Closing";
  return "Stale";
}

function buildTimeline(signal: LiveSignal, state: EscalationState, confidence: number) {
  const timeline = [
    {
      at: signal.created_at,
      label: "Situation detected",
      detail: signal.headline,
      confidence: Math.max(20, confidence - 10),
      state: "Monitoring" as EscalationState,
    },
  ];

  const sources = liveSignalDistinctSources(signal);
  if (sources > 0) {
    timeline.push({
      at: signal.signal_time ?? signal.created_at,
      label: "Source chain attached",
      detail: `${sources} source ${sources === 1 ? "check" : "checks"} connected to this situation.`,
      confidence: Math.max(30, confidence - 5),
      state: signal.source_count > 1 ? "Emerging" : "Monitoring",
    });
  }

  if (signal.line_movement) {
    timeline.push({
      at: signal.updated_at,
      label: "Market reaction detected",
      detail: `Line moved ${signal.line_movement.delta > 0 ? "+" : ""}${signal.line_movement.delta}.`,
      confidence,
      state: "Escalating",
    });
  }

  timeline.push({
    at: signal.updated_at,
    label: `${state} read`,
    detail: signal.score_explanation || signal.urgency_reason || signal.action_note || "Current verification state updated.",
    confidence,
    state,
  });

  return timeline.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

function sourceConvergence(signal: LiveSignal) {
  const confirmation = signal.confirmation_strength.toLowerCase();
  if (confirmation.includes("official")) return "Official source";
  // Every word below is a count (a chain, corroboration, a single source), and
  // the homepage prints "Multiple sources tracking" for the first two. So they
  // follow the distinct count: a confirmation string from one source is still
  // one source.
  const sources = liveSignalDistinctSources(signal);
  if ((confirmation.includes("consensus") || confirmation.includes("confirmed")) && sources >= 2) return "Confirmed source chain";
  if (sources >= 2) return "Corroborated";
  if (sources === 1) return "Single source";
  return "Awaiting confirmed source";
}

function validatorAgreement(signal: LiveSignal) {
  const label = signal.confirmation_strength || signal.trust_label;
  if (!label) return "Source check pending";
  if (signal.breakdown?.sourceQualityScore >= 70) return `${label} with strong source quality`;
  return label;
}

function confidenceExplanation(
  signal: LiveSignal,
  confidence: number,
  delta: number | null,
  verification: VerificationStateResult,
) {
  const movement = delta === null ? "Initial live read" : delta > 0 ? `Up ${delta} points` : delta < 0 ? `Down ${Math.abs(delta)} points` : "Holding steady";
  const drivers = [
    liveSignalDistinctSources(signal) ? `${liveSignalDistinctSources(signal)} source ${liveSignalDistinctSources(signal) === 1 ? "check" : "checks"}` : null,
    signal.confirmation_strength ? signal.confirmation_strength : null,
    signal.line_movement ? "context shift" : null,
    signal.urgency_reason || null,
  ].filter(Boolean);
  // Behind the homepage flag, lead with the shared verification word instead of
  // leaking the raw confidence percentage. Read at call time (not module scope)
  // so vi.stubEnv toggles are observed per call. Flag off = legacy string.
  const verificationStateEnabled = import.meta.env.VITE_VERIFICATION_STATE_HOMEPAGE === "true";
  const readout = verificationStateEnabled
    ? `${movement} — ${evidenceVerificationLabel(liveSignalDistinctSources(signal), designationSourceBacksVerified(signal.injury_designation_source))}`
    : `${movement} — ${publicConfidenceLabel(confidence, { sourceCount: liveSignalDistinctSources(signal) })}`;
  return `${readout}. ${drivers.join(" / ") || "Verification context is still building."}`;
}

function buildImplications(signal: LiveSignal) {
  // Same display gate as the story card: a withheld or contradicted designation
  // prints nothing rather than "Injury designation: Questionable."
  const designation = badgeableInjuryDesignation(
    signal.injury_designation,
    `${signal.headline ?? ""} ${signal.body ?? ""}`,
    signal.injury_designation_source,
  );
  const implications = [
    signal.betting_relevance ? "Pricing or line context may change." : null,
    signal.fantasy_relevance ? "Role, usage, or availability context may change." : null,
    designation ? `Injury designation: ${designation}.` : null,
    signal.lineup_status ? `Lineup status: ${signal.lineup_status}.` : null,
    signal.weather_note ? signal.weather_note : null,
  ].filter(Boolean) as string[];

  return implications.length ? implications : ["Monitor for source confirmation and timing window changes."];
}

function situationPriority(signal: LiveSignal, state: EscalationState, timing: TimingWindow) {
  const timingBoost: Record<TimingWindow, number> = {
    New: 22,
    Developing: 16,
    "Widely Known": 5,
    Closing: -4,
    Stale: -18,
  };

  return signal.score + escalationRank[state] * 8 + timingBoost[timing] + Math.min(signal.source_count * 2, 10);
}

function timingActionWindow(window: TimingWindow) {
  if (window === "New") return "New signal; confirmation is still spreading.";
  if (window === "Developing") return "Developing edge; watch for source confirmation or context movement.";
  if (window === "Widely Known") return "Widely known; use as context unless a new update changes the read.";
  if (window === "Closing") return "Fully priced or fading; wait for a fresh update.";
  return "Stale signal; no remaining edge unless new information arrives.";
}

function canonicalSignalKey(signal: LiveSignal) {
  const subject = [
    signal.league,
    signal.game_id,
    signal.team,
    signal.player,
    signal.matchup,
    signal.signal_type,
    normalizeKeyText(signal.headline).slice(0, 64),
  ].filter(Boolean).join(":");
  return subject || signal.id;
}

function normalizeKeyText(value?: string | null) {
  return (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\b(the|a|an|to|from|for|with|and)\b/g, "").trim();
}

function signalCredibilityRank(signal: LiveSignal) {
  const official = /official/i.test(`${signal.verdict} ${signal.confirmation_strength}`) ? 1000 : 0;
  const market = signal.line_movement ? 120 : 0;
  const source = Math.min(signal.source_count, 12) * 12;
  const freshness = Math.max(0, 120 - (ageInMinutes(signal.signal_time ?? signal.created_at ?? signal.updated_at) ?? 120));
  return official + signal.score + signal.confidence + market + source + freshness;
}

function normalizeGameStatus(status?: string | null) {
  if (!status) return "Scheduled";
  const value = status.toLowerCase();
  if (value === "live") return "In Progress";
  if (value === "final") return "Final";
  return status;
}

function ageInMinutes(iso?: string | null) {
  if (!iso) return null;
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return null;
  return Math.max(0, Math.round((Date.now() - time) / 60000));
}

function freshnessLabel(ageMinutes: number | null) {
  if (ageMinutes === null) return "Timing unavailable";
  if (ageMinutes < 1) return "just now";
  if (ageMinutes < 60) return `${ageMinutes}m ago`;
  if (ageMinutes < 1440) return `${Math.round(ageMinutes / 60)}h ago`;
  return `${Math.round(ageMinutes / 1440)}d ago`;
}

function clamp(value: number) {
  return Math.min(100, Math.max(0, value));
}
