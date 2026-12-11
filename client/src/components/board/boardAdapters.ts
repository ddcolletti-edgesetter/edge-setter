import { lastUpdatedIso, type BoardSituation } from "@/lib/boardSituations";
import type { BoardEscalation, SituationLane } from "@/lib/boardEscalation";
import type { BoardSortMode } from "@/lib/signalBoardUx";
import type { Sport } from "@/lib/leagueModifiers";
import type { CanonicalSituation } from "@/lib/situationsApi";
import { hasCleanPublicTeamIdentity, hasCleanPublicText, hasMalformedPublicMatchup, isValidTeamToken, publicFallbackLabel, storyTitleHasValidPlayerName } from "@/lib/publicDisplayHygiene";
import { deriveSignalVerificationState } from "@/lib/signalVerification";
import { withoutEngineRationale, withoutEngineState } from "@/lib/engineRationale";
import { evidenceCountText, humanizeSignalType, marketFocusHeadline, publicConfidenceLabel, publicLifecycleLabel, publicStoryText, publicTimingLabel, publicUrgencyLabel, isGenericUncertaintyLine, verifiedClaimIsBacked } from "@/lib/storyLanguage";
import { toTeamAbbr } from "@/components/v2/SportVisuals";
import { cfbGamesSchool, storedGameNames, teamDisplayLabel, teamDisplayName } from "@/lib/teamDisplayNames";
import type { MarketMove } from "@/lib/marketMove";
import { evidenceStageLabel, printedReportCount, reportCountText } from "@/lib/reportCount";
import type { LiveGamePillData, LiveGameStatus, BoardUrgency } from "./LiveGamePill";
import type { SituationEscalationState, SituationEvidenceStep, SituationLifecycleVisualState, SituationMetric, SituationRowData } from "./SituationRow";

export type SituationStoryCardData = {
  id: string;
  league?: string;
  headline: string;
  dek?: string;
  sectionTitle?: string;
  /** Omitted when the story gives nothing specific to say (see storyWhatHappened). */
  whatHappened?: string;
  whyItMatters?: string;
  /**
   * Source trail / confidence / timing, joined. Undefined when none of the
   * three resolved — the tile is dropped rather than filled with a sentence
   * that was identical on every card.
   */
  edgeSetterKnows?: string;
  watchNext?: string;
  relatedItems?: string[];
  ctaLabel?: string;
  matchup?: string;
  primaryTeam?: string;
  secondaryTeam?: string;
  /**
   * Display names for {@link primaryTeam} / {@link secondaryTeam}, for the
   * visual's caption. The tokens stay as they are: they are the logo and
   * sports-image lookup keys. Undefined when the row has no better name.
   */
  primaryTeamName?: string;
  secondaryTeamName?: string;
  player?: string;
  /**
   * Short availability tag — "OUT" / "DOUBTFUL" / "QUESTIONABLE" and the
   * practice-report codes, normalized by {@link normalizeInjuryDesignation}.
   * Undefined when the signal carries no designation; never a placeholder.
   */
  injuryDesignation?: string;
  /** The feed the badge is attributed to ("ESPN"), when it does not back "Verified". See designationAttribution. */
  injuryDesignationAttribution?: string;
  /**
   * "vs HOU" / "at HOU" — the opponent with the side we can prove. Undefined
   * when home/away cannot be established, because guessing the preposition
   * would state a home-field fact we do not have.
   */
  opponentLabel?: string;
  /**
   * Kickoff as "Sat 3:30 PM", from the game this story joined to. Undefined
   * when no game matched, when the match was ambiguous, or when the stored
   * game_time does not parse — an absent field, never an invented time.
   */
  kickoff?: string;
  storyType?: string;
  timestamp?: string;
  confidence?: string;
  sourceCount?: number;
  lifecycle?: string;
  verification?: string;
  evidence?: string;
  timing?: string;
  market?: string;
  row: SituationRowData;
};

export type AnyBoardSignal = {
  id?: string | number;
  headline?: string | null;
  detail?: string | null;
  /** The feed's own text, for classifiers only. Never rendered. */
  sourceText?: string | null;
  why_it_matters?: string | null;
  action_takeaway?: string | null;
  player?: string | null;
  team?: string | null;
  opponent?: string | null;
  type?: string | null;
  confidence?: number | string | null;
  confidence_score?: number | string | null;
  verdict?: string | null;
  status_tag?: string | null;
  timestamp?: string | null;
  sources?: number | string | null;
  source_count?: number | string | null;
  sourceLabels?: string[] | null;
  sourceTypes?: string[] | null;
  confirmationStrength?: string | null;
  lineMovement?: { open?: string; current?: string; note?: string } | null;
  injuryDesignation?: string | null;
  injuryDesignationSource?: string | null;
  conference?: string | null;
  _score?: { totalScore?: number | null; urgencyLabel?: string | null; urgencyReason?: string | null } | null;
};

export type AnyBoardGame = {
  id?: string | number;
  away?: string | null;
  home?: string | null;
  awayFull?: string | null;
  homeFull?: string | null;
  awayTeam?: string | null;
  homeTeam?: string | null;
  away_team?: string | null;
  home_team?: string | null;
  /**
   * The team name the games row stored — "Rice Owls", "Kansas City Chiefs".
   *
   * `games.home_team_name` / `away_team_name`, written by the odds adapter from
   * the feed's own names. NULL on every row written before that shipped, and on
   * rows the odds adapter has not revisited since, so every reader of these
   * falls back the same way: stored name, then the CFB token lookup, then the
   * token itself.
   *
   * Two spellings for the same reason the token fields have four: the API
   * serves snake_case rows and each board page re-maps them into its own
   * camelCase shape.
   */
  awayTeamName?: string | null;
  homeTeamName?: string | null;
  away_team_name?: string | null;
  home_team_name?: string | null;
  status?: string | null;
  statusDescription?: string | null;
  gameDate?: Date | string | null;
  game_time?: Date | string | null;
  time?: string | null;
  spread?: string | null;
  total?: string | null;
  signals?: number | null;
  homeScore?: number | null;
  awayScore?: number | null;
  home_score?: number | null;
  away_score?: number | null;
  lineMovement?: unknown;
  /**
   * `games.open_spread` / `games.open_total` — this game's CURRENT opening
   * numbers, as the games row holds them now.
   *
   * Carried so a line move can be told apart from the other market's move, and
   * so the move's own stored `open` can be checked against the opener still on
   * the board. Both spellings for the same reason the name fields have two.
   * See lib/marketMove.
   */
  openSpread?: number | string | null;
  openTotal?: number | string | null;
  open_spread?: number | string | null;
  open_total?: number | string | null;
  network?: string | null;
  conference?: string | null;
};

/* `cfbGamesSchool` and `storedGameNames` moved to lib/teamDisplayNames so the
 * row title — built in lib/boardSituations, upstream of every adapter — can
 * apply the same fallback order. Re-exported because this module is where the
 * rest of the client imports them from. */
export { storedGameNames } from "@/lib/teamDisplayNames";

/* Same arrangement, same reason: `resolveMarketMove` has to be reachable from
 * lib/boardSituations and lib/signalBoardUx, which are both UPSTREAM of this
 * module and must not import a file that pulls in React components. It lives in
 * lib/marketMove and is re-exported here because this is where the rest of the
 * client imports board copy helpers from. */
export { resolveMarketMove, resolveSignalMarketMove, gameOpeners, type MarketKind, type MarketMove } from "@/lib/marketMove";

/**
 * "Western Michigan Broncos @ Rice Owls" from an away/home token pair, plus
 * whatever names the row itself carries.
 *
 * THE ORDER IS THE WHOLE POINT. Per side: the stored name, then the CFB
 * mascot-token lookup, then the token. A stored name is what the feed actually
 * called the team, so it outranks a table that infers a school from three
 * letters — and it is the only thing that can name one of the 16 tokens two
 * schools share, which the lookup must refuse.
 *
 * The STORED branch is league-agnostic: an NFL row that carries "Kansas City
 * Chiefs" prints it. The LOOKUP stays CFB-only, because the same token from a
 * non-CFB source is a real abbreviation (see cfbSchoolForGamesToken on FLA).
 * With neither a stored name nor a CFB league there is nothing to add, so this
 * returns undefined and the caller keeps printing tokens.
 *
 * Per side on the fallbacks too: a matchup with one named side still names it
 * rather than throwing both away.
 */
function cfbMatchupLabel(
  away?: string | null,
  home?: string | null,
  league?: string,
  names?: { away?: string; home?: string },
): string | undefined {
  const isCfb = String(league ?? "").toUpperCase() === "CFB";
  if (!names?.away && !names?.home && !isCfb) return undefined;
  const side = (token?: string | null, stored?: string) => teamDisplayLabel(token, stored, league);
  return [side(away, names?.away), side(home, names?.home)].filter(Boolean).join(" @ ") || undefined;
}

/**
 * The same label from a story's identity, but ONLY when `sideKnown` says the
 * away/home pair came from a real games row. Without that guard this would
 * resolve canonical `teams[0]`/`teams[1]`, which are injury-adapter
 * abbreviations where FLA genuinely is Florida.
 */
function cfbMatchupLabelFromIdentity(identity?: SituationRowData["sportsIdentity"]): string | undefined {
  if (!identity?.sideKnown) return undefined;
  return cfbMatchupLabel(identity.awayTeam, identity.homeTeam, identity.sport);
}

export function toLiveGamePillData(
  game: AnyBoardGame,
  relatedCount = 0,
  sport?: LiveGamePillData["sport"],
): LiveGamePillData {
  const status = game.statusDescription ?? game.status ?? "Scheduled";
  const awayName = game.awayTeam ?? game.away_team ?? game.away ?? game.awayFull ?? "TBD";
  const homeName = game.homeTeam ?? game.home_team ?? game.home ?? game.homeFull ?? "TBD";
  const stored = storedGameNames(game);
  const isLive = isLiveStatus(status);

  return {
    id: String(game.id ?? `${awayName}-${homeName}`),
    // League-qualifies the logo lookup so KC → Royals on the MLB board, not Chiefs.
    sport,
    away: {
      abbreviation: abbreviateTeam(awayName),
      // The name the row stored, else the CFB token lookup (CFB only, and only
      // when one school owns the token), else nothing. The pill itself is too
      // narrow for a full name and keeps the abbreviation; the strip's featured
      // line and the pill's tooltip use this, and both already fall back to the
      // abbreviation when it is undefined.
      name: stored.away ?? cfbGamesSchool(abbreviateTeam(awayName), sport),
      score: game.awayScore ?? game.away_score ?? undefined,
    },
    home: {
      abbreviation: abbreviateTeam(homeName),
      name: stored.home ?? cfbGamesSchool(abbreviateTeam(homeName), sport),
      score: game.homeScore ?? game.home_score ?? undefined,
    },
    status: normalizeGameStatus(status),
    clock: isLive ? status : undefined,
    // The SAME gate the story card applies to its kickoff line — see
    // KICKOFF_TRUSTED_LEAGUES. Both surfaces read the same first-writer-wins
    // games.game_time, so a league whose stored start time the card will not
    // print has no business being printed here either; the slate was the one
    // place a stale CFB time still reached a reader. An undefined period simply
    // drops the element (LiveGamePill renders it conditionally), and the
    // strip's featured line already falls back to the status label.
    //
    // A LIVE game is gated too: `clock` carries the live status separately, and
    // the value this would print is still the stored kickoff.
    //
    // The day travels with the time. "12:10 AM" alone sat on two PHI rows,
    // yesterday's MEM @ PHI final and tonight's DEN @ PHI (prod /nba,
    // 2026-12-02); "Wed 12:10 AM" and "Thu 12:10 AM" are two different games.
    period: kickoffIsTrustedForLeague(sport)
      ? game.time ?? formatSlateTime(game.gameDate ?? game.game_time)
      : undefined,
    market: [game.spread, game.total].filter(Boolean).join(" / ") || undefined,
    note: game.network ?? game.conference ?? undefined,
    urgency: urgencyForGameStatus(status, relatedCount),
    escalationCount: relatedCount || undefined,
    confirmedCount: game.signals ?? undefined,
  };
}

export function toSituationRowData(situation: BoardSituation): SituationRowData {
  const signal = situation.signal as AnyBoardSignal | undefined;
  const canonical = situation.canonicalSituation as CanonicalSituation | undefined;
  const confidenceDelta = canonical?.confidenceHistoryPreview?.[0]?.delta ?? null;
  const matchup = [situation.awayTeam, situation.homeTeam].filter(Boolean).join(" @ ")
    || [situation.team, situation.opponent].filter(Boolean).join(" vs ");
  // Real names for display, tokens kept in `matchup` for everything that
  // parses it (editorialHeadline -> cleanPublicMatchupLabel builds an
  // uppercase hyphenated pair, which full names would turn into
  // "RICE OWLS-TEMPLE OWLS"). Only the awayTeam/homeTeam branch is resolved:
  // it is the one fed by /api/v2/games, and `situation.game` is the row it came
  // from, so the names it stored are read from there. The `team vs opponent`
  // branch is signal-sourced and must not go through the mascot-slice table.
  const matchupLabel = cfbMatchupLabel(
    situation.awayTeam,
    situation.homeTeam,
    situation.league,
    storedGameNames(situation.game as AnyBoardGame | undefined),
  );
  // Derive the canonical verification word from the same signal the detail
  // drawer opens on, so the story card and the drawer never disagree. Only the
  // signal lineage feeds a drawer (canonical situations open the /story page),
  // so we derive from the signal when present and otherwise leave it undefined.
  const verification = signal ? deriveSignalVerificationState(signal) : undefined;
  const escalationState = escalationStateForSituation(situation);
  // The card's one report count. Every count this row prints reads it.
  const reports = printedReportCount(situation);
  // Single-source evidence-strength cap context, shared with the drawer via the
  // verification word so the card and the drawer agree for the same signal.
  const strengthContext = {
    sourceCount: reports,
    verified: isSituationVerified({ verificationState: verification?.state, escalationState }),
  };

  return {
    id: situation.id,
    kind: situation.kind,
    title: fanFirstTitle(situation, canonical),
    // Only a game row's raw title passes through fanFirstTitle untouched, so
    // only a game row can carry the names version of it. Everything else gets
    // a rewritten headline that the label would no longer match.
    titleLabel: situation.kind === "game" ? situation.titleLabel : undefined,
    subtitle: situation.detail,
    league: situation.league,
    matchup: matchup || undefined,
    matchupLabel,
    market: situation.movementLabel ? "Market reaction detected" : formatSignalType(situation.signalType),
    timestamp: situation.timeLabel ?? signal?.timestamp ?? undefined,
    sourceCount: situation.sourceCount,
    distinctRealSources: situation.distinctRealSources,
    urgency: urgencyForEscalation(situation.escalation),
    urgencyScore: Math.round(situation.score),
    lane: situation.lane,
    escalationState,
    statusLabel: situation.statusLabel ?? situation.escalation,
    verificationState: verification?.state,
    verificationBasis: verification?.basis,
    metrics: [
      // The evidence stage, not a confidence tier: the tier's top band read
      // "Strong pattern match" and no pattern matching exists. See evidenceStageLabel.
      { label: "Confidence", value: evidenceStageLabel(reports), tone: (reports ?? 0) >= 2 ? "positive" : "default" },
    ].filter(Boolean) as SituationMetric[],
    // Case-insensitively unique: on a canonical row trustLabel IS the
    // situation's confidenceLabel, so the strip printed "medium medium".
    tags: uniqueTags([
      situation.trustLabel,
      canonical?.confidenceLabel,
      // Same honesty gate as the story-card badge, so the two surfaces cannot
      // disagree about whether a designation is showable. See
      // badgeableInjuryDesignation. The raw value is kept rather than the
      // normalized one: this is a plain tag, not the badge, and its casing is
      // not ours to change.
      badgeableInjuryDesignation(signal?.injuryDesignation, `${situation.title} ${situation.sourceText ?? situation.detail ?? ""}`, signal?.injuryDesignationSource)
        ? signal?.injuryDesignation
        : undefined,
      signal?.conference,
    ]),
    // Also carried as a first-class field: `tags` is sliced to two entries by
    // SituationRow, which drops the designation in practice.
    injuryDesignation: signal?.injuryDesignation ?? undefined,
    injuryDesignationSource: signal?.injuryDesignationSource ?? undefined,
    recapOfFinishedGame: situation.recapOfFinishedGame || undefined,
    actionLabel: situation.kind === "signal" ? "Open story" : undefined,
    lifecycleLabel: situation.lifecycleStage,
    lifecycleState: lifecycleStateForLabel(situation.lifecycleStage),
    lifecycleVisualState: canonical ? lifecycleVisualState(canonical) : lifecycleVisualStateForLabel(situation.lifecycleStage),
    confidenceDelta,
    confidenceMovementLabel: canonical ? confidenceMovementSummary(canonical, reports) : fallbackConfidenceStage(situation),
    evidenceCount: canonical?.evidenceCount,
    evidenceGrowthLabel: canonical ? evidenceGrowthLabel(canonical) : withoutTemplateSentences(fanSafeContext(signal?.why_it_matters ?? signal?.detail)),
    sourceProgressLabel: canonical ? sourceProgressLabel(canonical, reports) : fallbackSourceProgress(situation),
    sourceConvergenceStage: canonical ? sourceConvergenceStage(canonical, reports) : fallbackSourceStage(situation),
    sourceReliabilityLabel: canonical ? sourceReliabilityLabel(canonical) : situation.trustLabel,
    uncertaintyLabel: canonical?.confidenceFactors.whatRemainsUncertain[0],
    timingStageLabel: canonical ? timingStageLabel(canonical) : realTimingStage(fallbackTimingStage(situation), situation),
    evidenceChain: canonical ? evidenceChain(canonical, reports) : fallbackEvidenceChain(situation),
    sportsIdentity: sportsIdentityForSituation(situation, canonical),
    confidenceNote: situation.confidenceNote,
    confidenceJourney: situation.confidenceJourney,
    sourceSummary: situation.sourceSummary,
    timingAdvantage: situation.timingAdvantage,
    sourceTiming: situation.sourceTiming,
    marketReaction: situation.marketReaction,
    marketMove: situation.marketMove,
    officialSource: hasOfficialSource(signal),
    replayChain: situation.replayChain,
  };
}

function uniqueTags(values: ReadonlyArray<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const value of values) {
    const tag = value?.trim();
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
  }
  return tags;
}

/* ── Availability, opponent and kickoff ──────────────────────────────────────
 *
 * Three facts the pipeline already carries that the story card never showed.
 * All three are omitted rather than guessed, because each one is the kind of
 * claim a reader would act on: a designation we invented, a home/away side we
 * assumed, or a kickoff we rounded would all be worse than a blank line.
 */

// normalizeInjuryDesignation and the display gate badgeableInjuryDesignation
// live in @/lib/injuryDesignation so lib code can share them without importing
// the board. Re-exported here for existing callers.
export { badgeableInjuryDesignation, normalizeInjuryDesignation } from "@/lib/injuryDesignation";
import { badgeableInjuryDesignation, designationAttribution, normalizeInjuryDesignation } from "@/lib/injuryDesignation";
import { isInGameInjuryRecap } from "@/lib/boardStoryGame";
import { splitSentences } from "@/lib/sentences";
import { hasOfficialSourceEntry } from "@/lib/officialSource";
import { isPlaceholderName, lineRepeatsTitle, plainEventOf, plainStoryTitle, TEAM_NEWS } from "@/lib/plainTitle";

const normalizeTeamToken = (value?: string | null): string => {
  const raw = String(value ?? "").trim();
  return raw ? abbreviateTeam(raw).toUpperCase() : "";
};

function gameTokens(game: AnyBoardGame): { away: string; home: string } {
  return {
    away: normalizeTeamToken(game.awayTeam ?? game.away_team ?? game.away ?? game.awayFull),
    home: normalizeTeamToken(game.homeTeam ?? game.home_team ?? game.home ?? game.homeFull),
  };
}

export type StoryGameMatch = {
  game: AnyBoardGame;
  /** True when the story's team is the home side, false when away, undefined when unresolved. */
  storyIsHome?: boolean;
};

function sideForTeam(team: string, tokens: { away: string; home: string }): boolean | undefined {
  if (!team) return undefined;
  if (team === tokens.home) return true;
  if (team === tokens.away) return false;
  return undefined;
}

/**
 * Join a story to its game, client-side, off the slate each board already
 * fetched for the live strip. No new request and no new server field.
 *
 * A both-sides hit wins over a one-side hit, and **any ambiguity returns
 * undefined**: two games matching both sides is an MLB doubleheader, and two
 * games sharing one token is a team playing twice in the window. Picking the
 * first would attach a kickoff from the wrong game, which is the one outcome
 * worse than showing no kickoff at all.
 */
export function findGameForStory(
  identity: SituationRowData["sportsIdentity"],
  games?: readonly AnyBoardGame[],
): StoryGameMatch | undefined {
  if (!games?.length) return undefined;
  const team = normalizeTeamToken(identity?.team);
  const storyTokens = new Set(
    [identity?.awayTeam, identity?.homeTeam, identity?.team, identity?.opponent]
      .map(normalizeTeamToken)
      .filter(Boolean),
  );
  if (storyTokens.size === 0) return undefined;

  const bothSides: StoryGameMatch[] = [];
  const oneSide: StoryGameMatch[] = [];
  for (const game of games) {
    const tokens = gameTokens(game);
    if (!tokens.away && !tokens.home) continue;
    const hits = [tokens.away, tokens.home].filter((token) => token && storyTokens.has(token));
    const match: StoryGameMatch = { game, storyIsHome: sideForTeam(team, tokens) };
    if (hits.length === 2) bothSides.push(match);
    else if (hits.length === 1) oneSide.push(match);
  }

  if (bothSides.length === 1) return bothSides[0];
  if (bothSides.length > 1) return undefined;
  if (oneSide.length === 1) return oneSide[0];
  return undefined;
}

/**
 * "Sat 3:30 PM PST" in the reader's own locale and zone. Undefined for an
 * absent or unparseable value — unlike {@link formatGameTime}, which echoes
 * the raw string back so the live pill always renders something.
 *
 * The zone is named, not implied. Without it the same kickoff reads as a
 * different hour to an Eastern and a Pacific reader with nothing on the card
 * to tell them apart, and a bettor acting on the wrong hour is the failure
 * this label exists to prevent. `timeZoneName: "short"` resolves against the
 * reader's own zone, so it describes the time actually shown rather than
 * asserting a league-wide one.
 */
export function formatKickoff(value?: Date | string | null): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  const day = new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(date);
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
  return `${day} ${time}`;
}

/**
 * Leagues whose stored kickoff we trust enough to print on a story card.
 *
 * WHY THIS IS NOT EVERY LEAGUE
 * ────────────────────────────
 * `games.game_time` is first-writer-wins. All three upserts in
 * server/pipeline/store.ts — `upsertGame`, `touchGameSchedule` and
 * `upsertHistoricalGame` — list `game_time` in the INSERT column list but in
 * none of their `ON CONFLICT(id) DO UPDATE SET` clauses. So whichever adapter
 * creates the row fixes the kickoff permanently, and a later, better-informed
 * feed cannot correct it. A time that was provisional when it was first
 * written stays on the row forever.
 *
 * A wrong-but-parseable time is the dangerous case: it renders with full
 * confidence and nothing on the card marks it as suspect. Omitting it reads
 * as "we don't have the time", which is true, and is the same blank the card
 * already shows for a missing or unparseable value — so no new code path.
 *
 * WHY NFL AND NBA ARE ENABLED — and what this comment used to say
 * ───────────────────────────────────────────────────────────────
 * It said "NFL is enabled because its schedule is written by the ESPN schedule
 * ingester before any odds adapter sees the game, so the first writer is also
 * the authoritative one." THAT INGESTER DOES NOT EXIST. Exactly two modules
 * outside the historical backfills write a games row —
 * `adapters/the-odds-api.ts` (every league) and `adapters/mlb-statsapi.ts`
 * (MLB only) — and `adapters/espn-nfl.ts` exports injuries and final scores,
 * nothing that touches the schedule. The only other write to the table is the
 * final-score UPDATE, which sets status and the two scores and never
 * `game_time`. So for NFL the first writer IS the odds adapter, the same
 * source the gate exists to be cautious about.
 *
 * What is actually true is narrower: `game_time` is first-writer-wins, and NFL
 * kickoff windows are fixed months ahead and move rarely, so the first value
 * the odds feed gives for an NFL game is almost always the right one. CFB start
 * times are routinely corrected after the row exists — measured against prod on
 * 2026-11-19, six of the 73 CFB games in the public window had a SECOND row
 * from the same feed event with a start time 3.5 to 12 hours later, and the
 * original row's time was never corrected. That is a judgment about two feeds'
 * reliability, not a provenance guarantee, and it should be read as one.
 *
 * NBA IS ENABLED ON THE SAME KIND OF EVIDENCE, MEASURED DIRECTLY. The question
 * the gate asks is not who wrote the row, it is whether the stored `game_time`
 * is still when the game starts — and for a league that has already played,
 * the finished games answer it. Measured against prod on 2026-11-19, over
 * every one of the 138 NBA rows at `status='final'`: 137 of them were written
 * final between 2.06 and 3.16 hours after their stored `game_time`. That is
 * the length of a basketball game plus one pipeline cycle, and it can only be
 * true if the stored tip-off is the real one. A stale start time would have
 * shown up as a SPREAD of distances; this is a cluster, with 102 of the 137
 * inside a single half-hour (2.25-2.75h) and 131 inside 2.25-3.00h.
 *
 * The 138th, CHA @ LAL on 2026-11-18, sits at 8.08h and is an ingestion-pause
 * artefact rather than a late game: the pipeline wrote nothing at all between
 * 04:59Z and 12:14Z that night, so the final-score write, not the tip-off, set
 * that distance. It does not weaken the other 137 — it is the pipeline's clock
 * being wrong about when it ran, not the feed's being wrong about when the
 * game started.
 *
 * This is still a judgment, and it is a judgment about TODAY'S rows. It does
 * not promise NBA start times can never move; it says the stored values we can
 * check are right. If that stops being true the check is cheap to re-run —
 * `game_time` to `updated_at` on `status='final'` rows, which is exactly what
 * nba-kickoff-trust-evidence.test.ts replays against the captured data — and
 * this flag is where the answer goes.
 *
 * MLB is the only league with a schedule feed of its own (`ingestMLBSchedule`),
 * which makes it the best-supported candidate to enable next — but it still
 * races the odds adapter for the INSERT, so it is not automatically trustworthy
 * either, and nobody has run the finished-game check on it.
 *
 * TURNING ON A LEAGUE LATER
 * ─────────────────────────
 * This is a per-league switch on purpose. Once `game_time` is last-writer-wins
 * for a trusted source — the planned fix is to add
 * `game_time=excluded.game_time` to the `ON CONFLICT` clauses of the schedule
 * upserts (NOT the odds path, which must never move a kickoff) — add that
 * league here and extend the test table. Nothing else needs to change. Note
 * that outside MLB there is no schedule upsert to make last-writer-wins: for
 * NFL, NBA and CFB that fix means changing the odds path or adding a schedule
 * ingester, which is a larger decision than this flag. A league can also be
 * enabled the way NBA was, without any such change, by measuring that the
 * stored times are in fact correct.
 */
const KICKOFF_TRUSTED_LEAGUES = new Set(["NFL", "NBA"]);

export function kickoffIsTrustedForLeague(league?: string): boolean {
  return league !== undefined && KICKOFF_TRUSTED_LEAGUES.has(league.toUpperCase());
}

/**
 * "vs HOU" or "at HOU". The preposition is a factual claim about home field,
 * so it is only made from a source that knows: the joined game first, then the
 * identity but ONLY when `sideKnown` says the pipeline supplied a real
 * away/home pair rather than the `?? situation.team` fallback. Otherwise
 * undefined — the card still shows the neutral `matchup` string.
 */
export function opponentLabelFor(
  identity: SituationRowData["sportsIdentity"],
  match?: StoryGameMatch,
): string | undefined {
  const team = normalizeTeamToken(identity?.team);
  // Both branches below read a games-sourced pair — `match.game` is a row from
  // /api/v2/games, and the identity branch is gated on `sideKnown` — so both
  // may be resolved to school names.
  const school = (token: string) => cfbGamesSchool(token, identity?.sport) ?? token;

  if (match) {
    const tokens = gameTokens(match.game);
    // Stored name first, token lookup second, token last — the same order as
    // the matchup label, from the same row. The stored half is league-agnostic;
    // `school` stays CFB-gated.
    const stored = storedGameNames(match.game);
    if (match.storyIsHome === true && tokens.away) return `vs ${stored.away ?? school(tokens.away)}`;
    if (match.storyIsHome === false && tokens.home) return `at ${stored.home ?? school(tokens.home)}`;
  }

  if (!identity?.sideKnown || !team) return undefined;
  const away = normalizeTeamToken(identity.awayTeam);
  const home = normalizeTeamToken(identity.homeTeam);
  if (!away || !home || away === home) return undefined;
  if (team === home) return `vs ${school(away)}`;
  if (team === away) return `at ${school(home)}`;
  return undefined;
}

export function toSituationStoryCardData(
  row: SituationRowData,
  games?: readonly AnyBoardGame[],
): SituationStoryCardData {
  const identity = row.sportsIdentity;
  const matchup = row.matchup ?? matchupFromIdentity(identity);
  // What the card prints. `matchup` stays in tokens and keeps feeding
  // editorialHeadline below, which parses it.
  const matchupDisplay = row.matchupLabel ?? cfbMatchupLabelFromIdentity(identity) ?? matchup;
  const gameMatch = findGameForStory(identity, games);
  const storyType = storyTypeFromRow(row);
  const confidence = confidenceFromRow(row);
  // The card's one report count: every count the card prints reads it.
  const reports = printedReportCount(row);
  const strengthContext = {
    sourceCount: reports,
    verified: isSituationVerified({ verificationState: row.verificationState, escalationState: row.escalationState }),
  };
  const rawVerification = row.sourceProgressLabel ?? row.sourceSummary ?? row.statusLabel ?? row.escalationState;
const mappedVerification = rawVerification === "monitoring" ? "Developing" : rawVerification;
const verification = publicStoryText(mappedVerification, row.league);
  const headline = editorialHeadline(row, matchup);
  // Every story line below passes through withoutEngineState: a card's story
  // text says what happened to the team or player, never where the engine's
  // lifecycle or confidence machine stands. See withoutEngineState in lib/engineRationale.
  const whatHappened = withoutEngineState(storyWhatHappened(row));
  // Both are built from row.subtitle, so on most cards the deck printed the
  // exact sentence the "What happened" tile printed a few pixels below it.
  // The deck is plain too, and says nothing the headline already said.
  const dek = withoutEngineState(dedupeAgainst(dedupeAgainst(plainLine(editorialDeck(row, headline)), whatHappened), headline));
  const whyItMatters = withoutEngineState(storyWhyItMatters(row));
  // No placeholder: when none of the three parts resolved there is nothing we
  // know about this story that we did not know about every other one, and a
  // tile reading "EdgeSetter is monitoring source support, timing, confidence,
  // and downstream sports impact." said exactly that on every card. The tile is
  // omitted instead.
  const knownParts = [
    // reportCountText answers "Source check pending" for a row with no count,
    // which is the placeholder, not a thing we know. Contribute nothing
    // instead, so a row with no source trail, no confidence and no timing drops
    // the tile rather than printing three stubs.
    row.sourceProgressLabel ?? (reports ? reportCountText(reports) : undefined),
    confidence ? publicConfidenceLabel(confidence, strengthContext) : undefined,
  ].filter(Boolean);
  // The card's own timing (below), so the two cannot disagree.
  const timing = storyTimingLabel(row, gameMatch);
  // Only a timing the row carries: with none, storyTimingLabel answers the
  // "Timing check pending" placeholder, which is not a thing we know.
  if (timing && (row.timingStageLabel ?? row.timingAdvantage ?? row.marketMove)) knownParts.push(timing);
  const edgeSetterKnows = knownParts.length ? cleanStoryLine(knownParts.join(" / ")) : undefined;
  const watchNext = withoutEngineState(storyWatchNext(row));

  return {
    id: row.id,
    league: row.league,
    headline,
    dek,
    sectionTitle: "Top Developing Story",
    whatHappened,
    whyItMatters,
    edgeSetterKnows,
    watchNext,
    relatedItems: relatedWatchItems(row, { headline, whatHappened, whyItMatters: whyItMatters ?? "", watchNext: watchNext ?? "" }),
    ctaLabel: "Open Story",
    matchup: matchupDisplay,
    primaryTeam: identity?.awayTeam ?? identity?.team,
    secondaryTeam: identity?.homeTeam ?? identity?.opponent,
    // Names for the caption only. primaryTeam/secondaryTeam above stay in
    // tokens because they are the TeamLogoImg and resolveSportsImageAsset
    // lookup keys. Tied to the awayTeam/homeTeam branch, not the
    // team/opponent fallback, which is signal-sourced.
    primaryTeamName: identity?.awayTeam ? identity.awayTeamName : undefined,
    secondaryTeamName: identity?.homeTeam ? identity.homeTeamName : undefined,
    player: identity?.player,
    // Gated, not just normalized: a fabricated "Questionable" and a contradicted
    // badge are both withheld here. See badgeableInjuryDesignation for the
    // server-side cause and the fix that lets this come back.
    injuryDesignation: badgeableInjuryDesignation(
      row.injuryDesignation,
      `${row.title} ${row.subtitle ?? ""}`,
      row.injuryDesignationSource,
    ),
    // "per ESPN" beside the badge when the designation is a relaying feed's.
    injuryDesignationAttribution: designationAttribution(row.injuryDesignationSource) ?? undefined,
    opponentLabel: opponentLabelFor(identity, gameMatch),
    // Gated by league: see KICKOFF_TRUSTED_LEAGUES. An untrusted league takes
    // the same blank as a missing time rather than printing one we cannot stand
    // behind.
    kickoff: gameMatch && kickoffIsTrustedForLeague(row.league)
      ? formatKickoff(gameMatch.game.gameDate ?? gameMatch.game.game_time)
      : undefined,
    storyType,
    timestamp: row.timestamp,
    // The evidence stage off the one printed count. See evidenceStageLabel.
    confidence: reports ? evidenceStageLabel(reports) : undefined,
    // The printed count, not the row's stored sourceCount: see printedReportCount.
    sourceCount: reports,
    // "Confirmed" next to "1 report" is the same unbacked claim the timing
    // stage was making. See verifiedClaimIsBacked.
    lifecycle: publicLifecycleLabel(row.lifecycleLabel, {
      sourceCount: reports,
      officialSource: row.officialSource,
    }),
    verification,
    evidence: evidenceLabel(row),
    timing,
    market: row.marketReaction ?? row.market,
    row,
  };
}

/**
 * How long before its game a line move may be called a pre-game market
 * reaction. Outside it the move is just a move, and the card prints its age.
 */
export const PRE_GAME_MARKET_WINDOW_HOURS = 6;

/**
 * The Timing pill. A market move reads "Pre-tip market reaction" (NBA) or
 * "Pre-game market reaction" only when its game starts within
 * PRE_GAME_MARKET_WINDOW_HOURS and has not started, by a kickoff time we trust
 * (KICKOFF_TRUSTED_LEAGUES). Otherwise it prints the age it has ("Updated 4h
 * ago"), or nothing. On prod (2026-12-02) SAS @ DAL, two days out, read
 * "Pre-tip market reaction": publicTimingLabel answered that for any NBA text
 * mentioning a market, with no clock behind it. Non-market timing is unchanged.
 */
function storyTimingLabel(row: SituationRowData, gameMatch: StoryGameMatch | undefined, now: number = Date.now()): string | undefined {
  const raw = row.timingStageLabel ?? row.timingAdvantage;
  // Already a real timing (realTimingStage): print as is, not title-cased.
  if (/^Updated /.test(raw ?? "")) return raw;
  // An evidence stage is not a timing: print the age, or nothing.
  // Only a relative age: a game row's timestamp is its start time ("7:30 PM").
  if (isEvidenceStageTiming(raw)) return /\bago$|^just now$/i.test(row.timestamp ?? "") ? `Updated ${row.timestamp}` : undefined;
  const isMarket = Boolean(row.marketMove) || /market|line move/i.test(String(raw ?? ""));
  if (!isMarket) return publicTimingLabel(raw, row.league);
  const start = gameMatch && kickoffIsTrustedForLeague(row.league)
    ? new Date(gameMatch.game.gameDate ?? gameMatch.game.game_time ?? "").getTime()
    : Number.NaN;
  if (Number.isFinite(start) && start > now && start - now <= PRE_GAME_MARKET_WINDOW_HOURS * 3_600_000) {
    return row.league?.toUpperCase() === "NBA" ? "Pre-tip market reaction" : "Pre-game market reaction";
  }
  return row.timestamp ? `Updated ${row.timestamp}` : undefined;
}

export function toSituationStoryCards(rows: SituationRowData[], games?: readonly AnyBoardGame[]) {
  return rows.map((row) => toSituationStoryCardData(row, games));
}

/**
 * A report count or evidence stage on its own ("2 reports", "Single report /
 * Needs more confirmation"). True of the evidence, not a fact about the story.
 */
const EVIDENCE_COUNT_LINE = /^(?:single (?:report|source)|\d+ (?:reports?|sources?)|needs more confirmation|source check pending)\b/i;

export function isEvidenceCountLine(text?: string | null): boolean {
  return EVIDENCE_COUNT_LINE.test(String(text ?? "").trim());
}

/**
 * Whether a card has at least one line of real fact: who, what or status.
 *
 * A status is the designation badge the card is allowed to print. Otherwise a
 * fact is a story line (deck, What happened, Why it matters, Watch next, or a
 * related item) that is still there after engine state is removed
 * (withoutEngineState), and that is not a report count, a bare designation word
 * or the headline said again.
 *
 * The headline does not count on its own. "Saquon Barkley injury" names a
 * player and a category; with nothing under it, the card says only that an
 * injury story exists.
 */
export function storyCardHasFact(card: SituationStoryCardData): boolean {
  if (card.injuryDesignation) return true;
  const lines = [card.dek, card.whatHappened, card.whyItMatters, card.watchNext, ...(card.relatedItems ?? [])];
  return lines.some((line) => {
    const text = withoutEngineState(line);
    if (!text || isEvidenceCountLine(text) || BARE_DESIGNATION.test(text)) return false;
    return !lineRepeatsTitle(card.headline, text) && text.toLowerCase() !== card.headline.toLowerCase();
  });
}

/**
 * storyCardHasFact for a board situation, through the card every board builds
 * for it. A row the card builder cannot read counts as having a fact: this only
 * ever demotes, and a malformed row must not change who leads or break the
 * board's lead selection.
 */
export function situationHasStoryFact(situation: BoardSituation): boolean {
  try {
    return storyCardHasFact(toSituationStoryCardData(toSituationRowData(situation)));
  } catch {
    return true;
  }
}

export function toQuietLeagueLeadStory(league: "MLB" | "NBA"): SituationStoryCardData {
  const isMlb = league === "MLB";
  const headline = isMlb
    ? "Today's MLB watch: lineups, pitchers, weather, and late scratches"
    : "Tonight's NBA watch: starters, injuries, rotations, and late scratches";
  const dek = isMlb
    ? "EdgeSetter is tracking confirmed lineups, pitcher changes, bullpen usage, weather cells, injury updates, and market movement across today's slate."
    : "EdgeSetter is tracking starter confirmations, injury context, rotation changes, late scratches, and pre-tip market movement across tonight's slate.";
  const relatedItems = isMlb
    ? [
        "Lineup cards posting before first pitch",
        "Pitcher confirmations and bullpen availability",
        "Weather or park conditions affecting totals",
        "Late scratches, roster moves, and movement before public confirmation",
      ]
    : [
        "Starter confirmations before tip",
        "Injury context and warmup reports",
        "Rotation changes and late scratches",
        "Pre-tip movement before public confirmation",
      ];
  const row: SituationRowData = {
    id: `featured-empty-${league.toLowerCase()}`,
    title: headline,
    subtitle: dek,
    league,
    statusLabel: "Developing",
    lifecycleLabel: "Quiet slate",
    sourceProgressLabel: "Checking sources",
    sportsIdentity: { sport: league.toLowerCase() as "mlb" | "nba" },
  };

  return {
    id: row.id,
    league,
    sectionTitle: `${league} Watch Board`,
    headline,
    dek,
    whatHappened: isMlb
      ? "Lineups, pitchers, weather, bullpen usage, injury updates, and market movement are being checked before first pitch."
      : "Starters, injuries, rotations, late scratches, warmups, and market movement are being checked before tip.",
    whyItMatters: "Quiet boards still carry useful sports context because the next confirmation can change lineup, role, fantasy, fan, or market reads.",
    edgeSetterKnows: "EdgeSetter is monitoring source support, timing, confidence, and downstream sports context.",
    watchNext: isMlb
      ? "Watch confirmed lineups, pitcher changes, weather cells, bullpen availability, late scratches, and roster moves."
      : "Watch starter confirmations, warmup reports, injury context, rotation changes, late scratches, and pre-tip movement.",
    relatedItems,
    ctaLabel: "Open Watch Board",
    storyType: "Slate watch",
    lifecycle: "Monitoring",
    verification: "Checking sources",
    evidence: "Nothing verified yet",
    timing: isMlb ? "Before first pitch" : "Before tip",
    row,
  };
}

export function featuredCopy(situation: BoardSituation | null, league: Sport) {
  if (!situation) {
    if (league === "MLB") {
      return {
        title: "Today's MLB watch: lineups, pitchers, weather, and late scratches",
        summary: "EdgeSetter is tracking confirmed lineups, pitcher changes, bullpen usage, weather cells, injury updates, and market movement across today's slate.",
        primaryRead: "Lineup cards, probable and confirmed pitchers, bullpen availability, weather shifts, late scratches, and roster moves stay on the board before first pitch.",
        secondaryRead: "The lead area stays useful even when no story has enough source agreement, timing pressure, or market reaction to elevate.",
        metrics: [],
      };
    }
    if (league === "NBA") {
      return {
        title: "Tonight's NBA watch: starters, injuries, rotations, and late scratches",
        summary: "EdgeSetter is tracking starter confirmations, injury context, rotation changes, late scratches, and pre-tip market movement across tonight's slate.",
        primaryRead: "Starter confirmations, warmup reports, injury updates, rotation changes, late scratches, and public context stay on the board before tip.",
        secondaryRead: "The lead area stays useful even when no story has enough source agreement, timing pressure, or market reaction to elevate.",
        metrics: [],
      };
    }
    if (league === "NFL") {
      return {
        title: "Tonight's NFL watch: injuries, lineups, and pre-game movement",
        summary: "EdgeSetter is tracking injury designations, lineup confirmations, weather notes, and market movement across this week's slate.",
        primaryRead: "Injury reports, practice participation, lineup confirmations, and market movement stay on the board before kickoff.",
        secondaryRead: "The lead area stays useful even when no story has enough source agreement, timing pressure, or market reaction to elevate.",
        metrics: [],
      };
    }
    if (league === "CFB") {
      return {
        title: "This week's CFB watch: injuries, transfers, and market movement",
        summary: "EdgeSetter is tracking injury designations, transfer portal activity, depth chart changes, and market movement across this week's slate.",
        primaryRead: "Injury reports, transfer portal moves, depth chart changes, and market movement stay on the board before kickoff.",
        secondaryRead: "The lead area stays useful even when no story has enough source agreement, timing pressure, or market reaction to elevate.",
        metrics: [],
      };
    }
    return {
      title: "Coverage watch",
      summary: leagueEmptyCopy[league],
      primaryRead: "No developing story is above the monitoring threshold yet.",
      secondaryRead: "Stories only elevate when source agreement, market reaction, or live game state supports it.",
      metrics: [],
    };
  }

  const signal = situation.signal as AnyBoardSignal | undefined;
  const canonical = situation.canonicalSituation as CanonicalSituation | undefined;
  const editorialCopy = league === "MLB" || league === "NBA" || league === "CFB" || league === "NFL";
  const confidenceDelta = canonical?.confidenceHistoryPreview?.[0]?.delta;
  const confidenceDeltaMetric = typeof confidenceDelta === "number" && confidenceDelta !== 0
    ? { label: "Confidence move", value: `${confidenceDelta > 0 ? "+" : ""}${Math.round(confidenceDelta)}`, tone: confidenceDelta > 0 ? "positive" : "warning" }
    : null;
  const escalationState = escalationStateForSituation(situation);
  const reports = printedReportCount(situation);
  const strengthContext = {
    sourceCount: reports,
    verified: isSituationVerified({ escalationState }),
  };
  return {
    // An injury lead's title is the card headline's template, not the feed's
    // own "Cormac Ryan (undisclosed) — Day-to-day" (#151 item 10).
    title: injuryTemplateHeadline(toSituationRowData(situation)) ?? fanFirstTitle(situation, canonical),
    // The lead's summary and "What changed" line, plain like its title.
    summary: plainLine(fanFirstSummary(situation, signal, canonical)),
    primaryRead: plainLine(fanFirstPrimaryRead(situation, signal, canonical)),
    // Nothing. This is the lead block's "Why it matters", and what used to fill
    // it — "2 reports / Validator agreement is partial / developing edge with
    // active evidence" — is the engine's state, printed under every lead whoever
    // it was about. With no story-specific reason to give, the block is omitted
    // (FeaturedSituation renders it only when this is set).
    secondaryRead: undefined,
    metrics: [
      { label: "Story priority", value: editorialCopy ? publicUrgencyLabel(situation.score) : urgencyLabel(situation.score), tone: situation.score >= 82 ? "danger" : situation.score >= 65 ? "warning" : "default" },
      { label: "Confidence", value: evidenceStageLabel(reports), tone: (reports ?? 0) >= 2 ? "positive" : "default" },
      confidenceDeltaMetric,
      // The report count, not evidenceCount (one feed re-polled): see evidenceLabel.
      canonical ? { label: "Evidence", value: editorialCopy ? evidenceCountText(reports) : (reports ?? 0), tone: (reports ?? 0) >= 3 ? "positive" : "default" } : null,
      // A metric LABELLED "Verification" is the last place an unbacked
      // "Confirmed" belongs. See verifiedClaimIsBacked.
      { label: "Verification", value: editorialCopy ? publicLifecycleLabel(situation.lifecycleStage, verifiedClaimContextFor(situation)) : lifecycleDisplayLabel(situation.lifecycleStage), tone: situation.lifecycleStage === "Context Moving" ? "warning" : situation.lifecycleStage === "Resolved / Stale" ? "default" : "positive" },
      leadTimingMetric(situation, editorialCopy),
    ].filter(Boolean) as SituationMetric[],
  };
}

export function situationMatchesPriority(situation: BoardSituation, urgencyFilter: string) {
  if (urgencyFilter === "critical") return situation.escalation === "Breaking" || situation.escalation === "Urgent";
  if (urgencyFilter === "high") return ["Breaking", "Urgent", "Elevated"].includes(situation.escalation);
  return true;
}

export function sortModeFromPriority(sortId: string): BoardSortMode {
  if (sortId === "freshness") return "newest";
  if (sortId === "confidence") return "confidence";
  if (sortId === "movement") return "movement";
  return "priority";
}

export function laneLabel(lane: SituationLane) {
  if (lane === "live") return "Live Game Watch";
  if (lane === "decision") return "Decision Windows";
  if (lane === "confirmed") return "Status Reports";
  if (lane === "background") return "Background Watch";
  return "Escalating Stories";
}

// Single source of truth for "is this situation verified" used by the
// evidence-strength cap. Previously this was inlined at three call sites, two of
// which drifted in casing; keep them in lockstep here so a new state value or an
// upstream casing change can only ever change one definition.
//
// Casing note: `verificationState` is compared against capitalized "Verified"
// (it comes from deriveSignalVerificationState's SituationVerificationState) while
// `escalationState` is compared against lowercase "verified"/"official" (it comes
// from SituationEscalationState). The split is intentional — genuinely different
// upstream fields with different value vocabularies — not an accidental mismatch.
export function isSituationVerified(input: {
  verificationState?: string | null;
  escalationState?: string | null;
}): boolean {
  return (
    input.verificationState === "Verified" ||
    input.escalationState === "verified" ||
    input.escalationState === "official"
  );
}

function escalationStateForSituation(situation: BoardSituation): SituationEscalationState {
  const canonical = situation.canonicalSituation as CanonicalSituation | undefined;
  if (canonical?.lifecycleState === "official") return "official";
  if (canonical?.lifecycleState === "confirmed") return "verified";
  if (canonical?.lifecycleState === "cooling" || canonical?.lifecycleState === "resolved") return "monitoring";
  if (situation.escalation === "Breaking" || situation.escalation === "Urgent") return "escalated";
  if (situation.escalation === "Elevated") return "developing";
  if (situation.lifecycle === "Confirmed") return "verified";
  if (situation.escalation === "Watch") return "developing";
  return "monitoring";
}

function lifecycleStateForLabel(label?: string): "detected" | "developing" | "escalating" | "verified" | "market" | "consensus" | "stale" {
  if (label === "Detected") return "detected";
  if (label === "Escalating") return "escalating";
  if (label === "Verified") return "verified";
  if (label === "Context Moving") return "market";
  if (label === "Consensus Forming") return "consensus";
  if (label === "Resolved / Stale") return "stale";
  return "developing";
}

function lifecycleVisualState(canonical: CanonicalSituation): SituationLifecycleVisualState {
  if (canonical.lifecycleState === "emerging" || canonical.lifecycleState === "watching") return "emerging";
  if (canonical.lifecycleState === "developing") return "developing";
  if (canonical.lifecycleState === "escalating") {
    return canonical.latestEvidence.some((event) => event.marketImpact) ? "market-reacting" : "confirming";
  }
  if (canonical.lifecycleState === "confirmed" || canonical.lifecycleState === "official") return "verified";
  if (canonical.lifecycleState === "cooling") return "cooling";
  if (canonical.lifecycleState === "resolved" || canonical.lifecycleState === "invalidated") return "resolved";
  return "archived";
}

function lifecycleVisualStateForLabel(label?: string): SituationLifecycleVisualState {
  if (label === "Detected") return "emerging";
  if (label === "Escalating") return "confirming";
  if (label === "Verified" || label === "Consensus Forming") return "verified";
  if (label === "Context Moving") return "market-reacting";
  if (label === "Resolved / Stale") return "cooling";
  return "developing";
}

/**
 * "Single report / Validator agreement is partial". The count is the card's
 * one report count. It used to be the canonical `sourceCount` (the engine's
 * snapshots counted as a source, so one feed read "2 reports"), and the
 * no-agreement branch added "12 evidence events": one feed re-polled, a third
 * number on the same card. The agreement is the only thing printed next to it.
 */
function sourceProgressLabel(_canonical: CanonicalSituation, reports: number | undefined) {
  // The count alone. The validator agreement it used to carry ("Single report
  // / Validator agreement is partial") is the engine's score, not a fact
  // about the sources. See lib/engineRationale.
  return reportCountText(reports);
}

function evidenceChain(canonical: CanonicalSituation, reports: number | undefined): SituationEvidenceStep[] {
  const hasMarket = canonical.latestEvidence.some((event) => event.marketImpact);
  const hasOfficial = canonical.lifecycleState === "official" || canonical.lifecycleState === "confirmed";
  const uncertain = canonical.confidenceFactors.whatRemainsUncertain.length > 0;
  const count = reports ?? 0;
  const sourceState = count >= 3 ? "complete" : count >= 2 ? "active" : "caution";
  const confidenceState = canonical.confidence >= 75 ? "complete" : canonical.confidence >= 55 ? "active" : "caution";
  const timingState = canonical.timingPressure === "critical" || canonical.timingPressure === "high"
    ? "active"
    : canonical.timingPressure === "inactive" ? "quiet" : "complete";

  return [
    { label: "Reports", value: sourceConvergenceStage(canonical, reports), state: sourceState },
    // The report count, not evidenceCount: the odds feed writes an evidence
    // event per poll, so "12 events" was one feed counted twelve times.
    { label: "Evidence", value: reportCountText(reports), state: sourceState },
    { label: "Confidence", value: confidenceMovementSummary(canonical, reports), state: confidenceState },
    { label: "Timing", value: timingStageLabel(canonical), state: timingState },
    {
      label: hasOfficial ? "Official" : hasMarket ? "Market reaction" : "Watch next",
      value: hasOfficial ? "Confirmed update" : hasMarket ? "Market moving" : uncertain ? "Still open" : "Quiet",
      state: hasOfficial ? "complete" : hasMarket ? "active" : uncertain ? "caution" : "quiet",
    },
  ];
}

function fallbackEvidenceChain(situation: BoardSituation): SituationEvidenceStep[] {
  const sourceCount = printedReportCount(situation) ?? 0;
  const hasMarket = Boolean(situation.movementLabel);
  return [
    { label: "Reports", value: fallbackSourceStage(situation), state: sourceCount > 1 ? "active" : "caution" },
    { label: "Evidence", value: reportCountText(sourceCount), state: sourceCount > 1 ? "active" : "caution" },
    { label: "Confidence", value: fallbackConfidenceStage(situation), state: situation.confidence >= 75 ? "complete" : situation.confidence >= 55 ? "active" : "caution" },
    ((timing) => timing ? { label: "Timing", value: timing, state: situation.isActionable ? "active" : "quiet" } as SituationEvidenceStep : null)(realTimingStage(fallbackTimingStage(situation), situation)),
    { label: hasMarket ? "Market reaction" : "Watch next", value: hasMarket ? "Market moving" : "Quiet", state: hasMarket ? "active" : "quiet" },
  ].filter(Boolean) as SituationEvidenceStep[];
}

/**
 * Evidence-stage words that reached the Timing tile: verifiedTimingStage and
 * signalTimingAdvantage answer "single report" / "3 reports; context shifted",
 * and publicTimingLabel title-cased that into "Single Report" under a label
 * that says Timing. How many reports back a story is the Reports tile's to say.
 */
const EVIDENCE_STAGE_TIMING = /^(?:single report|\d+ reports?)(?:\s*;.*)?$/i;

export function isEvidenceStageTiming(value?: string | null): boolean {
  return EVIDENCE_STAGE_TIMING.test(String(value ?? "").trim());
}

/** "Updated 14h ago" from when the situation last changed, or undefined. */
export function updatedAgoLabel(situation: BoardSituation, now: number = Date.now()): string | undefined {
  const iso = lastUpdatedIso(situation);
  const ms = iso ? now - Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "Updated just now";
  if (m < 60) return `Updated ${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `Updated ${h}h ago`;
  return `Updated ${Math.floor(h / 24)}d ago`;
}

/** A timing stage, or a real timing in place of an evidence stage, or undefined (tile omitted). */
function realTimingStage(stage: string, situation: BoardSituation): string | undefined {
  return isEvidenceStageTiming(stage) ? updatedAgoLabel(situation) : stage;
}

/** The lead's Timing metric, or null (omitted) when all it had was an evidence stage and no time. */
function leadTimingMetric(situation: BoardSituation, editorialCopy: boolean): SituationMetric | null {
  const tone = situation.isActionable ? "positive" : "warning";
  if (isEvidenceStageTiming(situation.timingAdvantage)) {
    const updated = updatedAgoLabel(situation);
    return updated ? { label: "Timing", value: updated, tone } : null;
  }
  return { label: "Timing", value: editorialCopy ? publicTimingLabel(situation.timingAdvantage, situation.league) : timingMetricLabel(situation.timingAdvantage), tone };
}

function confidenceMovementSummary(canonical: CanonicalSituation, reports: number | undefined) {
  // The engine's own score moving is not a story fact ("building +7" is
  // "Confidence building +N" in short), and one source cannot read "strong".
  // The evidence stage stands in for both. See evidenceStageLabel.
  if ((reports ?? 0) < 2) return evidenceStageLabel(reports);
  if (canonical.confidence >= 75) return "strong support";
  if (canonical.confidence >= 55) return "forming";
  return "thin";
}

/**
 * The latest confidence reason that says something about THIS story, or
 * undefined.
 *
 * Every reason the engine writes today is one of the fixed sentences in
 * TEMPLATE_SENTENCES — on prod (2026-11-20) all 400 canonical rows carried
 * "Official confirmation materially supports the situation" (294), "Independent
 * confirmations show convergence beyond a single source" (105) or "Market
 * movement aligns with the reported development" (1). So in practice this is
 * undefined, and the "Why it matters" tile it feeds is omitted.
 *
 * The two old fallbacks are gone on purpose. The evidence summary is the
 * pipeline headline ("DAL: +48.5 → +54.5"), which is "What happened" in its
 * mangled form, and "N evidence events attached" is a count, not a reason.
 */
function evidenceGrowthLabel(canonical: CanonicalSituation) {
  for (const reason of canonical.confidenceHistoryPreview[0]?.reasons ?? []) {
    const specific = withoutTemplateSentences(fanSafeContext(reason));
    if (specific) return specific;
  }
  return undefined;
}

/**
 * Sentences the pipeline writes identically on every story of a kind. Each is
 * true of the engine's state or of a category, never of the story it is printed
 * under, so none of them is a reason that story matters.
 *
 * Matched loosely on purpose: publicStoryText rewrites "Market movement" to
 * "market reaction" and "official confirmation" to "official update" before
 * some of these reach here.
 *
 * Sources: server/pipeline/situations-confidence.ts (the engine's confidence
 * reasons), processor.ts handleInjuryUpdate / handleLineMove (`why_it_matters`)
 * and publicDisplayHygiene's routine-roster rewrite.
 */
const TEMPLATE_SENTENCES: readonly RegExp[] = [
  /materially supports the situation/i,
  /convergence beyond a single source/i,
  /aligns with the reported development/i,
  /validator agreement supports the current read/i,
  /freshness is weak; confidence is restrained/i,
  /contradictory evidence applied an explicit penalty/i,
  /confidence is supported by moderate evidence/i,
  /confidence remains low and watch-only/i,
  // "<player> is a confirmed scratch — direct market impact expected." It is
  // written for every OUT designation, and a single wire's designation is not a
  // confirmation of anything — see verifiedClaimIsBacked.
  /is a confirmed scratch\s*[—–-]+\s*direct market impact expected/i,
  // Written for every designation that is not OUT — including the
  // "Questionable" processor.ts invents when the feed sent none (#96/#97).
  /status is uncertain; wait for a final designation/i,
  /may be reacting to new sports context before (?:full )?public confirmation/i,
  /diverges from public consensus and may confirm/i,
  /routine roster moves matter only when/i,
];

/** The value with every template sentence removed, or undefined if nothing is left. */
export function withoutTemplateSentences(value?: string | null): string | undefined {
  // splitSentences, not split(/(?<=[.!?])\s+/): that cut "T.J. Bass is a
  // confirmed scratch — …" after "T.J.", dropped the rest as a template
  // sentence and printed "T.J." as the card's "Why it matters".
  const kept = splitSentences(value)
    .filter((sentence) => sentence.trim() && !TEMPLATE_SENTENCES.some((pattern) => pattern.test(sentence)));
  const text = kept.join(" ").trim();
  return text || undefined;
}

function sourceConvergenceStage(_canonical: CanonicalSituation, reports: number | undefined) {
  if ((reports ?? 0) >= 3) return "source agreement";
  if ((reports ?? 0) >= 2) return "corroborated";
  return "single-source";
}

function sourceReliabilityLabel(canonical: CanonicalSituation) {
  const reliability = canonical.confidenceFactors.scores.source_reliability;
  if (reliability >= 18) return "reliable report support";
  if (reliability >= 12) return "moderate report support";
  return "limited report support";
}

function timingStageLabel(canonical: CanonicalSituation) {
  if (canonical.lifecycleState === "official") return "official confirmation";
  if (canonical.lifecycleState === "confirmed") return "public confirmation";
  if (canonical.lifecycleState === "cooling") return "fully priced";
  if (canonical.lifecycleState === "resolved" || canonical.lifecycleState === "archived" || canonical.lifecycleState === "invalidated") return "cooling story";
  if (canonical.latestEvidence.some((event) => event.marketImpact)) return "Market moving";
  if (canonical.timingPressure === "critical" || canonical.timingPressure === "high") return "new signal";
  if (canonical.timingPressure === "medium") return "developing window";
  if (canonical.timingPressure === "low") return "quiet board";
  return "cooling story";
}

function fallbackSourceProgress(situation: BoardSituation) {
  const count = printedReportCount(situation) ?? 0;
  if (count >= 3) return `${count} reports attached`;
  if (count >= 2) return `${count} reports / corroborated`;
  if (count === 1) return "Single report / Needs more confirmation";
  return "Source check pending";
}

function fallbackSourceStage(situation: BoardSituation) {
  const count = printedReportCount(situation) ?? 0;
  if (count >= 3) return "reports attached";
  if (count >= 2) return "corroborated";
  return "single-source";
}

function fallbackConfidenceStage(situation: BoardSituation) {
  // "strong support" needs a second report to have supported anything.
  // With one, a high signal confidence is the pipeline's prior for
  // that one wire, and publicConfidenceLabel already caps the same row to
  // "Still forming" a few pixels away; this says the same thing.
  if (situation.confidence >= 80 && (printedReportCount(situation) ?? 0) <= 1) return "forming";
  if (situation.confidence >= 80) return "strong support";
  if (situation.confidence >= 60) return "building";
  return "forming";
}

function fallbackTimingStage(situation: BoardSituation) {
  if (situation.lifecycleStage === "Context Moving" || situation.movementLabel) return "Market moving";
  if (situation.lifecycleStage === "Consensus Forming") return "consensus forming";
  // This one line was the origin of all five surfaces that printed
  // "ES Agents verified": the watch-next tile, the Edge-Setter-knows line, the
  // timing chip, the row's timing stage and the related-items list. 36 of the
  // 37 rows making the claim on prod carry a single source, and nothing backs
  // it but a designation string from that one wire.
  //
  // The lifecycle stage itself is left alone — it feeds lane assignment and
  // ranking, and this is a copy fix, not a re-ranking. Only the printed words
  // change. See verifiedClaimIsBacked.
  if (situation.lifecycleStage === "Verified") return verifiedTimingStage(situation);
  if (situation.lifecycleStage === "Resolved / Stale") return "cooling story";
  if (situation.isActionable && situation.escalation === "Watch") return "developing window";
  if (situation.isActionable) return "new development";
  return "quiet board";
}

/**
 * What to print for a situation the pipeline marked Verified: how many reports
 * it has, and no verification word.
 *
 * "Verified" / "ES Agents verified" says someone checked a claim. No field the
 * card carries names what was checked or who checked it, and the count behind
 * the word is not a count of independent sources: a game row sums its matching
 * signals' counts (CAR @ TB printed "ES Agents verified" off four one-wire
 * ESPN rows about four different players), and a canonical row's sourceCount
 * includes the engine's own snapshots. So the stage prints the count it has —
 * "2 reports", "single report" — which is true whatever the sources are.
 *
 * An OUT designation used to print "Reported out" here. That restated the OUT
 * badge beside it as a timing word, and through storyWatchNext filled the
 * Watch next tile with it; the designation is the badge's to print, behind
 * badgeableInjuryDesignation.
 */
function verifiedTimingStage(situation: BoardSituation) {
  const count = printedReportCount(situation) ?? 0;
  return count >= 2 ? `${count} reports` : "single report";
}

/** The source context that decides whether a situation's "Verified" is earned. */
function verifiedClaimContextFor(situation: BoardSituation) {
  return {
    sourceCount: printedReportCount(situation),
    officialSource: hasOfficialSource(situation.signal as AnyBoardSignal | undefined),
  };
}

/**
 * Whether an official source is attached — an injury report, a depth chart or a
 * transaction wire. Same test signalBoardUx uses for the same question; it is
 * repeated rather than imported because that module is upstream of this one.
 */
function hasOfficialSource(signal?: AnyBoardSignal) {
  return hasOfficialSourceEntry(signal?.sourceLabels, signal?.sourceTypes);
}

function urgencyLabel(score: number) {
  if (score >= 95) return "High";
  if (score >= 78) return "Elevated";
  if (score >= 58) return "Watch";
  return "Monitor";
}

function lifecycleDisplayLabel(label?: string) {
  return publicLifecycleLabel(label);
}

function sportsIdentityForSituation(situation: BoardSituation, canonical?: CanonicalSituation): SituationRowData["sportsIdentity"] {
  const teams = canonical?.teams ?? [];
  const sport = situation.league === "MLB" ? "mlb"
    : situation.league === "NBA" ? "nba"
      : situation.league === "NFL" ? "nfl"
        : situation.league === "CFB" ? "cfb"
          : undefined;
  const guard = (v: string | undefined) => (v && isValidTeamToken(v, sport)) ? v : undefined;
  const awayTeam = guard(situation.awayTeam ?? teams[0] ?? situation.team);
  const homeTeam = guard(situation.homeTeam ?? teams[1] ?? situation.opponent);
  // Same gate cfbMatchupLabelFromIdentity uses, for the same reason: without a
  // real away/home pair these are injury-adapter abbreviations, where FLA
  // genuinely is Florida and the mascot-slice table would mis-resolve it.
  const sideKnown = Boolean(guard(situation.awayTeam) && guard(situation.homeTeam));
  // Stored names come off the games row the situation was built from, so they
  // need no league gate — a feed that named the team named that team.
  const stored = storedGameNames(situation.game as AnyBoardGame | undefined);
  const nameFor = (token: string | undefined, storedName: string | undefined) =>
    teamDisplayName(token, storedName, sideKnown ? situation.league : undefined);
  return {
    awayTeam,
    homeTeam,
    awayTeamName: nameFor(awayTeam, stored.away),
    homeTeamName: nameFor(homeTeam, stored.home),
    team: guard(situation.team ?? teams[0]),
    opponent: guard(situation.opponent ?? teams[1]),
    player: canonical?.players?.[0] ?? situation.player,
    // Passenger for the story-card headshot — only present when the canonical
    // situation resolved a roster-backed ESPN id.
    playerEspnId: canonical?.playerEspnId,
    // Jersey number passenger, parallel to playerEspnId — drives the
    // jersey-number story-card treatment when present.
    playerJersey: canonical?.playerJersey,
    // Recorded BEFORE the `?? situation.team` fallbacks above collapse the
    // distinction — see SituationSportsIdentity.sideKnown.
    sideKnown,
    sport,
  };
}

function matchupFromIdentity(identity?: SituationRowData["sportsIdentity"]) {
  const away = identity?.awayTeam ?? identity?.team;
  const home = identity?.homeTeam ?? identity?.opponent;
  if (away && home && away !== home) return `${away} @ ${home}`;
  return away ?? home;
}

function storyTypeFromRow(row: SituationRowData) {
  const text = `${row.title} ${row.subtitle ?? ""} ${row.market ?? ""} ${row.tags?.join(" ") ?? ""}`.toLowerCase();
  if (text.includes("injury") || text.includes("questionable") || text.includes("availability")) return "Availability watch";
  if (text.includes("lineup") || text.includes("scratch")) return "Lineup watch";
  if (text.includes("pitcher") || text.includes("starter")) return "Pitcher watch";
  if (text.includes("weather")) return "Weather watch";
  if (text.includes("market") || text.includes("movement")) return "Market reaction";
  // A roster move is a roster move, game or not. "Matchup watch" sat on 22
  // gameless MLB DFAs because `matchup` falls back to the team alone.
  if (/designated for assignment|\broster\b|\btransaction\b|\breleased\b|\bwaived\b|\btraded\b|\bsigned\b|\bclaimed\b|\boptioned\b|\brecalled\b/.test(text)) return "Roster move";
  // Only a real pairing is a matchup: both sides, from a games row.
  if (row.sportsIdentity?.sideKnown && row.matchup) return "Matchup watch";
  return publicLifecycleLabel(row.lifecycleLabel) ?? "Developing story";
}

function confidenceFromRow(row: SituationRowData) {
  const confidenceMetric = row.metrics?.find((metric) => metric.label.toLowerCase().includes("confidence"));
  if (confidenceMetric) return String(confidenceMetric.value);
  return row.confidenceNote?.match(/\d+%/)?.[0];
}

/**
 * The Evidence tile prints the card's one report count. It used to print
 * evidenceCount as "reports": the odds feed writes an evidence event per poll,
 * so PHI@ATL read "12 reports" beside "Single report" (prod, 2026-12-02).
 */
function evidenceLabel(row: SituationRowData) {
  const reports = printedReportCount(row);
  if (reports) return evidenceCountText(reports);
  if (row.evidenceGrowthLabel) return publicStoryText(row.evidenceGrowthLabel, row.league);
  return undefined;
}

function cleanStoryLine(value?: string) {
  return tightenSentence(publicStoryText(fanSafeContext(value), undefined)?.trim() || "");
}

function editorialHeadline(row: SituationRowData, matchup?: string) {
  return withoutScoreFragment(buildEditorialHeadline(row, matchup));
}

/**
 * A game score ("38-20", "38–20", "38 - 20") removed, and with it a lone
 * trailing number a parser cut a score in half to leave ("CAR @ TB 38").
 * Market numbers survive: they carry a decimal or a sign ("-3.5", "48.5 →
 * 54.5"), and the lookarounds refuse a digit, sign, point or arrow beside them.
 */
function withoutScoreFragment(value: string): string {
  return value
    .replace(/(?<![\d.+−-])\b\d{1,3}\s*[-–]\s*\d{1,3}\b(?![\d.])/g, " ")
    .replace(/(@\s*[A-Z]{2,4})\s+\d{1,3}\b(?![\d.])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * An injury story's headline from structured facts: player, body part when the
 * report names one, team. Shared by card headlines and the lead's title, so
 * "Cormac Ryan (undisclosed) — Day-to-day" (an injury feed's own title) prints
 * on neither (#151 item 10). Undefined for anything that is not an injury row.
 */
export function injuryTemplateHeadline(row: SituationRowData): string | undefined {
  if (row.kind === "game") return undefined;
  const context = `${row.title} ${row.subtitle ?? ""} ${row.market ?? ""}`.toLowerCase();
  const player = row.sportsIdentity?.player ?? playerFromRawTitle(row.title);
  if (!player) return undefined;
  const team = row.sportsIdentity?.team ?? row.sportsIdentity?.awayTeam ?? teamFromRawTitle(row.title);
  const subject = team && team !== player ? `${team} availability` : "availability";
  const injury = injuryPart(context);
  if (injury) return `${player} ${injury} injury puts ${subject} in focus`;
  // An injury row whose feed gave no body part ("James Neal III (Undisclosed)
  // — OUT", ESPN's own injury-type value) fell through to the raw title. Same
  // template from the same structured facts, without the part we do not have.
  // The designation is the badge's to print (badgeableInjuryDesignation).
  if (isInjuryRow(row)) return `${player} injury puts ${subject} in focus`;
  return undefined;
}

function buildEditorialHeadline(row: SituationRowData, matchup?: string) {
  // `raw` is only ever printed — it is the final fallthrough below and nothing
  // branches on it — so it is the one place the names version belongs. Every
  // predicate under it keeps reading `row.title`, which stays in tokens.
  //
  // A game row's title is "<away> @ <home> <score>". The score is never part
  // of a headline (withoutScoreFragment), and the title is never read for a
  // player: there is none in it, and the parser's "everything before the first
  // hyphen" took "CAR @ TB 38" out of "CAR @ TB 38-20".
  const isGameRow = row.kind === "game";
  // "Player (LAC) — coaching firing" and "LAC operator note" are stored shapes,
  // not headlines: "<TEAM>: <plain event>" instead (lib/plainTitle).
  const placeholder = isGameRow ? undefined : placeholderHeadline(row);
  if (placeholder) return placeholder;
  const raw = withoutScoreFragment(cleanRawReport(plainStoryTitle(row.titleLabel ?? row.title, row.subtitle)));
  const context = `${row.title} ${row.subtitle ?? ""} ${row.market ?? ""}`.toLowerCase();
  const player = row.sportsIdentity?.player ?? (isGameRow ? undefined : playerFromRawTitle(row.title));
  const team = row.sportsIdentity?.team ?? row.sportsIdentity?.awayTeam ?? teamFromRawTitle(row.title);
  const opponent = row.sportsIdentity?.opponent ?? row.sportsIdentity?.homeTeam;

  const injuryHeadline = injuryTemplateHeadline(row);
  if (injuryHeadline) return injuryHeadline;

  if (isMarketDominantTitle(row.title) || context.includes("market")) {
    const label = namedMatchup(row.sportsIdentity) ?? cleanPublicMatchupLabel(matchup, team, opponent);
    // What the move actually was, when we resolved one. The old headline here
    // read "<matchup> line movement follows late availability context" (or
    // "late roster context" in MLB) on EVERY market row in the league — it
    // asserted a cause, the same cause every time, that no field on the row
    // supports. A line move is a line move; a roster or availability story
    // behind it is a separate claim with separate evidence.
    const moved = marketMoveHeadline(row, label || team);
    if (moved) return moved;
    if (!label) return publicFallbackLabel(context, row.league);
    return `${label} market moves`;
  }

  if (context.includes("lineup") || context.includes("scratch") || context.includes("starter")) {
    const subject = team || matchup;
    if (!subject) return publicFallbackLabel(context, row.league);
    return row.league === "MLB"
      ? `Late ${subject} lineup update could change first-pitch plans`
      : `Late ${subject} starter update could change rotation plans`;
  }

  if (row.league === "MLB" && context.includes("pitcher")) {
    return `${team || matchup || "MLB"} pitching update moves the slate`;
  }

  return conciseHeadline(raw, row.league);
}

/**
 * Two pieces of card copy are the same claim when they reduce to the same
 * words, or when one wholly contains the other — `storyWhatHappened` can wrap
 * the subtitle in a lead-in, which still leaves the reader reading it twice.
 *
 * Containment only counts past 20 characters: a short fragment inside a longer
 * sentence is a coincidence, not a duplicate.
 */
/**
 * "DAL total moves 48.5 → 54.5" / "DAL spread moves −3.5 → −4.5", or the
 * no-opener form "DAL total 54.5" (the current line, not a move).
 *
 * Undefined when the row carries no resolved move, or when there is nothing to
 * call the game by — a headline is the one line that has to stand alone, and
 * "total moves 48.5 → 54.5" with no subject does not.
 */
function marketMoveHeadline(row: SituationRowData, subject?: string): string | undefined {
  const move = row.marketMove;
  if (!move || move.kind === "unknown") return undefined;
  const who = subject?.trim();
  if (!who) return undefined;
  // move.text already carries the market word and the numbers in the form the
  // card uses; the headline needs the same facts read as a sentence, so it is
  // rebuilt rather than embedded.
  const numbers = move.text.replace(/^(Total|Spread|[A-Z]{2,5})\s*/, "");
  return move.fromOpener
    ? `${who} ${move.kind} moves ${numbers}`
    : `${who} ${move.kind} ${numbers}`;
}

/**
 * "Iowa State Cyclones at UCF Knights" — only when the situation carries the
 * games row it is about (`sideKnown`), so "at" is the row's own away/home
 * order and not a guess from a signal's subject-then-opponent pair. Signal
 * rows get that row from their `game_id`; see toBoardSignalSituation.
 *
 * Both sides or neither: half a named matchup next to a token reads as two
 * different teams.
 */
function namedMatchup(identity?: SituationRowData["sportsIdentity"]): string | undefined {
  if (!identity?.sideKnown) return undefined;
  const away = identity.awayTeamName?.trim();
  const home = identity.homeTeamName?.trim();
  if (!away || !home || away === home) return undefined;
  return `${away} at ${home}`;
}

function isSameClaim(left?: string, right?: string): boolean {
  const norm = (v?: string) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const a = norm(left);
  const b = norm(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  return shorter.length >= 20 && longer.includes(shorter);
}

/** The value, unless it is already being said by `against`. */
function dedupeAgainst(value: string | undefined, against: string | undefined): string | undefined {
  return value && isSameClaim(value, against) ? undefined : value;
}

function editorialDeck(row: SituationRowData, headline: string): string | undefined {
  // On a resolved market move all three candidates are the SAME claim, and the
  // one that wins — `subtitle` — is the mangled form: the canonical lane's
  // subtitle is the pipeline summary, so the deck printed "DAL: +48.5 → +54.5"
  // directly above a "What happened" tile that had just said "Total 48.5 →
  // 54.5". The move belongs in one place, and `storyWhatHappened` is where it
  // leads, so the deck skips straight to whatever else the row can offer.
  //
  // A bare designation word ("out", "inactive") is not a deck, for the same
  // reason it is not a "What happened" (BARE_DESIGNATION): it is ESPN's note
  // when it has nothing to say, printed under an OUT badge that already said it.
  //
  // Nor is an in-game recap of a game that is now final ("Simon exited the
  // second quarter of Sunday's contest ..."): it describes that finished game,
  // and printed as the story's second sentence it reads as today's news. See
  // withdrawFinishedInGameDesignations, which sets the flag.
  //
  // Omitted, not replaced: the next candidates are "market reaction quiet" and
  // the signal type, which would put filler where the note was.
  if (!row.marketMove && subtitleIsNotADeck(row)) return undefined;
  const candidates = (row.marketMove ? [] : [row.subtitle, row.marketReaction, row.market])
    .map((v) => cleanStoryLine(v))
    .filter(Boolean) as string[];
  const summary = candidates.find((s) => s.toLowerCase() !== headline.toLowerCase());
  if (summary) return summary;
  const specific = situationDek(row);
  if (specific) return specific;
  // No per-league fallback. A deck is the story's own second sentence; when the
  // story has not given us one, "EdgeSetter is tracking depth chart, injury
  // designations, snap share..." is the same sentence under every NFL headline
  // on the page. The deck is dropped instead.
  return undefined;
}

/** The subtitle is a bare designation word, or a recap of a game that is now final. */
function subtitleIsNotADeck(row: SituationRowData): boolean {
  const subtitle = cleanStoryLine(row.subtitle);
  if (!subtitle) return false;
  if (!specificOrNothing(subtitle)) return true;
  return Boolean(row.recapOfFinishedGame && isInGameInjuryRecap(subtitle));
}

function situationDek(row: SituationRowData): string | undefined {
  const player = row.sportsIdentity?.player ?? playerFromRawTitle(row.title);
  const team = row.sportsIdentity?.team ?? row.sportsIdentity?.awayTeam ?? teamFromRawTitle(row.title);
  const opponent = row.sportsIdentity?.opponent ?? row.sportsIdentity?.homeTeam;
  const ctx = row.title.toLowerCase();
  const movementNote = row.marketReaction ? ` ${cleanStoryLine(row.marketReaction)}.` : "";

  const confirmedStarter = (ctx.includes("confirmed") || ctx.includes("confirm")) && (ctx.includes("starter") || ctx.includes("pitcher"));
  const confirmedLineup = (ctx.includes("confirmed") || ctx.includes("confirm")) && (ctx.includes("lineup") || ctx.includes("batting order"));
  const lineupScratch = ctx.includes("lineup") || ctx.includes("scratch");
  const pitcherWatch = ctx.includes("pitcher") || ctx.includes("pitching");

  if (confirmedStarter) {
    const who = player ?? team ?? "The starter";
    const against = opponent ? ` against ${opponent}` : team && row.matchup ? ` in ${row.matchup}` : "";
    return `${who} is confirmed to start${against}.${movementNote} Watch for lineup and bullpen decisions before first pitch.`;
  }

  if (confirmedLineup) {
    const who = team ?? player ?? "The lineup";
    const against = opponent ? ` against ${opponent}` : "";
    return `${who} lineup is confirmed${against}.${movementNote} Watch how the confirmation affects fantasy, market, and game-state reads.`;
  }

  if (lineupScratch && (player || team)) {
    const who = player ? `${player}${team ? ` (${team})` : ""}` : team!;
    return row.league === "NBA"
      ? `${who} is out of the lineup.${movementNote} Watch how the team adjusts rotation and usage before tip.`
      : `${who} is out of the lineup.${movementNote} Watch how the team adjusts the batting order and bullpen before first pitch.`;
  }

  if (pitcherWatch && (player || team)) {
    const who = player ?? team!;
    const against = opponent ? ` against ${opponent}` : row.matchup ? ` in ${row.matchup}` : "";
    return `${who}${against} is the lead pitching context.${movementNote} Watch for bullpen availability, weather, and market response before first pitch.`;
  }

  return undefined;
}

function relatedWatchItems(row: SituationRowData, lines: { headline: string; whatHappened?: string; whyItMatters: string; watchNext: string }) {
  // The headline is not one of them. The lead block prints this list directly
  // under the headline, and its first entry used to be the headline again.
  //
  // The timing stage is not one of them either. It is always a lifecycle word
  // ("official confirmation", "public confirmation", "Market moving"), and the
  // Timing pill prints the card's timing already. On prod (2026-12-10) the NFL
  // lead, Saquon Barkley (PHI), had no other line, so cleanStoryLine's
  // "official confirmation" → "official update" was the lead's entire body.
  const items = [
    lines.watchNext,
    row.sourceProgressLabel ? cleanStoryLine(row.sourceProgressLabel) : undefined,
  ]
    .map((item) => withoutEngineState(item))
    .filter((item): item is string => Boolean(item) && !isSameClaim(item as string, lines.headline));
  return Array.from(new Set(items.map((item) => tightenSentence(item)))).slice(0, 4);
}

function storyWhatHappened(row: SituationRowData) {
  const headline = editorialHeadline(row, row.matchup ?? matchupFromIdentity(row.sportsIdentity));
  // A resolved market move states the market and the two numbers itself, so it
  // leads. Everything the row would otherwise have offered here says the same
  // thing wrong: `subtitle` on a game row is the pipeline headline, which reads
  // "MIL: +225.5 → +228.5" for a TOTAL, and on a signal row it is the body,
  // which asserts "from the opener" for an open the games row has since
  // replaced. Neither is cleaned up by rewording — the fix is to print the
  // move we actually resolved.
  //
  // The number sentence stands alone. It used to be followed by "The market
  // moved before the full lineup, pitching, injury, or weather picture was
  // clear." (or the NBA "pre-tip ... availability" version) on every market
  // card in the league: a claim about what the market knew, made identically
  // for every move, with no field on the row behind it.
  // A move from a checkable opener only. Without one the "move" is the current
  // line, which the headline already prints, and it is not a thing that
  // happened.
  if (row.marketMove) return row.marketMove.fromOpener ? `${row.marketMove.text}.` : undefined;
  const summary = cleanStoryLine(row.subtitle ?? row.marketReaction ?? row.market);
  // Through plainStoryTitle like the headline: the line is often the
  // processor's own headline, "LAC — coaching firing" or
  // "Player (PHI) — placed on injured reserve" ("LAC: coaching firing").
  // Compared with the headline AFTER that rewrite: the plain line is often the
  // headline itself, and printing it twice says nothing new.
  // Same event in the same or a vaguer wording counts as the headline too.
  const notHeadline = (line?: string) => (line && !lineRepeatsTitle(headline, line) ? line : undefined);
  if (summary && summary.toLowerCase() !== headline.toLowerCase()) return notHeadline(plainLine(specificOrNothing(factualEvent(summary, row))));
  return notHeadline(plainLine(specificOrNothing(factualEvent(cleanRawReport(row.title), row))));
}

/** plainStoryTitle for a line that may be absent. */
function plainLine(value?: string): string | undefined {
  return value ? plainStoryTitle(value) : undefined;
}

/**
 * A designation word on its own. ESPN's NFL feed sends the note "out" or
 * "inactive" when it has nothing else to say, and that note became the whole
 * "What happened" tile ("What happened: out") right under an OUT badge.
 */
const BARE_DESIGNATION = /^\s*(?:out|inactive|questionable|doubtful|probable|day[- ]to[- ]day|ir|injured reserve|active|healthy)\s*\.?\s*$/i;

/** The value, or undefined when it says nothing specific to this story. */
function specificOrNothing(value?: string): string | undefined {
  const text = value?.trim();
  if (!text || BARE_DESIGNATION.test(text)) return undefined;
  return text;
}

function storyWhyItMatters(row: SituationRowData): string | undefined {
  // No keyword templates. The two branches that used to live here were chosen
  // by searching the row's own text for "market" or "injury" and then printing
  // one sentence per league — so every market story in CFB said the same thing
  // about depth charts and scheme reads, and every NBA move said the same
  // thing about rotations, whoever the story was about. A sentence that is
  // identical on every card in a league is not a reason the story matters; it
  // is a label for the league.
  //
  // What is left is the row's OWN evidence growth, with the pipeline's fixed
  // sentences already removed (see withoutTemplateSentences). When the row has
  // none, or it only repeats what happened, the tile is omitted — the same
  // choice storyWatchNext made.
  if (!row.evidenceGrowthLabel) return undefined;
  const why = cleanStoryLine(row.evidenceGrowthLabel);
  return dedupeAgainst(why || undefined, storyWhatHappened(row));
}

function storyWatchNext(row: SituationRowData): string | undefined {
  // The three engine-state sentences are not a next step. See
  // isGenericUncertaintyLine for what they are and how many rows they cover.
  const uncertainty = isGenericUncertaintyLine(row.uncertaintyLabel) ? undefined : row.uncertaintyLabel;
  const watch = uncertainty ? cleanStoryLine(uncertainty) : undefined;
  // No timing-stage fallback. timingStageLabel is always one of a fixed set of
  // stage words ("Market moving", "Reported out", "ES Agents verified",
  // "developing window" ...), and the TIMING pill already prints it. Under a
  // "Watch next" label it named nothing to watch: on prod (2026-12-01) 19 of
  // the 25 NFL cards carried one, 17 of them "Early market reaction". Nor the
  // per-league sentence that preceded it, which was the same on every card.
  // When the situation has no specific open question, the tile is omitted.
  return watch || undefined;
}

const SOURCE_NOISE_PATTERNS = [
  /transfer your tickets/i,
  /download tickets/i,
  /how to transfer/i,
  /&amp;/,
  /roster move changes roster availability and may affect downstream/i,
  /may affect downstream sports context/i,
];

export function isSourceNoise(value?: string | null): boolean {
  if (!value) return false;
  return SOURCE_NOISE_PATTERNS.some((pattern) => pattern.test(value));
}

function cleanRawReport(value?: string | null) {
  return publicStoryText(value ?? "")
    .replace(/\([^)]{28,}\)/g, "")
    .replace(/\s+[—-]\s*(OUT|QUESTIONABLE|DOUBTFUL|PROBABLE|ACTIVE|INACTIVE)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function conciseHeadline(value: string, league?: string) {
  const clean = cleanRawReport(value)
    .replace(/\breports?\b\.?$/i, "")
    .replace(/\bper\s+[A-Z][A-Za-z\s.]+$/i, "")
    .trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length <= 11) return clean;
  return `${words.slice(0, 11).join(" ")}`;
}

/**
 * The name in "<Player> (<injury>) — <status>". Undefined for anything that
 * cannot be a name: digits ("CAR @ TB 38", cut from a score) or a matchup
 * separator.
 */
function playerFromRawTitle(value?: string) {
  const match = value?.match(/^([^()—-]{3,60})\s*(?:\(|—|-)/);
  const name = match?.[1]?.trim();
  if (!name || /\d|@|\bvs\.?\b/i.test(name) || isPlaceholderName(name)) return undefined;
  return name;
}

/**
 * A row whose stored title names the processor's placeholder subject
 * ("Player (knee) — OUT", "Player (LAC) — coaching firing"): the team and the
 * plain event, "LAC: coaching firing" / "LAC: injury update". Undefined for a
 * title with a real name, or when no team is known.
 */
function placeholderHeadline(row: SituationRowData): string | undefined {
  const title = row.titleLabel ?? row.title ?? "";
  const subject = title.match(/^\s*([^()—–-]{3,20}?)\s*(?:\(|—|–|-)/)?.[1];
  if (!isPlaceholderName(subject)) return undefined;
  const team = row.sportsIdentity?.team ?? row.sportsIdentity?.awayTeam ?? title.match(/\(\s*([A-Z]{2,4})\s*\)/)?.[1];
  if (!team) return undefined;
  const injury = isInjuryRow(row) || /injur/i.test(`${row.market ?? ""} ${title}`);
  return `${team}: ${injury ? "injury update" : plainEventOf(title) ?? TEAM_NEWS}`;
}

function teamFromRawTitle(value?: string) {
  const match = value?.match(/\b([A-Z]{2,4})\b/);
  return match?.[1];
}

/**
 * An injury row: it carries a designation, or its title is the injury
 * adapters' own "<player> (<injury type>) — <status>" shape.
 */
function isInjuryRow(row: SituationRowData): boolean {
  // The designation the badge would print, not the raw field: a fabricated
  // "Questionable" (see badgeableInjuryDesignation) does not make an injury.
  if (badgeableInjuryDesignation(row.injuryDesignation, `${row.title} ${row.subtitle ?? ""}`, row.injuryDesignationSource)) return true;
  return /\([^)]{2,40}\)\s*[—–-]\s*(?:out|questionable|doubtful|probable|day[- ]to[- ]day|ir|injured reserve|suspended)\b/i.test(row.title ?? "");
}

function injuryPart(text: string) {
  const injury = text.match(/\b(finger|pinky|thumb|hand|wrist|ankle|knee|hamstring|quad|calf|foot|toe|shoulder|back|neck|rib|hip|groin|illness|concussion)\b/i)?.[1];
  if (!injury) return null;
  if (injury.toLowerCase() === "pinky") return "finger";
  return injury.toLowerCase();
}

function factualEvent(value: string, row: SituationRowData): string | undefined {
  const clean = tightenSentence(cleanRawReport(value));
  if (clean.length <= 150) return clean;
  // A long report is printed in full as the deck (editorialDeck reads the same
  // subtitle). The two sentences that used to stand in for it here —
  // "<player> update changed the availability read." and "<matchup> context
  // changed on the board." — were the same words on every long report, so the
  // tile is omitted instead.
  if (row.sportsIdentity?.player || row.matchup) return undefined;
  return conciseHeadline(clean, row.league);
}

function tightenSentence(value: string) {
  return value
    .replace(/\s+/g, " ")
    .replace(/\s+\./g, ".")
    .trim();
}

function cleanPublicMatchupLabel(matchup?: string, team?: string, opponent?: string) {
  const raw = matchup ? matchup.replace(/\s+@\s+|\s+vs\.?\s+/gi, "-") : [team, opponent].filter(Boolean).join("-");
  const parts = raw
    .split(/[-/@]/)
    .map((part) => part.trim().toUpperCase())
    .filter(Boolean);
  const unique = Array.from(new Set(parts));
  const label = unique.length >= 2 ? unique.slice(0, 2).join("-") : "";
  if (!label || !hasCleanPublicTeamIdentity(...unique) || !hasCleanPublicText(label) || hasMalformedPublicMatchup(raw)) return "";
  return label;
}

function fanFirstTitle(situation: BoardSituation, canonical?: CanonicalSituation) {
  if (!storyTitleHasValidPlayerName(situation.title)) {
    const team = situation.team ?? situation.awayTeam ?? canonical?.teams?.[0]
    const context = `${situation.signalType ?? ''} ${situation.sourceText ?? situation.detail ?? ''}`.toLowerCase()
    if (team) {
      // "<TEAM>: <plain event>". The event the title itself names comes first
      // ("Player (LAC) — coaching firing" -> "LAC: coaching firing"); else the
      // kind of update. No "under review": nothing records a review.
      const named = plainEventOf(situation.title)
      if (named && !/\b(?:operator|validator|snapshot|scrape)\b/i.test(named)) return `${team}: ${named}`
      if (context.includes('eligibility')) return `${team}: eligibility ruling`
      if (context.includes('injury') || context.includes('availability')) return `${team}: availability update`
      if (context.includes('transfer')) return `${team}: transfer portal update`
      if (context.includes('roster') || context.includes('depth')) return `${team}: roster update`
      return `${team}: ${TEAM_NEWS}`
    }
    return `${situation.league ?? 'CFB'}: ${TEAM_NEWS}`
  }
  const rawTitle = situation.title.trim();
  if (situation.kind === "game") return rawTitle;
  if (!isMarketDominantTitle(rawTitle)) return rawTitle;
  const identity = fanIdentityLabel(situation, canonical);
  const context = fanContextLabel(situation);
  if (situation.lifecycleStage === "Verified" || situation.lifecycleStage === "Consensus Forming") {
    return `${identity} ${context}`;
  }
  if (situation.lifecycleStage === "Context Moving") {
    return context === "market movement"
      ? marketFocusHeadline(identity, situation.league)
      : `${identity} ${context} is moving`;
  }
  return `${identity} ${context}`;
}

/**
 * The lead's sub-line: the story's own detail, or nothing.
 *
 * The fallback used to be "<A>-<B> market movement is the lead sports context.
 * Betting and market reaction are supporting evidence, not the whole story." —
 * the same two sentences under every market lead, describing an editorial
 * policy rather than the story. Per spec a field we cannot build from
 * structured facts is omitted. Engine rationale is dropped first
 * (lib/engineRationale): on a canonical row `why_it_matters` used to be the
 * engine's confidence summary.
 */
function fanFirstSummary(situation: BoardSituation, signal?: AnyBoardSignal, canonical?: CanonicalSituation) {
  const base = withoutEngineRationale(withoutTemplateSentences(signal?.why_it_matters))
    ?? withoutEngineRationale(situation.detail)
    ?? withoutEngineRationale(canonical?.summary);
  if (base && !isMarketDominantTitle(base)) return fanSafeContext(base);
  return undefined;
}

/**
 * The lead's "What changed": a story fact or nothing. It used to fall back to
 * the canonical engine's evidenceThatMattersMost[0] ("Reliable source quality
 * is a meaningful contributor.") and then to "<A>-<B> is being reviewed for
 * team, player, lineup, availability, fantasy, fan, and game-context impact
 * before betting or market context is considered." — a review nobody runs.
 */
function fanFirstPrimaryRead(situation: BoardSituation, signal?: AnyBoardSignal, _canonical?: CanonicalSituation) {
  const evidence = withoutEngineRationale(withoutTemplateSentences(signal?.why_it_matters));
  if (evidence && !isMarketDominantTitle(evidence) && !isSameClaim(evidence, situation.detail)) return fanSafeContext(evidence);
  return undefined;
}

function fanSafeContext(value?: string | null) {
  if (!value) return undefined;
  return value
    .replace(/Market inefficiency detected/gi, "Market is reacting")
    .replace(/line adjusting toward true probability/gi, "market is reacting to new context")
    .replace(/market is reacting/gi, "Market is reacting")
    .replace(/market movement/gi, "market reaction")
    .replace(/market signals/gi, "sports context")
    .replace(/market checks/gi, "context checks")
    .replace(/downstream market/gi, "downstream sports")
    .replace(/DraftKings/gi, "source")
    .replace(/FanDuel/gi, "source")
    .replace(new RegExp(["books", "reacting"].join(" "), "gi"), "market is reacting")
    .replace(new RegExp(["market", "reacting"].join(" "), "gi"), "Market is reacting")
    .replace(/sharp money/gi, "professional source activity")
    .replace(/Sharp money/gi, "Professional source activity");
}

function fanIdentityLabel(situation: BoardSituation, canonical?: CanonicalSituation) {
  const teams = canonical?.teams ?? [];
  const away = situation.awayTeam ?? teams[0];
  const home = situation.homeTeam ?? teams[1];
  if (away && home) return `${away}-${home}`;
  if (situation.player && situation.team) return `${situation.team} ${situation.player}`;
  if (situation.player) return situation.player;
  if (situation.team) return situation.team;
  if (teams.length) return teams.slice(0, 2).join("-");
  return `${situation.league} story`;
}

function fanContextLabel(situation: BoardSituation) {
  const text = `${situation.signalType ?? ""} ${situation.sourceText ?? situation.detail ?? ""} ${situation.title}`.toLowerCase();
  if (text.includes("injury") || text.includes("questionable") || text.includes("dnp") || text.includes("availability")) return "availability update";
  if (text.includes("lineup") || text.includes("starter") || text.includes("rotation")) return "lineup watch";
  if (text.includes("role") || text.includes("depth")) return "role change";
  if (text.includes("weather")) return "game-condition watch";
  if (text.includes("market") || text.includes("line move") || text.includes("sharp steam") || text.includes("->")) return "market movement";
  if (text.includes("market") || text.includes("line move") || text.includes("sharp steam") || text.includes("->") || text.includes("→")) return "watch window";
  return "story update";
}

function isMarketDominantTitle(value: string) {
  const text = value.toLowerCase();
  return text.includes("line move")
    || text.includes("sharp steam")
    || text.includes("sharp money")
    || text.includes("spread")
    || text.includes(["market", "reacting"].join(" "))
    || text.includes(["market", "inefficiency"].join(" "))
    || text.includes("line adjusting")
    || /\b[+-]?\d+(\.\d+)?\s*(->|→)\s*[+-]?\d/.test(text);
}

function timingMetricLabel(value?: string) {
  if (!value) return "Monitoring";
  if (value.includes(":")) return value.split(":")[0];
  if (value.includes(",")) return value.split(",")[0];
  return value;
}

function urgencyForEscalation(escalation: BoardEscalation): BoardUrgency {
  if (escalation === "Breaking") return "critical";
  if (escalation === "Urgent" || escalation === "Elevated") return "high";
  if (escalation === "Watch") return "medium";
  return "low";
}

function normalizeGameStatus(status: string): LiveGameStatus {
  const value = status.toLowerCase();
  if (value.includes("final")) return "final";
  if (value.includes("half")) return "halftime";
  if (value.includes("delay") || value.includes("postpon")) return "delayed";
  if (isLiveStatus(status)) return "live";
  return "scheduled";
}

function urgencyForGameStatus(status: string, relatedCount: number): BoardUrgency {
  const value = status.toLowerCase();
  if (value.includes("final")) return relatedCount >= 4 ? "medium" : "low";
  if (isLiveStatus(status)) return relatedCount > 0 ? "high" : "medium";
  if (relatedCount >= 4) return "high";
  if (relatedCount > 0) return "medium";
  return "low";
}

function isLiveStatus(status: string) {
  const value = status.toLowerCase();
  return value.includes("live") || value.includes("progress") || value.includes("quarter") || value.includes("inning");
}

function abbreviateTeam(name: string) {
  const trimmed = name.trim();
  if (trimmed.length <= 4 && !trimmed.includes(" ")) return trimmed.toUpperCase();
  return toTeamAbbr(trimmed);
}

/** "Wed 4:10 PM" in the reader's own zone: the day label and the time. */
function formatSlateTime(value?: Date | string | null) {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const day = new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(date);
  return `${day} ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

/**
 * The games a slate strip prints: everything in the public window except a
 * final from another day. The window runs from the start of today (UTC) for
 * three days, so it held yesterday's late finals next to tonight's games with
 * nothing to tell them apart ("Tonight's Games" listed MEM @ PHI Final beside
 * DEN @ PHI scheduled). "Another day" is the reader's own calendar day.
 */
export function slateGamesForStrip<T extends AnyBoardGame>(games: readonly T[], now: Date = new Date()): T[] {
  const today = localDayKey(now);
  return games.filter((game) => {
    const status = String(game.statusDescription ?? game.status ?? "").toLowerCase();
    if (!/final/.test(status)) return true;
    const value = game.gameDate ?? game.game_time;
    const date = value instanceof Date ? value : value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return false;
    return localDayKey(date) === today;
  });
}

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function formatSignalType(type?: string) {
  return humanizeSignalType(type);
}

const leagueEmptyCopy: Record<Sport, string> = {
  NBA: "Monitoring late scratches, starters, load management, warmups, and external movement before tip. Sparse means below threshold, not inactive.",
  MLB: "Monitoring lineup cards, pitchers, weather cells, bullpen context, late scratches, and live inning states.",
  NFL: "Offseason monitoring is limited to verified injury, practice, depth, weather, role, and context-movement updates. Quiet means no elevated development is verified.",
  CFB: "Offseason and conference monitoring are limited to verified local sources, travel/weather/coaching context, depth charts, and external movement.",
};

