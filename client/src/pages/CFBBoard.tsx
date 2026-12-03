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
import { type CFBSignal, type CFBSignalType } from "../data/cfbMockData";
import { useCFBSignals } from "../hooks/useSignals";
import { scoreAndRankSignals } from "../lib/signalScorer";
import { boardFilterFeedback, boardSortFeedback, compareSignals, signalDistinctSourceCount, signalHasOfficialSource, signalIsActionable, signalLifecycle, type BoardSortMode } from "../lib/signalBoardUx";
import { verifiedWordIsBacked } from "../lib/reportCount";
import { buildBoardSituations, withinBoardAge, rankBoardSituations, type BoardGameInput, type BoardSituation } from "../lib/boardSituations";
import { dropStoriesNoLongerLive } from "../lib/boardStoryGame";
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
import { SituationLane } from "../components/board/SituationLane";
import {
  featuredCopy,
  isSourceNoise,
  situationMatchesPriority,
  sortModeFromPriority,
  slateGamesForStrip,
  toLiveGamePillData,
  toSituationRowData,
  toSituationStoryCardData,
  type AnyBoardGame,
} from "../components/board/boardAdapters";
import type { LiveGamePillData } from "../components/board/LiveGamePill";
import { SituationStoryCard } from "../components/board/SituationStoryCard";
import type { SituationLaneType } from "../components/board/SituationRow";
import { fetchWithTimeout } from "../lib/fetchWithTimeout";
import { publicGamesForLeague } from "../lib/publicDisplayHygiene";
import { countSignalsForGame, type BoardAttachSignal } from "@/lib/signalGameAttachment";

type CFBLiveGame = {
  id: number | string;
  sport: "cfb";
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

// Only filters that can actually select something.
//
// Every signal's `type` comes from `toCFBType`, whose whole range is
// injury | depth | line_move | weather | scheme | transaction | trend. Each
// removed filter asked for a type outside it AND a canonical situation type
// prod has no rows of:
//
//   Matchup Edges   -> signal "matchup", situation "scheme" (zero rows in prod)
//   Coaching Intel  -> signal "coaching", situation "scheme" (same)
//   Source Pressure -> signal "sharp"; its situation type was "market", the
//                      very same rows Movement already shows, so it was a
//                      second name for one filter rather than a filter
//
// Transfer Portal is kept but renamed. Its signal types ("transfer", "portal")
// are equally unreachable, but its situation type "roster" is real, so the
// control does filter — to roster situations, which is not the same promise as
// portal moves. The label now says what it selects.
const CFB_FILTERS = [
  { key: "SIGNAL STREAM", label: "Signal Stream" },
  { key: "INJURY WATCH", label: "Injury Watch" },
  { key: "LINE MOVEMENT", label: "Movement" },
  { key: "ROSTER MOVES", label: "Roster Moves" },
] as const;

type CFBFilterKey = typeof CFB_FILTERS[number]["key"];

const FILTER_TYPES: Record<CFBFilterKey, CFBSignalType[]> = {
  "SIGNAL STREAM": [],
  "INJURY WATCH": ["injury"],
  "LINE MOVEMENT": ["line_move"],
  // No producible signal type maps to a roster move, so this filter does its
  // work on the canonical situation side (see canonicalTypeForFilter).
  "ROSTER MOVES": [],
};

function CFBBoardInner() {
  const darkMode = useShellTheme();
  const { rowIsFree, openModal } = useSignalGate();
  const [, navigate] = useLocation();
  const [sidebarFilter, setSidebarFilter] = useState<CFBFilterKey>("SIGNAL STREAM");
  const [sortMode, setSortMode] = useState<BoardSortMode>("priority");
  const [activeLane, setActiveLane] = useState<SituationLaneType | "all">("all");
  const [urgencyFilter, setUrgencyFilter] = useState("all");
  const [compact, setCompact] = useState(false);
  const [showConfirmed, setShowConfirmed] = useState(true);
  const [liveOnly, setLiveOnly] = useState(false);
  const [actionableOnly, setActionableOnly] = useState(false);
  const [activeGameId, setActiveGameId] = useState<string | undefined>();
  const [selectedSig, setSelectedSig] = useState<SignalDetailLike | null>(null);
  const [liveGames, setLiveGames] = useState<CFBLiveGame[]>([]);
  // The whole table, unwindowed: a story's game is often outside the slate
  // (yesterday's final, a signal's own game_id). See lib/boardStoryGame.
  const [allGames, setAllGames] = useState<BoardGameInput[]>([]);
  // True until the games request settles, either way: the strip says it is
  // loading instead of "No key games queued" in the meantime.
  const [gamesLoading, setGamesLoading] = useState(true);

  useEffect(() => {
    fetchWithTimeout("/api/v2/games?league=CFB", {}, 4500)
      .then((response) => response.json())
      .then((payload) => {
        setAllGames(payload.games ?? []);
        const statusLabel: Record<string, string> = {
          live: "In Progress",
          final: "Final",
          scheduled: "Scheduled",
          postponed: "Postponed",
        };
        const adapted: CFBLiveGame[] = publicGamesForLeague(payload.games ?? [], "CFB")
          .map((game: any) => ({
            id: game.id,
            sport: "cfb" as const,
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

  const { signals: liveCFBSignals, loading, isLive, error, refresh } = useCFBSignals([]);
  const cfbSituationsOptions = useMemo(() => ({
    league: "CFB" as const,
    activeOnly: false,
    limit: 100,
    orderBy: "operational_visibility_score" as const,
    poll: false,
  }), []);

  const { situations: canonicalSituations, loading: canonicalLoading, error: canonicalError, refresh: refreshCanonical } = useCanonicalSituations(cfbSituationsOptions);
  const profile = getLeagueBoardProfile("CFB");
  // No settled answer from the signals feed or the situations feed yet. While
  // true, the board shows loading states instead of its empty copy ("0
  // updates", "no active signals", "Nothing verified yet"), which is only
  // true once both feeds have answered.
  const boardLoading = loading || canonicalLoading;
  const hasLiveCFBData = canonicalSituations.length > 0 || isLive;

  const rankedCFB = useMemo(() => {
    const source = (liveCFBSignals as CFBSignal[]).map((signal) => ({ ...signal, sport: "CFB" as const }));
    return source.some((signal) => (signal as any)._score)
      ? [...source].sort((a, b) => ((b as any)._score?.totalScore ?? 0) - ((a as any)._score?.totalScore ?? 0))
      : scoreAndRankSignals(source);
  }, [liveCFBSignals]);

  const visibleSignals = useMemo(() => {
    const types = FILTER_TYPES[sidebarFilter];
    return rankedCFB
      .filter((signal) => types.length === 0 || types.includes(signal.type as CFBSignalType))
      .filter((signal) => !liveOnly || signalLifecycle(signal) === "Early" || signalLifecycle(signal) === "Developing")
      .filter((signal) => !actionableOnly || signalIsActionable(signal))
      .sort((a, b) => compareSignals(a, b, sortMode));
  }, [actionableOnly, liveOnly, rankedCFB, sidebarFilter, sortMode]);

  const situations = useMemo(() => {
    const fallback = buildBoardSituations({
      // The board's own slate, already windowed and deduped by
      // publicGamesForLeague. It used to be `[]`, which meant this board
      // produced no game-derived rows at all and every label built from a
      // games row — the matchup line, the stored team names, the row title —
      // was dead code here.
      league: "CFB",
      games: liveGames as AnyBoardGame[],
      signals: visibleSignals as any[],
      allGames,
    });
    const canonicalBoard = canonicalSituationsToBoardSituations(
      filterCanonicalSituations(canonicalSituations, {
        league: "CFB",
        situationType: canonicalTypeForFilter(sidebarFilter),
      }),
      "CFB",
    );
    // Age cut, before the view filters: a board is a claim that these are the
    // stories live now, and neither endpoint sorts by recency — /api/v2/signals
    // serves the newest 100 regardless of age and /api/v2/situations the top
    // 100 by operational visibility score. See BOARD_MAX_AGE_DAYS.
    // Then drop stories whose game is already over. See dropStoriesNoLongerLive.
    const live = dropStoriesNoLongerLive(
      withinBoardAge(rankBoardSituations(mergeCanonicalWithBoardSituations(canonicalBoard, fallback))),
      allGames,
      { kickoffTrusted: kickoffIsTrustedForLeague("CFB") },
    );
    return live
      .filter((situation) => showConfirmed || situation.lane !== "confirmed")
      .filter((situation) => situationMatchesPriority(situation, urgencyFilter));
  }, [allGames, canonicalSituations, liveGames, showConfirmed, sidebarFilter, urgencyFilter, visibleSignals]);

  const allStoryItems = situations
    .filter((situation) => {
      const signal = situation.signal as { headline?: string; detail?: string; sourceText?: string } | undefined;
      return !isSourceNoise(signal?.headline) && !isSourceNoise(signal?.sourceText ?? signal?.detail);
    })
    .map((situation) => {
      const row = toSituationRowData(situation);
      return { situation, row, story: toSituationStoryCardData(row, liveGames) };
    });
  // View cap, not a filter: the ranking above is invisible when every row is
  // printed. See useBoardCardCap.
  const { visible: storyItems, hidden: hiddenCards, total: totalCards, showAll: showAllCards } = useBoardCardCap(allStoryItems);

  const featured = selectFeaturedSituation(situations);
  const featuredDetails = featuredCopy(featured, "CFB");
  const livePills: LiveGamePillData[] = useMemo(
    () => slateGamesForStrip(liveGames).map((game) => toLiveGamePillData(game, relatedSignalCount(game, rankedCFB, liveGames), "cfb")),
    [liveGames, rankedCFB],
  );
  const visibleLanes = profile.laneOrder.filter((lane) => activeLane === "all" || activeLane === lane);
  // Stories whose "Verified" is backed: 2+ distinct sources or an official
  // source attached. This tile read "7 Confirmed" off the pipeline verdict,
  // which is set as soon as one wire sends a designation, over cards that each
  // said "Single report". See verifiedWordIsBacked.
  const verified = rankedCFB.filter((signal) => verifiedWordIsBacked(signalDistinctSourceCount(signal), signalHasOfficialSource(signal))).length;
  const topUrgentSituations = situations.filter((situation) => situation.lane === "escalating").slice(0, 2);

  const openSituation = (situation: BoardSituation) => {
    if (situation.kind !== "signal" && situation.kind !== "canonical") return;
    const signal = situation.signal as CFBSignal | SignalDetailLike | undefined;
    if (!signal) return;
    if (situation.kind === "canonical") {
      navigate("/story/" + encodeURIComponent(String(signal.id)));
      return;
    }
    const index = visibleSignals.findIndex((item) => String(item.id) === String(signal.id));
    if (!rowIsFree(index)) {
      openModal("CFB");
      return;
    }
    setSelectedSig(signal as SignalDetailLike);
  };

  return (
    <div className="league-board-shell es-league-cfb">
      <LiveTicker items={buildBoardTickerItems(storyItems.map((item) => item.story))} loading={boardLoading} />
      <main className="board-main-col mx-auto flex w-[calc(100vw-24px)] max-w-[calc(100vw-24px)] flex-col gap-3 overflow-x-hidden py-3 sm:w-full sm:max-w-7xl sm:gap-4 sm:px-6 sm:py-5">
        <BoardCommandBar
          kicker="CFB Story Board"
          title={profile.boardLabel}
          // "Verified sources" was printed whenever the canonical endpoint
          // returned anything at all — it was a count being non-zero, not a
          // verification of anything. A neutral count makes the same claim the
          // number already makes.
          statusLabel={boardLoading && rankedCFB.length === 0
            ? "Loading…"
            : hasLiveCFBData
              ? `${rankedCFB.length} updates`
              : `${rankedCFB.length} watch items`}
          liveCount={hasLiveCFBData ? situations.filter((situation) => situation.lane === "escalating" || situation.lane === "live").length : undefined}
          tabs={CFB_FILTERS.map((filter) => ({ id: filter.key, label: filter.label }))}
          activeTabId={sidebarFilter}
          onTabChange={(value) => setSidebarFilter(value as CFBFilterKey)}
          density="compact"
          actions={[{ label: "Refresh", icon: <RefreshCw className="h-4 w-4" />, onClick: () => { refresh(); refreshCanonical(); }, variant: "outline" }]}
        />

        <div className="sm:grid sm:grid-cols-[minmax(0,1fr)_220px] sm:items-start sm:gap-4">
          <FeaturedSituation
            loading={boardLoading}
            situation={featured ? toSituationRowData(featured) : undefined}
            eyebrow={hasLiveCFBData ? profile.featuredLabel : "Watch Context"}
            title={featuredDetails.title}
            summary={featuredDetails.summary}
            primaryRead={featuredDetails.primaryRead}
            secondaryRead={featuredDetails.secondaryRead}
            metrics={featuredDetails.metrics}
            mobileDensity="compact"
            className="sm:mb-1"
            actions={featured ? [{ label: "Open Story", onClick: () => openSituation(featured) }] : undefined}
          />
          <BoardSignalRail situations={situations} loading={boardLoading} />
        </div>

        {SHOW_TRACK_RECORD_STRIP && <TrackRecordStrip league="CFB" darkMode={darkMode} />}

        <LiveGameStrip
          loading={gamesLoading}
          title={profile.liveStripLabel}
          summary="Scheduled games recede unless a story attaches."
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

        {topUrgentSituations.length > 0 && (
          <div className="-mt-1 sm:-mt-0.5">
            <SituationLane
              lane="escalating"
              title="Stories to Watch"
              summary="The highest-priority stories on the board, with each source count shown."
              situations={topUrgentSituations.map(toSituationRowData)}
              compact
              cadence="entry"
              copyVariant="editorial"
              onSituationSelect={(row) => {
                const situation = topUrgentSituations.find((item) => item.id === row.id);
                if (situation) openSituation(situation);
              }}
            />
          </div>
        )}

        <div className="board-control-feedback rounded border border-border bg-muted/10">
          {boardSortFeedback(sortMode)} {boardFilterFeedback({ filter: sidebarFilter, liveOnly, actionableOnly })}
          {error ? ` ${error}` : ""}
          {canonicalError ? ` ${canonicalError}` : ""}
        </div>

        <div className="board-premium-stat-grid grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ["Stories", rankedCFB.length],
            ["Verified", verified],
            ["Urgent stories", situations.filter((situation) => situation.lane === "escalating").length],
            ["Free stories", Math.min(FREE_LIMIT, rankedCFB.length)],
          ].map(([label, value]) => (
            <div key={label} className="rounded border border-border bg-card/80 px-3 py-2">
              <strong className="stat-num-display block text-lg text-primary tabular-nums">{value}</strong>
              <span className="data-label text-[0.65rem]">{label}</span>
            </div>
          ))}
        </div>

        <ProBoardBanner freeCount={FREE_LIMIT} totalCount={visibleSignals.length} sport="CFB" darkMode={darkMode} />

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
                  {laneItems.map(({ situation, story }) => (
                    <SituationStoryCard
                      key={situation.id}
                      story={story}
                      compact={compact && lane === "background"}
                      onOpen={(situation.kind === "signal" || situation.kind === "canonical") ? () => openSituation(situation) : undefined}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>

        <BoardShowMoreCards hidden={hiddenCards} onShowAll={showAllCards} />

        {storyItems.length > 0 && (
          <div className="flex items-center justify-between rounded border border-border/50 bg-muted/5 px-3 py-2 text-[0.7rem] font-semibold text-muted-foreground/70">
            <span>{hiddenCards > 0 ? `${storyItems.length} of ${totalCards} CFB stories shown` : `${storyItems.length} CFB stories shown`}</span>
            <span>Board updated {new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
          </div>
        )}

        {(loading || canonicalLoading) && <div className="es-skeleton h-20 rounded border border-border" />}

        {!boardLoading && !isLive && !hasLiveCFBData && (
          <section className="max-w-full overflow-hidden rounded-md border border-border bg-card/75 px-3 py-2.5 sm:px-4 sm:py-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <span className="data-label text-primary">CFB Watch Board</span>
                <h3 className="mt-0.5 font-sans text-sm font-bold text-foreground sm:text-base">
                  {error ? "Feed unavailable — showing offseason context" : "ES Agents on watch — no verified CFB breaks yet"}
                </h3>
                <p className="mt-0.5 break-words text-[0.8rem] font-medium leading-snug text-muted-foreground sm:text-sm">
                  Roster movement, QB rooms, transfer portal, and conference context remain under limited watch.
                </p>
              </div>
              <span className="max-w-full basis-full whitespace-normal break-words rounded border border-border/80 bg-muted/10 px-2 py-0.5 text-[0.62rem] font-bold uppercase tracking-widest text-muted-foreground/85 sm:basis-auto sm:shrink-0">
                Nothing verified yet
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {["Transfer portal", "QB depth", "Eligibility rulings", "Offseason context"].map((check) => (
                <span key={check} className="rounded border border-border/80 bg-muted/10 px-2 py-1 text-[0.68rem] font-bold text-muted-foreground">
                  {check}
                </span>
              ))}
            </div>
          </section>
        )}
      </main>

      <SignalDetailDrawer open={Boolean(selectedSig)} signal={selectedSig} sport="CFB" onClose={() => setSelectedSig(null)} />
    </div>
  );
}

export default function CFBBoard() {
  return (
    <V2Shell>
      <CFBBoardInner />
    </V2Shell>
  );
}

function sortIdForMode(mode: BoardSortMode) {
  if (mode === "newest") return "freshness";
  return mode;
}

function canonicalTypeForFilter(filter: CFBFilterKey) {
  const map: Record<CFBFilterKey, string | null> = {
    "SIGNAL STREAM": null,
    "INJURY WATCH": "injury",
    "LINE MOVEMENT": "market",
    "ROSTER MOVES": "roster",
  };
  return map[filter] ?? null;
}

/**
 * How many signals belong to this game, by the shared rule in
 * lib/signalGameAttachment: the signal's own game_id, else its team(s) when
 * exactly one game on the slate fits. Never a bare team-token match.
 */
function relatedSignalCount(game: CFBLiveGame, signals: readonly BoardAttachSignal[], slate: readonly CFBLiveGame[]) {
  return countSignalsForGame(game, signals, slate, "CFB");
}

function laneSummary(lane: SituationLaneType) {
  const copy: Record<SituationLaneType, string> = {
    escalating: "Injury, coaching and weather stories, ranked by priority, with each source count shown.",
    live: "Stories tied to a game in progress.",
    decision: "Depth chart, travel, weather, coaching, and spread windows that still require a timing call.",
    confirmed: "Status reports from local reporting, conference clusters, and team sources.",
    background: "Lower-priority monitoring across conferences, matchups, trends, roster context, team/fan impact, and cooling/resolved stories.",
  };
  return copy[lane];
}
