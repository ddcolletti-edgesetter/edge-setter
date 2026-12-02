/**
 * Source text never prints.
 *
 * A signal's `body` is whatever its feed sent: an ESPN injury `notes`
 * paragraph, an RSS description, a Rotowire blurb. It is third-party prose
 * copied from the source ("Though there were initial fears that Loveland
 * could be IR-bound..."), so no card, row, lead, drawer or story body may
 * print it. Classifiers may still read it (contradiction checks, recap and
 * noise filters), which is why the adapters carry it as `sourceText`, a field
 * no component renders.
 *
 * What a card prints in its place is built here from structured facts we hold
 * as fields: the story type, player, team, the body part the server put in its
 * own injury headline template, and the designation. A fact we do not hold is
 * omitted, never filled from prose.
 */
import { badgeableInjuryDesignation } from "./injuryDesignation";

/** Longest body text a card may print that was not built from a template. */
export const RENDERED_TEXT_WORD_LIMIT = 25;

export function wordCount(text: string | null | undefined): number {
  const trimmed = String(text ?? "").trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

const TYPE_LABELS: Record<string, string> = {
  injury_update: "Injury update",
  lineup_change: "Lineup change",
  line_move: "Line move",
  weather: "Weather",
  roster_move: "Roster move",
  transaction: "Roster move",
  coaching_change: "Coaching change",
  eligibility: "Eligibility",
  matchup_edge: "Matchup",
  depth_chart: "Depth chart",
  operator_note: "Team note",
};

export function signalTypeLabel(type: string | null | undefined): string | undefined {
  const key = String(type ?? "").trim().toLowerCase();
  if (!key) return undefined;
  if (TYPE_LABELS[key]) return TYPE_LABELS[key];
  const words = key.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : undefined;
}

/**
 * The body part, only from the server's own injury headline template
 * "<player> (<body part>) — <designation|injury report>" and only when the
 * name in it is the signal's player. An RSS title that happens to hold a
 * parenthesis is not read.
 */
export function templatedBodyPart(headline: string | null | undefined, player: string | null | undefined): string | undefined {
  const name = String(player ?? "").trim();
  if (!name) return undefined;
  const match = String(headline ?? "").match(/^(.+?) \(([^()]{1,30})\) — [^—]{1,30}$/);
  if (!match || match[1].trim() !== name) return undefined;
  const part = match[2].trim();
  return part && part.toLowerCase() !== "undisclosed" ? part : undefined;
}

export interface StructuredSignalFields {
  signal_type?: string | null;
  headline?: string | null;
  body?: string | null;
  player?: string | null;
  team?: string | null;
  injury_designation?: string | null;
  injury_designation_source?: string | null;
}

/**
 * The card's detail line, from structured fields only:
 * "Injury update · Colston Loveland · CHI · Knee · OUT". Missing facts drop
 * out; the type label is always there, so the line is never empty.
 */
export function structuredSignalDetail(signal: StructuredSignalFields): string {
  const designation = signal.signal_type === "injury_update"
    ? badgeableInjuryDesignation(
        signal.injury_designation,
        `${signal.headline ?? ""} ${signal.body ?? ""}`,
        signal.injury_designation_source,
      )
    : undefined;
  const parts = [
    signalTypeLabel(signal.signal_type) ?? "Update",
    signal.player?.trim() || undefined,
    signal.team?.trim() || undefined,
    signal.signal_type === "injury_update" ? templatedBodyPart(signal.headline, signal.player) : undefined,
    designation,
  ].filter((part): part is string => Boolean(part));
  return Array.from(new Set(parts)).join(" · ");
}
