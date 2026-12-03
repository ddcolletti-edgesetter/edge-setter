import { distinctSignalSources, type BoardSignalInput, type BoardSituation } from "@/lib/boardSituations";
import { evidenceStageLabel, printedReportCount } from "@/lib/reportCount";
import { signalAgeMinutes, signalHasOfficialSource, type BoardSignalLike } from "@/lib/signalBoardUx";
import { verifiedClaimIsBacked } from "@/lib/storyLanguage";
import { SLOW_LOADING_COPY, useSlowLoading } from "@/hooks/useSlowLoading";

const STALE_THRESHOLD_MINUTES = 48 * 60;

const SIGNAL_RAIL_CSS = `
.board-signal-rail {
  display: grid;
  align-content: start;
  gap: 0;
}
.board-signal-rail .sidebar-block {
  display: grid;
  gap: 9px;
  padding: 12px;
  border: 1px solid rgba(82,101,122,0.18);
  border-radius: 8px;
  background: linear-gradient(180deg, rgba(9,16,25,0.82), rgba(5,8,12,0.68));
  box-shadow: 0 18px 44px rgba(0,0,0,0.18);
}
.board-signal-rail .sidebar-block-bloomberg {
  padding: 10px;
}
.board-signal-rail .bloomberg-header {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--es-gold, #d9a441);
  font-family: var(--font-mono);
  font-size: 0.60rem;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  border-bottom: 1px solid rgba(245,184,65,0.14);
  padding-bottom: 7px;
  margin-bottom: 2px;
}
.board-signal-rail .bloomberg-feed {
  display: grid;
  gap: 0;
}
.board-signal-rail .bloomberg-row {
  display: grid;
  grid-template-columns: minmax(0,1fr) 64px 44px;
  align-items: center;
  gap: 4px;
  padding: 5px 4px;
  border-bottom: 1px solid rgba(255,255,255,0.04);
}
.board-signal-rail .bloomberg-row:last-child {
  border-bottom: none;
}
.board-signal-rail .bloomberg-topic {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #cdd7e3;
  font-size: 0.68rem;
  font-weight: 500;
}
.board-signal-rail .bloomberg-topic small {
  display: block;
  color: #475569;
  font-size: 0.58rem;
  margin-top: 1px;
}
.board-signal-rail .bloomberg-status {
  padding: 2px 4px;
  border-radius: 3px;
  font-family: var(--font-mono);
  font-size: 0.58rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-align: center;
  text-transform: uppercase;
}
.board-signal-rail .bloomberg-status.is-verified {
  background: rgba(24,212,123,0.12);
  color: #18D47B;
  border: 1px solid rgba(24,212,123,0.28);
}
.board-signal-rail .bloomberg-status.is-escalating {
  background: rgba(230,180,80,0.12);
  color: var(--es-amber, #d9a441);
  border: 1px solid rgba(230,180,80,0.28);
}
.board-signal-rail .bloomberg-status.is-developing {
  background: rgba(59,130,246,0.10);
  color: #60a5fa;
  border: 1px solid rgba(59,130,246,0.24);
}
.board-signal-rail .bloomberg-status.is-watch {
  background: rgba(100,116,139,0.10);
  color: #94a3b8;
  border: 1px solid rgba(100,116,139,0.22);
}
.board-signal-rail .bloomberg-conf {
  font-family: var(--font-mono);
  font-size: 0.68rem;
  font-weight: 700;
  text-align: right;
}
.board-signal-rail .bloomberg-conf.is-verified { color: #18D47B; }
.board-signal-rail .bloomberg-conf.is-strong { color: var(--es-amber, #d9a441); }
.board-signal-rail .bloomberg-conf.is-developing { color: #64748b; }
.board-signal-rail .bloomberg-conf.is-forming { color: #475569; }
.board-signal-rail .bloomberg-empty {
  margin: 0;
  padding: 6px 4px;
  color: #475569;
  font-family: var(--font-mono);
  font-size: 0.66rem;
}
`;

/**
 * `backed`: two or more distinct sources, or an official source attached
 * (verifiedClaimIsBacked). The confirmed lane holds every row whose verdict is
 * "confirmed", which one wire reporting a designation is enough for; without
 * backing the row says what happened, "Reported", not "Verified".
 */
function statusBadge(lane: string, confidence: number, backed: boolean): { label: string; cls: string } {
  const s = lane.toLowerCase();
  if (s === "confirmed") return backed ? { label: "Verified", cls: "is-verified" } : { label: "Reported", cls: "is-developing" };
  if (s === "escalating") return { label: "Escalating", cls: "is-escalating" };
  if (s === "live" || s === "decision") return { label: "Developing", cls: "is-developing" };
  // "background" and any other unmapped lane: derive from confidence threshold
  if (confidence >= 70) return { label: "Escalating", cls: "is-escalating" };
  return { label: "Developing", cls: "is-developing" };
}

/**
 * The feed's third column: the evidence stage, read off distinct sources.
 *
 * It used to print publicConfidenceLabel(confidence), whose top band is
 * "Strong pattern match". Nothing behind that row matches a pattern: no
 * historical-match field reaches the board, and the confidence is the
 * pipeline's prior for the signal type. What the row can say truthfully is how
 * many distinct sources stand behind it.
 */
function evidenceStage(sources: number): { label: string; cls: string } {
  return { label: evidenceStageLabel(sources), cls: sources >= 3 ? "is-strong" : sources === 2 ? "is-developing" : "is-forming" };
}

/**
 * Distinct sources across the rows a feed line stands for, by the server's
 * source identity rule (lib/sourceIdentity): signal rows by their sources'
 * identity keys, so "4 line moves" from one odds feed is one source; other
 * rows by their own printed count, taken at the largest, never summed.
 */
function groupSources(group: readonly BoardSituation[]): number {
  const signals = group
    .filter((s) => s.kind === "signal" && s.signal)
    .map((s) => s.signal as BoardSignalInput);
  const others = group
    .filter((s) => !(s.kind === "signal" && s.signal))
    .map((s) => printedReportCount(s) ?? 0);
  return Math.max(signals.length ? distinctSignalSources(signals) : 0, ...others, 0);
}

function isStale(s: BoardSituation): boolean {
  if (!s.signal) return false;
  const age = signalAgeMinutes(s.signal as BoardSignalLike);
  return age !== null && age > STALE_THRESHOLD_MINUTES;
}

function pluralTypeLabel(label: string): string {
  if (/\binjury$/.test(label)) return label.slice(0, -6) + "injuries";
  return label + "s";
}

/**
 * Whether this row can name who it is about.
 *
 * `SignalRow` prints `s.player ?? s.team ?? ""`, so a row with neither renders
 * as a bare topic — "Injury", "Market Movement" — with no subject at all.
 *
 * THE ORDER MATTERS, which is why this is its own function and is called where
 * it is. `dedupeBySignalType` collapses a group of rows sharing a signal type
 * into one summary row and deliberately CLEARS `player` and `team` on it
 * ("4 injuries" is about four subjects, not one). Filtering after the dedupe
 * would therefore throw away every summary row — the rail's most useful rows —
 * while keeping the subjectless singletons it was meant to remove. Filtering
 * first removes the subjectless rows and lets the rest group as before.
 */
function namesItsSubject(situation: BoardSituation): boolean {
  return Boolean(situation.player?.trim() || situation.team?.trim());
}

function dedupeBySignalType(situations: BoardSituation[]): BoardSituation[] {
  const groups = new Map<string, BoardSituation[]>();
  for (const s of situations) {
    const key = s.signalType ?? s.title;
    const group = groups.get(key) ?? [];
    group.push(s);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const best = group.sort((a, b) => b.confidence - a.confidence)[0];
    const sources = groupSources(group);
    if (group.length <= 1) return { ...best, distinctRealSources: sources };
    const typeLabel = (best.signalType ?? best.title).replace(/_/g, " ");
    return { ...best, id: `summary-${best.signalType ?? best.title}`, signalType: `${group.length} ${pluralTypeLabel(typeLabel)}`, player: undefined, team: undefined, distinctRealSources: sources };
  });
}

function SignalRow({ s }: { s: BoardSituation }) {
  const rawTopic = s.signalType ?? "update";
  const topic = /^\d/.test(rawTopic)
    ? rawTopic.replace(/_/g, " ")
    : rawTopic.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const subject = s.player ?? s.team ?? "";
  const conf = Math.round(s.confidence);
  const backed = verifiedClaimIsBacked({
    sourceCount: s.distinctRealSources ?? 0,
    officialSource: s.signal ? signalHasOfficialSource(s.signal as BoardSignalLike) : false,
  });
  const { label, cls } = statusBadge(s.lane, conf, backed);
  const stage = evidenceStage(s.distinctRealSources ?? 0);
  return (
    <div className="bloomberg-row">
      <span className="bloomberg-topic">
        {topic}
        {subject && <small>{subject}</small>}
      </span>
      <span className={`bloomberg-status ${cls}`}>{label}</span>
      <span className={`bloomberg-conf ${stage.cls}`}>{stage.label}</span>
    </div>
  );
}

/**
 * `loading`: the board has no settled answer yet. An empty feed then reads as
 * loading, not as "no active signals".
 */
export function BoardSignalRail({ situations, className, loading = false }: { situations: BoardSituation[]; className?: string; loading?: boolean }) {
  const feed = dedupeBySignalType(
    situations.filter((s) => !isStale(s) && namesItsSubject(s)),
  ).slice(0, 7);
  const slowFeed = useSlowLoading(feed.length === 0 && loading);
  return (
    <>
      <style>{SIGNAL_RAIL_CSS}</style>
      <aside className={`board-signal-rail${className ? ` ${className}` : ""}`} aria-label="Signal feed">
        <section className="sidebar-block sidebar-block-bloomberg">
          <header className="bloomberg-header">
            <span className="es-live-dot es-live-pulse" aria-hidden="true" />
            Signal Feed
          </header>
          <div className="bloomberg-feed">
            {feed.length === 0 && loading ? (
              <p className="bloomberg-empty" role="status">{slowFeed ? SLOW_LOADING_COPY : "Loading signals…"}</p>
            ) : feed.length === 0 ? (
              <p className="bloomberg-empty">ES Agents monitoring — no active signals</p>
            ) : (
              feed.map((s) => <SignalRow key={s.id} s={s} />)
            )}
          </div>
        </section>
      </aside>
    </>
  );
}
