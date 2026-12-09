import { ArrowUpRight, Clock3 } from "lucide-react";

import { AgentCalibrationBadge } from "@/components/AgentCalibration";
import { SportsStoryVisual, leagueToSport } from "@/components/SportsMedia";
import { StoryImpactBlocks } from "@/components/StoryImpactBlocks";
import { Button } from "@/components/ui/button";
import { resolveSportsImageAsset } from "@/lib/sportsImageAssets";
import { printedReportCount, reportCountText, SINGLE_REPORT_LABEL } from "@/lib/reportCount";
import { sourceTimingLines } from "@/lib/sourceTiming";
import { evidenceCountText, publicStoryText } from "@/lib/storyLanguage";
import { cn } from "@/lib/utils";
import type { SituationStoryCardData } from "./boardAdapters";

interface SituationStoryCardProps {
  story: SituationStoryCardData;
  compact?: boolean;
  featured?: boolean;
  className?: string;
  onOpen?: () => void;
}

export function SituationStoryCard({ story, compact, featured, className, onOpen }: SituationStoryCardProps) {
  const identity = story.row.sportsIdentity;
  // "KC @ BUF" up here and "at BUF" on the identity line below name the same
  // opponent twice. The identity line wins: it carries the home/away side from
  // a source that knows it, plus the kickoff, so it is strictly the more
  // informative of the two. The header matchup is kept whenever there is no
  // identity line to carry it, which is every card without a resolved game.
  const showMatchup =
    Boolean(story.matchup) && !matchupNamesOpponent(story.matchup, story.opponentLabel);
  const imageAsset = resolveSportsImageAsset({
    league: story.league,
    sport: identity?.sport,
    team: story.primaryTeam,
    opponent: story.secondaryTeam,
    player: story.player,
    storyType: story.storyType,
    slot: featured ? "featured" : "matchup",
  });

  return (
    <article
      className={cn(
        "situation-story-card grid min-w-0 max-w-full overflow-hidden rounded-md border border-border bg-card/90 shadow-[0_16px_38px_rgba(0,0,0,0.18)]",
        featured ? "lg:grid-cols-[minmax(0,1fr)_330px]" : "lg:grid-cols-[minmax(0,1fr)_250px]",
        compact && "situation-story-card-compact",
        onOpen && "cursor-pointer",
        className,
      )}
      onClick={onOpen}
    >
      <div className={cn("min-w-0 max-w-[calc(100vw-48px)] overflow-hidden sm:max-w-full", compact ? "p-3" : "p-4")}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="data-label text-primary">{story.league ?? "SPORT"}</span>
            {showMatchup && <span className="truncate text-[0.74rem] font-bold text-muted-foreground">{story.matchup}</span>}
          {story.timestamp && (
            <span className="ml-auto inline-flex min-w-0 items-center gap-1 truncate text-[0.72rem] font-semibold text-muted-foreground tabular-nums">
              <Clock3 className="h-3.5 w-3.5" />
              {story.timestamp}
            </span>
          )}
        </div>

        <h3 className={cn("mt-2 max-w-3xl break-words font-sans font-bold leading-tight text-foreground", featured ? "text-xl sm:text-2xl" : "text-base sm:text-lg")}>
          {story.headline}
        </h3>
        <StoryIdentityLine story={story} />
        <SourceTimingLine lines={sourceTimingLines(story.row.sourceTiming)} />
        <SituationProgressBar state={story.row.lifecycleVisualState} singleSource={isSingleSource(story)} consensusBacked={consensusIsBacked(story)} reportCount={distinctSources(story)} />
        {story.dek && !compact && (
          <p className="mt-2 max-w-3xl break-words text-sm font-medium leading-snug text-muted-foreground">
            {story.dek}
          </p>
        )}

        <div className={cn("mt-3 grid min-w-0 gap-2", featured ? "md:grid-cols-2" : "md:grid-cols-3")}>
          {story.whatHappened && <StoryRead label="What happened" value={story.whatHappened} />}
          {story.whyItMatters && <StoryRead label="Why it matters" value={story.whyItMatters} />}
          {story.watchNext && <StoryRead label="Watch next" value={story.watchNext} />}
          {featured && story.edgeSetterKnows && (
            <StoryRead label="What EdgeSetter knows" value={story.edgeSetterKnows} />
          )}
        </div>

        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-1.5 border-t border-border/65 pt-2">
          <ProofPill label="Source trail" value={sourceTrailText(story)} />
          <ProofPill label="Timing" value={story.timing ?? story.lifecycle ?? story.row.statusLabel ?? "Developing"} />
          <ProofPill label="Evidence" value={story.evidence ?? evidenceCountText(distinctSources(story))} />
          {/* No "Verified" pill: see VERIFIED_STAGE. */}
          {story.row.confidenceJourney
            ? <ProofPill label="Confidence" value={story.row.confidenceJourney} />
            : story.confidence && <ProofPill label="Confidence" value={story.confidence} />}
          {featured && (
            <AgentCalibrationBadge
              compact
              copyVariant="editorial"
              input={{
                confidence: parseConfidence(story.confidence),
                sourceCount: story.sourceCount,
                timingLabel: story.timing,
                storyType: story.storyType,
                marketReaction: story.market,
                sourceSummary: publicStoryText(story.verification),
              }}
              className="ml-0"
            />
          )}
          {onOpen && (
            <Button type="button" size="sm" variant="outline" onClick={onOpen} className="ml-auto shrink-0">
              <ArrowUpRight className="h-4 w-4" />
              Open Story
            </Button>
          )}
        </div>

        <StoryImpactBlocks
          compact={compact}
          input={{
            text: [story.headline, story.dek, story.whatHappened, story.whyItMatters, story.watchNext, story.storyType, story.row.title, story.row.subtitle].filter(Boolean).join(" "),
            market: story.market ?? story.row.marketReaction ?? story.row.market,
            bettingDetail: story.market ?? story.row.marketReaction,
            fantasyDetail: fantasyDetail(story),
          }}
          className="mt-3"
        />
      </div>

      <div className={cn("min-w-0 border-t border-border/70 lg:border-l lg:border-t-0", compact && "hidden sm:block")}>
        <SportsStoryVisual
          className="h-full min-h-[190px] rounded-none border-0"
          league={story.league}
          sport={leagueToSport(story.league)}
          primaryTeam={story.primaryTeam}
          secondaryTeam={story.secondaryTeam}
          primaryTeamName={story.primaryTeamName}
          secondaryTeamName={story.secondaryTeamName}
          player={story.player}
          playerEspnId={identity?.playerEspnId}
          playerJersey={identity?.playerJersey}
          title={story.headline}
          storyType={story.storyType}
          detail={story.edgeSetterKnows}
          // A game row's caption is its own headline, printed smaller and
          // ellipsised in a 250px column. The crests say the same thing and
          // say it whole. A signal row keeps its caption: the player name is
          // not printed anywhere else on the artwork.
          showCaption={story.row.kind !== "game"}
          size={featured ? "feature" : "compact"}
          imageAsset={imageAsset}
        />
      </div>
    </article>
  );
}

/**
 * Availability, player, and the game the story belongs to — the three facts a
 * reader checks first, in that order.
 *
 * Every part is independently optional and the whole line disappears when all
 * three are absent. No placeholder, no em dash standing in for a missing
 * kickoff: a story with no matched game simply shows the opponent, and one with
 * no resolved player shows neither name nor an empty slot.
 */
function StoryIdentityLine({ story }: { story: SituationStoryCardData }) {
  // The player chip is dropped when the headline already names him. It is
  // suppressed here and not in the adapter on purpose: `story.player` also
  // selects the artwork treatment in SportsStoryVisual (jersey vs watermark vs
  // matchup split), so clearing the field would silently change the picture.
  const showPlayer = Boolean(story.player) && !textNames(story.headline, story.player);

  const whereAndWhen = [story.opponentLabel, story.kickoff].filter(Boolean).join(", ");
  if (!story.injuryDesignation && !showPlayer && !whereAndWhen) return null;

  return (
    <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {story.injuryDesignation && (
        <span
          data-testid="story-injury-designation"
          className="inline-flex shrink-0 items-center rounded border border-[rgba(255,82,82,0.4)] bg-[rgba(255,82,82,0.12)] px-1.5 py-0.5 text-[0.62rem] font-extrabold uppercase tracking-widest text-[#FF5252]"
        >
          {story.injuryDesignation}
        </span>
      )}
      {story.injuryDesignation && story.injuryDesignationAttribution && (
        <span data-testid="story-injury-attribution" className="shrink-0 text-[0.66rem] font-semibold text-muted-foreground">
          per {story.injuryDesignationAttribution}
        </span>
      )}
      {showPlayer && (
        <span data-testid="story-player" className="min-w-0 truncate text-[0.82rem] font-bold text-foreground">
          {story.player}
        </span>
      )}
      {whereAndWhen && (
        <span data-testid="story-where-when" className="min-w-0 truncate text-[0.74rem] font-semibold text-muted-foreground tabular-nums">
          {whereAndWhen}
        </span>
      )}
    </div>
  );
}

/** Does `text` already contain `name`, ignoring case and punctuation? */
function textNames(text?: string, name?: string): boolean {
  const norm = (v?: string) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const haystack = norm(text);
  const needle = norm(name);
  // Full name only. A headline carrying just the surname is not saying the same
  // thing as a chip carrying both names, so that chip still earns its place.
  return Boolean(needle) && haystack.includes(needle);
}

/**
 * Is the opponent in `label` ("at BUF" / "vs Rice Owls") already named by the
 * header's matchup ("KC @ BUF" / "Temple Owls @ Rice Owls")?
 *
 * Split on the separator, not on every non-alphanumeric: a side is compared
 * whole, so "SF" still cannot match inside "SFO" AND a multi-word school name
 * matches the side that holds it. Splitting on word characters would read
 * "Temple Owls @ Rice Owls" as four tokens, none of them "RICE OWLS", and the
 * card would print the opponent twice.
 */
function matchupNamesOpponent(matchup?: string, label?: string): boolean {
  const opponent = String(label ?? "").replace(/^\s*(?:at|vs\.?)\s+/i, "").trim().toUpperCase();
  if (!opponent || !matchup) return false;
  return matchup
    .toUpperCase()
    .split(/\s+@\s+|\s+VS\.?\s+/)
    .map((side) => side.trim())
    .includes(opponent);
}

function fantasyDetail(story: SituationStoryCardData) {
  const text = `${story.storyType ?? ""} ${story.row.title} ${story.row.subtitle ?? ""}`.toLowerCase();
  if (text.includes("lineup") || text.includes("scratch")) return "Lineup changes can move role, plate-appearance, minutes, or usage expectations after confirmation.";
  if (text.includes("injury") || text.includes("availability") || text.includes("questionable")) return "Availability updates can change role, usage, and projection context after the team status is clearer.";
  if (text.includes("starter") || text.includes("rotation")) return "Starter and rotation updates can shift fantasy workload expectations.";
  return undefined;
}

function StoryRead({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 border-l border-border/80 bg-muted/5 py-1 pl-3 pr-2">
      <span className="data-label text-[0.62rem]">{label}</span>
      <p className="mt-1 overflow-hidden break-words text-[0.82rem] font-semibold leading-snug text-foreground [overflow-wrap:anywhere] sm:[display:-webkit-box] sm:[-webkit-box-orient:vertical] sm:[-webkit-line-clamp:2]">{value}</p>
    </div>
  );
}

function ProofPill({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded border border-border bg-muted/15 px-2 py-1 text-[0.68rem] font-bold text-muted-foreground">
      <span className="data-label text-[0.56rem]">{label}</span>
      <strong className="truncate text-foreground">{value}</strong>
    </span>
  );
}

function parseConfidence(value?: string) {
  if (!value) return null;
  const parsed = Number.parseFloat(value.replace("%", ""));
  return Number.isNaN(parsed) ? null : parsed;
}

const PROGRESS_STAGES = ["Detected", "Signals aligning", "Consensus forming", "Verified"] as const;

function stageIndex(state?: string): number {
  if (!state) return 0;
  if (state === "resolved" || state === "archived" || state === "verified" || state === "cooling") return 3;
  if (state === "confirming" || state === "market-reacting") return 2;
  if (state === "developing") return 1;
  return 0;
}

/**
 * One report or none. Such a story can be many things, but not verified: the
 * word needs a second source to check the first against. stageIndex reaches
 * "Verified" off the lifecycle alone — a cooling or resolved story lands there
 * whatever its sources — so on prod (2026-11-20) 68 single-source cards across
 * the four boards printed it.
 */
function isSingleSource(story: SituationStoryCardData) {
  return distinctSources(story) <= 1;
}

/**
 * The distinct sources behind the card: the one count every number on the
 * card prints (see printedReportCount). Never evidenceCount and never a
 * canonical row's sourceCount.
 */
function distinctSources(story: SituationStoryCardData) {
  return printedReportCount(story.row) ?? 0;
}

/** The Source trail pill: the distinct count, and one source in those words. */
function sourceTrailText(story: SituationStoryCardData) {
  return reportCountText(distinctSources(story));
}

/**
 * "Consensus forming" says several sources are converging, so it needs two or
 * more distinct real sources. The count it reads leaves out the engine's own
 * snapshot events, which make `sourceCount` read 2 for a single feed: on prod
 * (2026-11-29) 31 of the 35 cards printing the label had one real source.
 * A missing count (games rows, an older server) is not two.
 */
function consensusIsBacked(story: SituationStoryCardData) {
  return (story.row.distinctRealSources ?? 0) >= 2;
}

const CONSENSUS_STAGE = PROGRESS_STAGES.indexOf("Consensus forming");
/**
 * The last stage never prints "Verified". The word says someone checked a
 * claim, and nothing on the card names what was checked or by whom. The bar
 * fills only on two or more distinct sources, and the stage prints the count
 * instead: "2 reports". One report or none never reaches it (see
 * SINGLE_SOURCE_STAGE).
 */
const VERIFIED_STAGE = PROGRESS_STAGES.indexOf("Verified");
/**
 * Where a single-report bar stops. One source can be detected and can line up
 * with the market, but it cannot be a consensus or a checked claim, so the bar
 * never fills past the second segment on one source, whatever the lifecycle.
 */
const SINGLE_SOURCE_STAGE = PROGRESS_STAGES.indexOf("Signals aligning");
const SINGLE_SOURCE_LABEL = SINGLE_REPORT_LABEL;
/** The word a demoted card prints instead, under the stage its bar stops at. */
const DEMOTED_CONSENSUS_LABEL = "Developing";

function SituationProgressBar({ state, singleSource, consensusBacked = true, reportCount }: {
  state?: string;
  singleSource?: boolean;
  consensusBacked?: boolean;
  reportCount?: number;
}) {
  // The bar still fills — how far along its lifecycle a story is stays true —
  // but the last stage's word is withheld when it would claim verification.
  const lifecycleStage = stageIndex(state);
  // A consensus stage without two real sources is demoted for display only.
  // The bar stops one segment short, so it never fills the segment that
  // stands for consensus, and that last filled segment reads "Developing".
  // A single report never fills past SINGLE_SOURCE_STAGE, and says what it is.
  const singleReport = Boolean(singleSource) && (reportCount ?? 0) === 1;
  const capped = Boolean(singleSource) && lifecycleStage > SINGLE_SOURCE_STAGE;
  const demoted = !singleSource && lifecycleStage === CONSENSUS_STAGE && !consensusBacked;
  const active = capped ? SINGLE_SOURCE_STAGE : demoted ? CONSENSUS_STAGE - 1 : lifecycleStage;
  const labelFor = (label: string) => {
    if (singleReport) return SINGLE_SOURCE_LABEL;
    if (capped || demoted) return DEMOTED_CONSENSUS_LABEL;
    if (label === PROGRESS_STAGES[VERIFIED_STAGE]) return `${reportCount ?? 0} reports`;
    return label;
  };
  const showLabel = (label: string) => !(label === PROGRESS_STAGES[VERIFIED_STAGE] && (singleSource || (reportCount ?? 0) < 2));
  return (
    <div data-testid="story-progress" data-filled={active + 1} className="mt-1.5 flex min-w-0 items-center gap-1">
      {PROGRESS_STAGES.map((label, i) => (
        <div key={label} className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className={cn(
            "h-0.5 w-full rounded-full transition-colors",
            i <= active ? "bg-primary" : "bg-border/60",
          )} />
          {i === active && showLabel(label) && (
            <span data-testid="story-progress-label" className="truncate text-[0.58rem] font-bold uppercase tracking-widest text-primary">{labelFor(label)}</span>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * "Posted 2:00 PM · @source" and "Spotted by ES 2:03 PM", side by side in the
 * slot under the identity line. Two times for the reader to compare; no gap is
 * computed or printed. See lib/sourceTiming.
 */
function SourceTimingLine({ lines }: { lines: string[] }) {
  if (!lines.length) return null;
  return (
    <div
      data-testid="source-timing"
      className="mt-1.5 flex max-w-full flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.68rem] font-semibold leading-snug text-muted-foreground tabular-nums"
    >
      {lines.map((line) => <span key={line} className="min-w-0 break-words">{line}</span>)}
    </div>
  );
}
