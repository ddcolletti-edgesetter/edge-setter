import { sourceTimingLines, type SourceTimingFields } from "@/lib/sourceTiming";
import { cn } from "@/lib/utils";

/**
 * "Posted 2:00 PM · @source" and "Spotted by ES 2:03 PM", side by side under
 * a card's headline. Two times for the reader to compare; no gap is computed
 * or printed. See lib/sourceTiming. Renders nothing when there is no time.
 */
export function SourceTimingLine({ timing, className }: { timing: SourceTimingFields | null | undefined; className?: string }) {
  const lines = sourceTimingLines(timing);
  if (!lines.length) return null;
  return (
    <div
      data-testid="source-timing"
      className={cn("mt-1.5 flex max-w-full flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.68rem] font-semibold leading-snug text-muted-foreground tabular-nums", className)}
    >
      {lines.map((line) => <span key={line} className="min-w-0 break-words">{line}</span>)}
    </div>
  );
}
