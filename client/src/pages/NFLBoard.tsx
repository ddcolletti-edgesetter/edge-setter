import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { RefreshCw } from "lucide-react";

import V2Shell, { useShellTheme } from "../components/V2Shell";
import { LiveTicker, buildBoardTickerItems } from "../components/LiveTicker";
import { BoardSignalRail } from "../components/BoardSignalRail";
import { SignalDetailDrawer, type SignalDetailLike } from "../components/SignalDetailDrawer";
import { ProBoardBanner } from "../components/ProGate";
import TrackRecordStrip, { SHOW_TRACK_RECORD_STRIP } from "../components/TrackRecordStrip";
import { useSignalGate, FREE_LIMIT } from "../context/SignalGate";
import { type NFLSignal, type NFLSignalType } from "../data/nflMockData";
import { useNFLSignals } from "../hooks/useSignals";
import { scoreAndRankSignals } from "../lib/signalScorer";
import { boardFilterFeedback, boardSortFeedback, compareSignals, signalIsActionable, signalLifecycle, type BoardSortMode } from "../lib/signalBoardUx";
import { buildBoardSituations, withinBoardAge, rankBoardSituations, type BoardGameInput, type BoardSituation } from "../lib/boardSituations";
import { dropStoriesNoLongerLive, isCoachingLabelOperatorNote, withdrawFinishedInGameDesignations } from "../lib/boardStoryGame";
import { kickoffIsTrustedForLeague } from "../components/board/boardAdapters";
import { BoardShowMoreCards, useBoardCardCap } from "../components/board/BoardCardCap";
import { selectFeaturedSituation } from "../lib/leadRanker";
import { getLeagueBoardProfile } from "../lib/leagueBoardProfiles";
import { canonicalSituationsToBoardSituations, mergeCanonicalWithBoardSituations } from "../lib/situationAdapters";
import { filterCanonicalSituations, useCanonicalSituations } from "../lib/situationsApi";
import { BoardCommandBar } from "../components/board/BoardCommandBar";
import { BoardPriorityControls } from "../components/board/BoardPriorityControls";
import { FeaturedSituation } from "../components/board/FeaturedSituation";
import { LiveGameStrip } from "../components/board/LiveGameStrip";
import { SituationStoryCard } from "../components/board/SituationStoryCard";
import {
  featuredCopy,
  situationMatchesPriority,
  sortModeFromPriority,
  slateGamesForStrip,
  toLiveGamePillData,
  toSituationRowData,
  toSituationStoryCardData,
  type AnyBoardGame,
} from "../components/board/boardAdapters";
import type { LiveGamePillData } from "../components/board/LiveGamePill";
import type { SituationLaneType } from "../components/board/SituationRow";
import { fetchWithTimeout } from "../lib/fetchWithTimeout";
import { publicGamesForLeague } from "../lib/publicDisplayHygiene";
import { countSignalsForGame, type BoardAttachSignal } from "@/lib/signalGameAttachment";

type NFLLiveGame = {
  id: number | string;
  sport: "nfl";
  espnEventId: string;
  homeTeam: string | null;
  awayTeam: string | null;
  /** games.home_team_name / away_team_name — the feed's own name, or null. */
  homeTeamName: string | null;
  awayTeamName: string | null;
  gameDate: Date | null;
  statusDescription: string | null;
  homeScore: number | null;
  awayScore: number | null;
  cachedAt: Date;
  /**
   * `games.open_spread` / `games.open_total`. Carried so a line move on this
   * game can be told apart from a move in the other market — see
   * lib/marketMove. Null on a row the games table has no opener for.
   */
  openSpread: number | null;
  openTotal: number | null;
  signals?: number;
};

// Only chips that can actually select something.
//
// `adaptToNFLSignal` builds every signal's `type` through `toNFLType`, whose
// whole range is injury | depth | line_move | weather | scheme | transaction |
// camp. The removed chips asked for types outside it, so they could never
// match a signal:
//
//   Matchups  -> "matchup", and situation type "scheme", which prod has none of
//   Props     -> "prop" / "sharp"
//   Trends    -> "trend"  (toCFBType has it, toNFLType does not)
//
// Worse than empty: Props and Trends mapped to a null canonical situation type,
// and `filterCanonicalSituations` treats null as "no filter" — so they showed
// zero signals above the FULL unfiltered situation list, under a label that
// claimed otherwise.
const NFL_FILTERS = [
  { id: "today", label: "Today" },
  { id: "injuries", label: "Injuries" },
  { id: "line_moves", label: "Movement" },
  { id: "depth", label: "Camp/Depth" },
];

function matchNFLFilter(signal: NFLSignal, filter: string): boolean {
  if (filter === "today") return true;
  if (filter === "injuries") return signal.type === "injury";
  if (filter === "line_moves") return signal.type === "line_move" || signal.tags.includes("sharp");
  if (filter === "depth") return ["camp", "depth", "rookie", "role_change"].includes(signal.type);
  return true;
}

function NFLBoardInner() {
  const darkMode = useShellTheme();
  const { rowIsFree, openModal } = useSignalGate();
  const [, navigate] = useLocation();
  const [activeFilter, setActiveFilter] = useState("today");
  const [sortMode, setSortMode] = useState<BoardSortMode>("priority");
  const [activeLane, setActiveLane] = useState<SituationLaneType | "all">("all");
  const [urgencyFilter, setUrgencyFilter] = useState("all");
  const [compact, setCompact] = useState(false);
  const [showConfirmed, setShowConfirmed] = useState(true);
  const [liveOnly, setLiveOnly] = useState(false);
  const [actionableOnly, setActionableOnly] = useState(false);
  const [activeGameId, setActiveGameId] = useState<string | undefined>();
  const [selectedSig, setSelectedSig] = useState<SignalDetailLike | null>(null);
  const [liveGames, setLiveGames] = useState<NFLLiveGame[]>([]);
  // The whole table, unwindowed: a story's game is often outside the slate
  // (yesterday's final, a signal's own game_id). See lib/boardStoryGame.
  const [allGames, setAllGames] = useState<BoardGameInput[]>([]);
  // True until the games request settles, either way: the strip says it is
  // loading instead of "No key games queued" in the meantime.
  const [gamesLoading, setGamesLoading] = useState(true);

  useEffect(() => {
    fetchWithTimeout("/api/v2/games?league=NFL", {}, 4500)
      .then((response) => response.json())
      .then((payload) => {
        setAllGames(payload.games ?? []);
        const statusLabel: Record<string, string> = {
          live: "In Progress",
          final: "Final",
          scheduled: "Scheduled",
          postponed: "Postponed",
        };
        const adapted: NFLLiveGame[] = publicGamesForLeague(payload.games ?? [], "NFL")
          .map((game: any) => ({
            id: game.id,
            sport: "nfl" as const,
            espnEventId: game.source_game_id ?? game.id,
            homeTeam: game.home_team ?? null,
            awayTeam: game.away_team ?? null,
            // Carried through so the strip, the matchup line and the story
            // card can print the name the feed used instead of the code
            // shortCode() cut out of it. Null on an unnamed row, which every
            // reader treats as "use the token".
            homeTeamName: game.home_team_name ?? null,
            awayTeamName: game.away_team_name ?? null,
            gameDate: game.game_time ? new Date(game.game_time) : null,
            statusDescription: statusLabel[game.status] ?? game.status ?? null,
            homeScore: game.home_score ?? null,
            awayScore: game.away_score ?? null,
            cachedAt: new Date(game.updated_at ?? game.created_at),
            openSpread: game.open_spread ?? null,
            openTotal: game.open_total ?? null,
            signals: game.signals ?? undefined,
          }));
        setLiveGames(adapted);
      })
      .catch(() => { setLiveGames([]); setAllGames([]); })
      .finally(() => setGamesLoading(false));
  }, []);

  const { signals: liveNFLSignals, loading, isLive, error, refresh } = useNFLSignals([]);
  const nflSituationsOptions = useMemo(() => ({
  league: "NFL" as const,
  activeOnly: false,
  limit: 100,
  orderBy: "operational_visibility_score" as const,
  poll: false,
}), []);

  const { situations: canonicalSituations, loading: canonicalLoading, error: canonicalError, refresh: refreshCanonical } = useCanonicalSituations(nflSituationsOptions);
  const profile = getLeagueBoardProfile("NFL");
  // No settled answer from the signals feed or the situations feed yet. While
  // true, the board shows loading states instead of its empty copy ("0
  // updates", "no active signals", "Nothing verified yet"), which is only
  // true once both feeds have answered.
  const boardLoading = loading || canonicalLoading;

  const rankedNFL = useMemo(() => {
    const source = (liveNFLSignals as NFLSignal[]).map((signal) => ({ ...signal, sport: "NFL" as const }));
    return source.some((signal) => (signal as any)._score)
      ? [...source].sort((a, b) => ((b as any)._score?.totalScore ?? 0) - ((a as any)._score?.totalScore ?? 0))
      : scoreAndRankSignals(source);
  }, [liveNFLSignals]);

  const visibleSignals = useMemo(() => {
    return rankedNFL
      .filter((signal) => matchNFLFilter(signal, activeFilter))
      .filter((signal) => !liveOnly || signalLifecycle(signal) === "Early" || signalLifecycle(signal) === "Developing")
      .filter((signal) => !actionableOnly || signalIsActionable(signal))
      .sort((a, b) => compareSignals(a, b, sortMode));
  }, [activeFilter, actionableOnly, liveOnly, rankedNFL, sortMode]);

  const situations = useMemo(() => {
    const fallback = buildBoardSituations({
      // The board's own slate, already windowed and deduped by
      // publicGamesForLeague. It used to be `[]`, which meant this board
      // produced no game-derived rows at all and every label built from a
      // games row — the matchup line, the stored team names, the row title —
      // was dead code here.
      league: "NFL",
      games: liveGames as AnyBoardGame[],
      signals: visibleSignals as any[],
      allGames,
    });
    const canonicalBoard = canonicalSituationsToBoardSituations(
      filterCanonicalSituations(canonicalSituations, {
        league: "NFL",
        situationType: canonicalTypeForFilter(activeFilter),
      }),
      "NFL",
    );
    // Age cut, before the view filters: a board is a claim that these are the
    // stories live now, and neither endpoint sorts by recency — /api/v2/signals
    // serves the newest 100 regardless of age and /api/v2/situations the top
    // 100 by operational visibility score. See BOARD_MAX_AGE_DAYS.
    // Then drop stories whose game is already over. See dropStoriesNoLongerLive.
    const live = dropStoriesNoLongerLive(
      withinBoardAge(rankBoardSituations(mergeCanonicalWithBoardSituations(canonicalBoard, fallback))),
      allGames,
      { kickoffTrusted: kickoffIsTrustedForLeague("NFL") },
    );
    // Two NFL hygiene passes, both client-only until the server catches up:
    // coaching-label operator notes have nothing on them to read (see
    // isCoachingLabelOperatorNote), and an in-game "will not return" recap's
    // OUT stops being a status once that game is final (see
    // withdrawFinishedInGameDesignations).
    return withdrawFinishedInGameDesignations(
      live.filter((situation) => !isCoachingLabelOperatorNote(situation)),
      allGames,
    )
      .filter((situation) => showConfirmed || situation.lane !== "confirmed")
      .filter((situation) => situationMatchesPriority(situation, urgencyFilter));
  }, [activeFilter, allGames, canonicalSituations, liveGames, showConfirmed, urgencyFilter, visibleSignals]);

  const featured = selectFeaturedSituation(situations);
  const featuredDetails = featuredCopy(featured, "NFL");
  const livePills: LiveGamePillData[] = useMemo(
    () => slateGamesForStrip(liveGames).map((game) => toLiveGamePillData(game, relatedSignalCount(game, rankedNFL, liveGames), "nfl")),
    [liveGames, rankedNFL],
  );
  const visibleLanes = profile.laneOrder.filter((lane) => activeLane === "all" || activeLane === lane);
  const allStoryItems = situations.map((situation) => {
    const row = toSituationRowData(situation);
    return { situation, row, story: toSituationStoryCardData(row, liveGames) };
  });
  // View cap, not a filter: the ranking above is invisible when every row is
  // printed. See useBoardCardCap.
  const { visible: storyItems, hidden: hiddenCards, total: totalCards, showAll: showAllCards } = useBoardCardCap(allStoryItems);


  const openSituation = (situation: BoardSituation) => {
    if (situation.kind !== "signal" && situation.kind !== "canonical") return;
    const signal = situation.signal as NFLSignal | SignalDetailLike | undefined;
    if (!signal) return;
    if (situation.kind === "canonical") {
      navigate("/story/" + encodeURIComponent(String(signal.id)));
      return;
    }
    const index = visibleSignals.findIndex((item) => String(item.id) === String(signal.id));
    if (!rowIsFree(index)) {
      openModal("NFL");
      return;
    }
    setSelectedSig(signal as SignalDetailLike);
  };

  return (
    <div className="league-board-shell es-league-nfl">
      <LiveTicker items={buildBoardTickerItems(storyItems.map((item) => item.story))} loading={boardLoading} />
      <main className="board-main-col mx-auto flex w-[calc(100vw-24px)] max-w-[calc(100vw-24px)] flex-col gap-3 overflow-x-hidden py-3 sm:w-full sm:max-w-7xl sm:gap-4 sm:px-6 sm:py-5">
        <BoardCommandBar
          kicker="NFL Story Board"
          title={profile.boardLabel}
          // Same as CFB: "Verified source watch" turned on when the canonical
          // endpoint returned a non-empty list, which verifies nothing.
          statusLabel={boardLoading && rankedNFL.length === 0 ? "Loading…" : `${rankedNFL.length} updates`}
          liveCount={situations.filter((situation) => situation.lane === "escalating" || situation.lane === "live").length}
          tabs={NFL_FILTERS.map((filter) => ({ id: filter.id, label: filter.label }))}
          activeTabId={activeFilter}
          onTabChange={setActiveFilter}
          actions={[{ label: "Refresh", icon: <RefreshCw className="h-4 w-4" />, onClick: () => { refresh(); refreshCanonical(); }, variant: "outline" }]}
        />

        <div className="sm:grid sm:grid-cols-[minmax(0,1fr)_220px] sm:items-start sm:gap-4">
          <FeaturedSituation
            loading={boardLoading}
            situation={featured ? toSituationRowData(featured) : undefined}
            eyebrow={profile.featuredLabel}
            title={featuredDetails.title}
            summary={featuredDetails.summary}
            primaryRead={featuredDetails.primaryRead}
            secondaryRead={featuredDetails.secondaryRead}
            metrics={featuredDetails.metrics}
            presentation="story"
            league="NFL"
            mobileDensity="compact"
            className="sm:mb-1"
            actions={featured ? [{ label: "Open Story", onClick: () => openSituation(featured) }] : undefined}
          />
          <BoardSignalRail situations={situations} loading={boardLoading} />
        </div>

        {SHOW_TRACK_RECORD_STRIP && <TrackRecordStrip league="NFL" darkMode={darkMode} />}

        <LiveGameStrip
          loading={gamesLoading}
          title={profile.liveStripLabel}
          summary="Games stay quiet unless a story attaches to a real game window."
          games={livePills}
          density="compact"
          activeGameId={activeGameId}
          onGameSelect={(game) => setActiveGameId(activeGameId === game.id ? undefined : game.id)}
        />

        <BoardPriorityControls
          className="sm:-mt-1"
          activeLane={activeLane}
          activeSortId={sortIdForMode(sortMode)}
          activeUrgencyId={urgencyFilter}
          compact={compact}
          showConfirmed={showConfirmed}
          onLaneChange={setActiveLane}
          onSortChange={(value) => setSortMode(sortModeFromPriority(value))}
          onUrgencyChange={setUrgencyFilter}
          onCompactChange={setCompact}
          onShowConfirmedChange={setShowConfirmed}
        />

        <div className="board-control-feedback rounded border border-border bg-muted/10">
          {boardSortFeedback(sortMode)} {boardFilterFeedback({ filter: NFL_FILTERS.find((filter) => filter.id === activeFilter)?.label, liveOnly, actionableOnly })}
          {error ? ` ${error}` : ""}
          {canonicalError ? ` ${canonicalError}` : ""}
        </div>

        <ProBoardBanner freeCount={FREE_LIMIT} totalCount={visibleSignals.length} sport="NFL" darkMode={darkMode} />

        <div className="grid gap-3">
          {visibleLanes.map((lane, index) => {
            // The lead prints once: not again as a card in its lane.
            const laneItems = storyItems.filter((item) => item.situation.lane === lane && item.situation.id !== featured?.id);
            if (!laneItems.length) return null;
            return (
              <section
                key={lane}
                className={`situation-lane situation-lane-${lane} max-w-full overflow-hidden rounded-md border border-border bg-card/80 ${index === 0 ? "bg-card/85" : lane === "background" ? "bg-card/70" : ""}`}
              >
                <header className="flex flex-wrap items-center gap-2 border-b border-border/70 bg-muted/10 px-3 py-2.5">
                  <span className="data-label text-primary">{profile.laneLabels[lane]}</span>
                  <strong className="min-w-0 flex-1 truncate text-sm text-foreground">{laneSummary(lane)}</strong>
                  <span className="rounded border border-border bg-muted/20 px-2 py-1 text-[0.66rem] font-bold uppercase tracking-widest text-muted-foreground tabular-nums">
                    {laneItems.length} stories
                  </span>
                </header>
                <div className="grid gap-3 p-3">
                  {laneItems.length ? laneItems.map(({ situation, story }) => (
                    <SituationStoryCard
                      key={situation.id}
                      story={story}
                      compact={compact && lane === "background"}
                      onOpen={(situation.kind === "signal" || situation.kind === "canonical") ? () => openSituation(situation) : undefined}
                    />
                  )) : (
                    <div className="rounded border border-border bg-muted/10 px-3 py-4 text-sm font-medium text-muted-foreground">
                      {profile.emptyState}
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>

        <BoardShowMoreCards hidden={hiddenCards} onShowAll={showAllCards} />

        {storyItems.length > 0 && (
          <div className="flex items-center justify-between rounded border border-border/50 bg-muted/5 px-3 py-2 text-[0.7rem] font-semibold text-muted-foreground/70">
            <span>{hiddenCards > 0 ? `${storyItems.length} of ${totalCards} NFL stories shown` : `${storyItems.length} NFL stories shown`}</span>
            <span>Board updated {new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
          </div>
        )}

        {(loading || canonicalLoading) && <div className="es-skeleton h-20 rounded border border-border" />}
      </main>

      <SignalDetailDrawer open={Boolean(selectedSig)} signal={selectedSig} sport="NFL" onClose={() => setSelectedSig(null)} />
    </div>
  );
}

export default function NFLBoard() {
  return (
    <V2Shell>
      <NFLBoardInner />
    </V2Shell>
  );
}

function sortIdForMode(mode: BoardSortMode) {
  if (mode === "newest") return "freshness";
  return mode;
}

function canonicalTypeForFilter(filter: string) {
  const map: Record<string, string | null> = {
    today: null,
    injuries: "injury",
    line_moves: "market",
    depth: "roster",
  };
  return map[filter] ?? null;
}

/**
 * How many signals belong to this game, by the shared rule in
 * lib/signalGameAttachment: the signal's own game_id, else its team(s) when
 * exactly one game on the slate fits. Never a bare team-token match.
 */
function relatedSignalCount(game: NFLLiveGame, signals: readonly BoardAttachSignal[], slate: readonly NFLLiveGame[]) {
  return countSignalsForGame(game, signals, slate, "NFL");
}

function laneSummary(lane: SituationLaneType) {
  const copy: Record<SituationLaneType, string> = {
    escalating: "Injury, practice and weather stories, ranked by priority, with each source count shown.",
    live: "Stories tied to a game in progress.",
    decision: "Participation, depth chart, role, weather, and line windows that still need a timing call.",
    confirmed: "Status reports from official reports, local beats, and other sources, with each source count shown.",
    background: "Lower-priority monitoring across matchups, fantasy impact, team/fan impact, camp notes, and cooling/resolved stories.",
  };
  return copy[lane];
}
