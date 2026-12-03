import { reportCountText } from "@/lib/reportCount";
import { SLOW_LOADING_COPY, useSlowLoading } from "@/hooks/useSlowLoading";

export const TICKER_EMPTY_COPY = "No new reports on this board";
export const TICKER_LOADING_COPY = "Loading reports…";

const TICKER_CSS = `
.live-intel-ticker {
  position: relative;
  z-index: 2;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  min-height: 34px;
  border-bottom: 1px solid rgba(245,184,65,0.12);
  background:
    linear-gradient(90deg, rgba(245,184,65,0.08), transparent 28%),
    rgba(5,5,5,0.84);
  overflow: hidden;
}
.live-intel-ticker-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
  padding: 0 16px 0 18px;
  border-right: 1px solid rgba(245,184,65,0.12);
  color: var(--es-gold, #d9a441);
  font-family: var(--font-cond);
  font-size: 0.64rem;
  font-weight: 950;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  white-space: nowrap;
}
.live-intel-ticker-window {
  min-width: 0;
  overflow: hidden;
  mask-image: linear-gradient(90deg, black 95%, transparent);
}
.live-intel-ticker-track {
  display: flex;
  width: max-content;
  animation: liveIntelTicker 68s linear infinite;
}
.live-intel-ticker-track span {
  position: relative;
  flex: 0 0 auto;
  padding: 0 34px;
  color: #cbd5e1;
  font-family: var(--font-cond);
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  line-height: 34px;
  white-space: nowrap;
}
.live-intel-ticker-track span::before {
  content: "";
  position: absolute;
  left: 10px;
  top: 50%;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: rgba(245,184,65,0.38);
  transform: translateY(-50%);
}
@keyframes liveIntelTicker {
  from { transform: translateX(0); }
  to { transform: translateX(-50%); }
}
@media (prefers-reduced-motion: reduce) {
  .live-intel-ticker-track {
    animation: none;
  }
}
@media (max-width: 760px) {
  .live-intel-ticker {
    grid-template-columns: 1fr;
  }
  .live-intel-ticker-brand {
    min-height: 28px;
    padding-inline: 12px;
    border-right: 0;
    border-bottom: 1px solid rgba(245,184,65,0.12);
    font-size: 0.64rem;
  }
  .live-intel-ticker-track span {
    padding: 0 18px;
    font-size: 0.62rem;
    line-height: 28px;
  }
}
`;

/**
 * `loading`: the board has no settled answer yet. With no items, the ticker
 * then says it is loading instead of claiming the board has no reports.
 */
export function LiveTicker({ items, className, loading = false }: { items: string[]; className?: string; loading?: boolean }) {
  const slow = useSlowLoading(loading && items.length === 0);
  const visibleItems = items.length ? items : [loading ? (slow ? SLOW_LOADING_COPY : TICKER_LOADING_COPY) : TICKER_EMPTY_COPY];
  const doubled = [...visibleItems, ...visibleItems];
  return (
    <>
      <style>{TICKER_CSS}</style>
      <div className={`live-intel-ticker${className ? ` ${className}` : ""}`} aria-label="Live intelligence ticker">
        <div className="live-intel-ticker-brand">
          <span className="es-live-dot es-live-pulse" />
          EdgeSetter Live
        </div>
        <div className="live-intel-ticker-window">
          <div className="live-intel-ticker-track">
            {doubled.map((item, index) => (
              <span key={`${item}-${index}`}>{item}</span>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

/**
 * The board ticker: one fact per story the board itself prints, in its own
 * template-built headline, with the card's one report count.
 *
 * It used to read the raw /api/v2/situations list and print "NBA: LAC watch
 * tightening" for any situation in the escalating state, which asserts a
 * movement no field records, plus "CFB: 2 reports tracking operator note" for
 * a subjectless 4-day-old canonical note the board's age cut had already
 * dropped (the count was distinctRealSources, so it was right about a story
 * nobody could see). Building from the rendered stories means the ticker can
 * only repeat what a card on the page says.
 */
export interface BoardTickerStory {
  readonly league?: string;
  readonly headline: string;
  /** The card's printed report count (printedReportCount). */
  readonly sourceCount?: number;
  readonly row?: { readonly kind?: string };
}

export function buildBoardTickerItems(stories: readonly BoardTickerStory[]): string[] {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const story of stories) {
    if (items.length >= 6) break;
    if (story.row?.kind === "game") continue;
    const headline = story.headline?.trim();
    if (!headline || seen.has(headline)) continue;
    seen.add(headline);
    const count = story.sourceCount ? ` · ${reportCountText(story.sourceCount)}` : "";
    items.push(`${story.league ? `${story.league}: ` : ""}${headline}${count}`);
  }
  return items;
}
