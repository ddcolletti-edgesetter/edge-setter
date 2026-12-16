/**
 * Replay demo weeks: the export and audit scripts' arguments, and where each
 * week's snapshot file goes.
 *
 * Week 7 keeps the original file (DEFAULT_DEMO_SNAPSHOT_PATH), which is also
 * what the server reads when DEMO_SNAPSHOT_PATH is unset. Every other week
 * defaults to its own file next to it, so exporting a new week never touches
 * Week 7. The export also refuses to write over a file that holds a
 * different week (refuseOtherWeek), whatever --out says.
 *
 * Pure: no fs or DB here except reading an existing snapshot's week number.
 */
import fs from "fs";
import path from "path";
import { DEFAULT_DEMO_SNAPSHOT_PATH } from "./routes";

export interface DemoWeekWindow {
  /** Window [start, end): Tuesday 06:00 ET to the next Tuesday 06:00 ET. */
  start: string;
  end: string;
  /** Demo clock: nothing stored after it is shown. */
  clock: string;
}

/** Known replay weeks. Flags given on the command line win over these. */
export const DEMO_WEEKS: Readonly<Record<number, DemoWeekWindow>> = {
  // Sun Oct 25 2026, 11:00 AM EDT
  7: { start: "2026-10-20T10:00:00Z", end: "2026-10-27T10:00:00Z", clock: "2026-10-25T15:00:00Z" },
  // Sun Dec 13 2026, 11:00 AM EST (EST is UTC-5, so 06:00 ET is 11:00Z)
  14: { start: "2026-12-08T11:00:00Z", end: "2026-12-15T11:00:00Z", clock: "2026-12-13T16:00:00Z" },
};

/** Week 7 → the original file; week N → nfl-demo-snapshot-weekN.json beside it. */
export function demoSnapshotPathForWeek(week: number): string {
  if (week === 7) return DEFAULT_DEMO_SNAPSHOT_PATH;
  return path.posix.join(path.posix.dirname(DEFAULT_DEMO_SNAPSHOT_PATH), `nfl-demo-snapshot-week${week}.json`);
}

export function argValue(args: string[], name: string): string | undefined {
  return args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
}

export type DemoWeekArgs =
  | { ok: true; dbPath: string; week: number; start: string; end: string; clock: string; out: string }
  | { ok: false; error: string };

/**
 * <pipeline.db> --week=N [--start=ISO --end=ISO --clock=ISO] [--out=path]
 * A known week needs only --week; any of start/end/clock given replaces the preset's.
 */
export function resolveDemoWeekArgs(args: string[]): DemoWeekArgs {
  const dbPath = args.find((a) => !a.startsWith("--"));
  const week = Number(argValue(args, "week"));
  if (!dbPath) return { ok: false, error: "missing <pipeline.db>" };
  if (!Number.isInteger(week) || week < 1) return { ok: false, error: "missing or bad --week=N" };
  const preset = DEMO_WEEKS[week];
  const start = argValue(args, "start") ?? preset?.start;
  const end = argValue(args, "end") ?? preset?.end;
  const clock = argValue(args, "clock") ?? preset?.clock;
  if (!start || !end || !clock) {
    return { ok: false, error: `week ${week} has no preset: give --start, --end and --clock (known weeks: ${Object.keys(DEMO_WEEKS).join(", ")})` };
  }
  const bad = (["start", "end", "clock"] as const).filter((k) => !Number.isFinite(Date.parse({ start, end, clock }[k])));
  if (bad.length) return { ok: false, error: `not a valid time: --${bad.join(", --")}` };
  if (!(Date.parse(start) <= Date.parse(clock) && Date.parse(clock) < Date.parse(end))) {
    return { ok: false, error: "--clock must be inside [--start, --end)" };
  }
  const out = argValue(args, "out") ?? demoSnapshotPathForWeek(week);
  return { ok: true, dbPath, week, start, end, clock, out };
}

/**
 * Error text when writing `week` to `file` would replace a different week's
 * snapshot (or a file that is not a snapshot); null when it is safe: no file
 * yet, or the same week being re-exported.
 */
export function refuseOtherWeek(file: string, week: number): string | null {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch (e: any) {
    return e?.code === "ENOENT" ? null : `cannot read existing ${file}: ${e?.message ?? e}`;
  }
  let existing: unknown;
  try { existing = (JSON.parse(raw) as any)?.week; } catch { existing = undefined; }
  if (existing === week) return null;
  if (typeof existing !== "number") return `refusing to overwrite ${file}: it is not a demo snapshot`;
  return `refusing to overwrite ${file}: it holds Week ${existing}, not Week ${week}. Give a different --out.`;
}
