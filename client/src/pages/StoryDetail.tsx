import V2Shell from "../components/V2Shell";
import { useCanonicalSituation, type CanonicalSituationLifecycleState, type CanonicalSourceTrailEntry } from "../lib/situationsApi";
import { pickSourceTiming } from "../lib/situationAdapters";
import { sourceTimingLines } from "../lib/sourceTiming";
import { lineRepeatsTitle, plainStoryTitle } from "../lib/plainTitle";
import { plainAgainstSignals, plainConfidenceFactors, plainLifecycleLine, plainSupportSignals, trailHasOfficialSource } from "../lib/storyPageText";
import { publicConfidenceLabel } from "../lib/storyLanguage";
import { canonicalVerifiedIsBacked, printedReportCount, reportCountText, UNBACKED_VERIFIED_LABEL } from "../lib/reportCount";

function displayState(state: CanonicalSituationLifecycleState, backed: boolean) {
  if (state === "confirmed" || state === "official") {
    return {
      // "Verified" needs 2+ distinct sources or the official state.
      label: backed ? "Verified" : UNBACKED_VERIFIED_LABEL,
      colorClass: "text-green-500",
      bgClass: "bg-green-500/10 border-green-500/30",
    };
  }
  if (state === "escalating") {
    return {
      label: "Escalating",
      colorClass: "text-[#E6B450]",
      bgClass: "bg-[#E6B450]/10 border-[#E6B450]/30",
    };
  }
  return {
    label: "Developing",
    colorClass: "text-[#3B82F6]",
    bgClass: "bg-[#3B82F6]/10 border-[#3B82F6]/30",
  };
}

/** A situation type as a reader would say it (never "operator_note"). */
const PLAIN_TYPE: Record<string, string> = {
  injury: "Injury",
  lineup: "Lineup",
  roster: "Roster move",
  market: "Line move",
  weather: "Weather",
  scheme: "Scheme",
  operator_note: "Team news",
};

export function plainSituationType(type: string): string {
  return PLAIN_TYPE[type] ?? type.replace(/_/g, " ");
}

function BackButton() {
  return (
    <button
      type="button"
      onClick={() => {
        if (window.history.length > 1) {
          window.history.back();
        } else {
          window.location.href = "/";
        }
      }}
      className="mb-6 text-sm font-semibold text-muted-foreground hover:text-foreground"
    >
      ← Back
    </button>
  );
}

/** One source line: its name, then its Posted and Spotted-by-ES times (lib/sourceTiming). */
function TrailLine({ entry, testId }: { entry: CanonicalSourceTrailEntry; testId: string }) {
  const lines = sourceTimingLines({
    source_published_at: entry.source_published_at,
    source_published_by: entry.source_id,
    source_published_name: entry.source_name,
    spotted_at: entry.spotted_at,
    older_post: entry.older_post,
  });
  // The source's name heads the line; the Posted line repeats it,
  // so print only the times beneath.
  const times = lines.map((line) => line.replace(` · ${entry.source_name}`, "").replace(`${entry.source_name} · `, ""));
  return (
    <div className="flex flex-col gap-0.5" data-testid={testId}>
      <span className="text-xs font-bold text-foreground">{entry.source_name}</span>
      <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
        {times.map((line) => <span key={line}>{line}</span>)}
      </span>
    </div>
  );
}

function StoryDetailInner({ id }: { id: string }) {
  const { situation, loading, notFound, error, refresh } = useCanonicalSituation(id);

  if (loading) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-8">
        <div className="es-skeleton mb-6 h-4 w-16 rounded" />
        <div className="es-skeleton mb-3 h-8 w-3/4 rounded" />
        <div className="es-skeleton h-24 rounded" />
      </main>
    );
  }

  if (notFound) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-8">
        <BackButton />
        <h1 className="text-2xl font-bold text-foreground">Story not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          This story isn't available right now. Go back to the board and try again.
        </p>
      </main>
    );
  }

  if (error || !situation) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-8">
        <BackButton />
        <p className="text-sm text-muted-foreground">{error ?? "Story unavailable."}</p>
      </main>
    );
  }

  const backed = canonicalVerifiedIsBacked(situation);
  const state = displayState(situation.lifecycleState, backed);
  const isVerified = (situation.lifecycleState === "confirmed" || situation.lifecycleState === "official") && backed;
  // The one printed count (distinct sources), never sourceCount: that counts
  // the engine's own snapshots, so one feed read "2 sources tracked".
  const reports = printedReportCount({ ...situation, kind: "canonical" });
  // One line per real source, engine rows already left out by the server.
  // The trail's count is its line count, so the two can never disagree.
  const trail = situation.sourceTrail ?? [];
  // Reports from earlier episodes of the same id: shown, never counted.
  const earlier = situation.earlierSourceTrail ?? [];
  // Plain wording only (lib/storyPageText): the headline and summary through
  // plainStoryTitle, the engine's sentences through an allowlist.
  const title = plainStoryTitle(situation.title, situation.summary);
  const summary = situation.summary ? plainStoryTitle(situation.summary) : "";
  // One event wording: the title already takes the line's more specific word
  // ("coaching firing" over "coaching change"), and a line that only restates
  // the title's event is not printed.
  const showSummary = Boolean(summary) && !lineRepeatsTitle(title, summary);
  const lifecycleLine = plainLifecycleLine(situation.lifecycleState, backed);
  const drivers = plainConfidenceFactors(situation.confidenceFactors.evidenceThatMattersMost);
  const uncertain = plainConfidenceFactors(situation.confidenceFactors.whatRemainsUncertain);
  const support = plainSupportSignals(situation.confirmationSignals, { officialSourceInTrail: trailHasOfficialSource(trail) });
  const against = plainAgainstSignals(situation.weakeningSignals);

  return (
    <main className="mx-auto max-w-3xl px-4 py-6 sm:py-8">
      <BackButton />

      {/* 1. Headline + summary */}
      <div className="mb-6">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className={`rounded border px-2 py-0.5 text-xs font-bold uppercase tracking-wider ${state.bgClass} ${state.colorClass}`}>
            {state.label}
          </span>
          <span className="text-xs font-semibold text-muted-foreground">
            {situation.league} · {plainSituationType(situation.situationType)}
          </span>
        </div>
        <h1 className="text-2xl font-bold leading-snug text-foreground sm:text-3xl">{title}</h1>
        {showSummary && <p className="mt-3 text-base leading-relaxed text-muted-foreground" data-testid="story-summary">{summary}</p>}
        {lifecycleLine && (
          <p className="mt-2 text-sm text-muted-foreground/80" data-testid="story-lifecycle">{lifecycleLine}</p>
        )}
      </div>

      {/* 2. Source trail: one line per real source, with the source's Posted
             time and our Spotted-by-ES time (lib/sourceTiming). Engine rows
             (snapshot_created, rows with no raw event) are not sources. */}
      {trail.length > 0 && (
        <section className="mb-6 rounded-md border border-border bg-card/60 p-4" data-testid="source-trail">
          <h2 className="mb-3 text-xs font-bold uppercase tracking-widest text-primary">Source Trail</h2>
          <div className="grid gap-3">
            {trail.map((entry) => <TrailLine key={entry.source_id} entry={entry} testId="source-trail-line" />)}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            {reportCountText(trail.length)}
          </p>
        </section>
      )}

      {/* 2b. Earlier reports: evidence from before the current episode (a gap
              of over 72h). Kept for the record, never counted: the report
              count, Verified and the lead checks read the trail above only. */}
      {earlier.length > 0 && (
        <section className="mb-6 rounded-md border border-border bg-card/40 p-4" data-testid="earlier-reports">
          <h2 className="mb-1 text-xs font-bold uppercase tracking-widest text-muted-foreground">Earlier reports</h2>
          <p className="mb-3 text-xs text-muted-foreground">
            From before this story. Not counted in its reports.
          </p>
          <div className="grid gap-3 opacity-80">
            {earlier.map((entry) => <TrailLine key={entry.source_id} entry={entry} testId="earlier-report-line" />)}
          </div>
        </section>
      )}

      {/* 3. Agent consensus */}
      <section className="mb-6 rounded-md border border-border bg-card/60 p-4">
        <h2 className="mb-3 text-xs font-bold uppercase tracking-widest text-primary">ES Agent Consensus</h2>
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-baseline gap-2">
            <span className={`text-2xl font-bold ${state.colorClass}`}>
              {isVerified ? "Verified" : publicConfidenceLabel(situation.confidence, { sourceCount: printedReportCount({ ...situation, kind: "canonical" }) })}
            </span>
            <span className="text-sm text-muted-foreground">{situation.confidenceLabel}</span>
          </div>
          <div className="text-xs text-muted-foreground">
            {reportCountText(reports)}
          </div>
        </div>
        {drivers.length > 0 && (
          <div className="mt-3">
            <p className="text-xs font-semibold text-muted-foreground">What drives confidence:</p>
            <ul className="mt-1 space-y-1">
              {drivers.map((factor, idx) => (
                <li key={idx} className="text-xs text-muted-foreground">· {factor}</li>
              ))}
            </ul>
          </div>
        )}
        {uncertain.length > 0 && (
          <div className="mt-2">
            <p className="text-xs font-semibold text-muted-foreground">What remains uncertain:</p>
            <ul className="mt-1 space-y-1">
              {uncertain.map((item, idx) => (
                <li key={idx} className="text-xs text-muted-foreground/70">· {item}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* 4. Fantasy / betting impact — always last */}
      {/* calibrationSummary is not printed: see the end of lib/storyPageText. */}
      {(support.length > 0 || against.length > 0) && (
        <section className="mb-6 rounded-md border border-border bg-card/60 p-4">
          <h2 className="mb-3 text-xs font-bold uppercase tracking-widest text-primary">Support and doubts</h2>
          {support.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground">Support so far:</p>
              <ul className="mt-1 space-y-1">
                {support.map((sig, idx) => (
                  <li key={idx} className="text-xs text-muted-foreground">· {sig}</li>
                ))}
              </ul>
            </div>
          )}
          {against.length > 0 && (
            <div className={support.length > 0 ? "mt-2" : undefined}>
              <p className="text-xs font-semibold text-muted-foreground">What weakens it:</p>
              <ul className="mt-1 space-y-1">
                {against.map((sig, idx) => (
                  <li key={idx} className="text-xs text-muted-foreground/70">· {sig}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      <div className="flex items-center justify-between border-t border-border/40 pt-4 text-xs text-muted-foreground/60">
        <span data-testid="source-timing">{sourceTimingLines(pickSourceTiming(situation)).join(" · ")}</span>
        <button type="button" onClick={refresh} className="hover:text-muted-foreground">
          Refresh
        </button>
      </div>
    </main>
  );
}

export default function StoryDetail({ params }: { params?: { id?: string } }) {
  const id = params?.id ?? "";
  return (
    <V2Shell>
      <StoryDetailInner id={id} />
    </V2Shell>
  );
}
