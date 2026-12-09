/**
 * Plain wording for the story page (/story/:id).
 *
 * The situations API sends several fields written for the engine's operators:
 * lifecycleExplanation ("Operational attention is warranted because evidence
 * and timing pressure are rising."), the confidence factor sentences
 * ("Validator agreement is not yet strong enough to close the loop."), the
 * calibration summary ("... for this operator note read; outcome and
 * comparable movement support are still pending.", not printed, see the end
 * of this file) and the confirmation / weakening signal tags ("validator
 * agreement support").
 *
 * The server strings stay as they are (other callers, replay fixtures). The
 * page prints them through this file instead, which is an ALLOWLIST: every
 * known engine sentence maps to a plain one or to nothing, and a sentence it
 * does not know is not printed. So a new engine phrase cannot reach a reader
 * until someone writes its plain version here.
 */
import { hasOfficialSourceEntry } from "./officialSource";
import type { CanonicalSituationLifecycleState } from "./situationsApi";

const OFFICIAL_CONFIRMATION_TEXT = "Official confirmation";

/**
 * One line under the headline saying where the story stands, keyed on the
 * state (not on the server's sentence). confirmed / official print only when
 * the claim is backed (2+ distinct sources or an official source), the same
 * gate the page's "Verified" badge uses, so the line cannot say "confirmed"
 * under an unbacked badge.
 */
export function plainLifecycleLine(state: CanonicalSituationLifecycleState | string | null | undefined, backed: boolean): string | undefined {
  switch (state) {
    case "watching":
      return "Early report. Not enough to go on yet.";
    case "emerging":
      return "More reports are coming in. Not confirmed yet.";
    case "developing":
      return "Still developing. Details may change.";
    case "escalating":
      return "This story is picking up.";
    case "confirmed":
      return backed ? "Confirmed by more than one source." : undefined;
    case "official":
      return backed ? "Confirmed by an official source." : undefined;
    case "cooling":
      return "Older story. Still useful background.";
    case "resolved":
      return "This story has played out.";
    case "archived":
      return "Archived story.";
    case "invalidated":
      return "Later reports contradicted this story.";
    default:
      return undefined;
  }
}

/** Server sentence (situations-api explainConfidenceFactors) → plain, or null to drop. */
const CONFIDENCE_FACTOR_TEXT: Record<string, string | null> = {
  // evidenceThatMattersMost
  "Reliable source quality is a meaningful contributor.": "The source is one we rate as reliable.",
  "Cross-source confirmation is materially supporting confidence.": "Other reports say the same thing.",
  "Aligned market movement is relevant evidence.": "The betting line moved the same way.",
  "The current read depends on a limited evidence set.": "Based on few reports so far.",
  // whatRemainsUncertain
  "Independent confirmation is still limited.": "Few other sources have confirmed it.",
  "Validator agreement is not yet strong enough to close the loop.": "Our checks have not confirmed it yet.",
  "Contradictory evidence still needs resolution.": "Some reports disagree.",
  // Not printed: "nothing is unclear" is a claim the engine cannot back. It
  // reads its own factor scores, not what is still unknown about the story.
  "Remaining uncertainty is low relative to the current evidence.": null,
};

/** Server tag (situations-calibration confirmationSignals) → plain, or null to drop. */
const SUPPORT_TEXT: Record<string, string | null> = {
  "cross-source support": "More than one source reports it",
  "official confirmation attached": OFFICIAL_CONFIRMATION_TEXT,
  "validator agreement support": "Our checks agree",
  "comparable movement present": "The betting line moved",
  "confidence increased on latest evidence": "The latest report made it stronger",
  // The state badge already says this.
  "confirmed lifecycle state": null,
  "official lifecycle state": null,
  "confirmation pending": "No confirmation yet",
};

/** Server tag (situations-calibration weakeningSignals) → plain, or null to drop. */
const AGAINST_TEXT: Record<string, string | null> = {
  "limited source depth": "Few sources so far",
  "limited sample": "Only one report so far",
  "freshness is weak": "The latest report is not recent",
  "pending market reaction": "The betting line has not moved",
  "confidence weakened on latest evidence": "The latest report made it weaker",
  "contradictory evidence present": "Some reports disagree",
  "no material weakening signal from current factors": null,
};

function mapAll(items: readonly string[] | null | undefined, table: Record<string, string | null>): string[] {
  const out: string[] = [];
  for (const item of items ?? []) {
    const plain = table[item.trim()];
    if (plain && !out.includes(plain)) out.push(plain);
  }
  return out;
}

export const plainConfidenceFactors = (items: readonly string[] | null | undefined) => mapAll(items, CONFIDENCE_FACTOR_TEXT);
/**
 * The support tags in plain words. "Official confirmation" prints only when
 * the story's source trail names an official source (hasOfficialSourceEntry,
 * the board's check). The engine's tag does not mean that: its
 * official_confirmation factor is above 0 whenever the processor marked the
 * signal "confirmed", and every transaction is marked so, whoever reported it
 * (an NE roster move from three reporters on X carried it).
 */
export function plainSupportSignals(items: readonly string[] | null | undefined, context: { officialSourceInTrail?: boolean } = {}): string[] {
  const plain = mapAll(items, SUPPORT_TEXT);
  return context.officialSourceInTrail ? plain : plain.filter((line) => line !== OFFICIAL_CONFIRMATION_TEXT);
}


/** Whether any source in the story's trail is an official one (team, league, official feed). */
export function trailHasOfficialSource(trail: readonly { source_name?: string | null }[] | null | undefined): boolean {
  return hasOfficialSourceEntry((trail ?? []).map((entry) => entry.source_name), []);
}
export const plainAgainstSignals = (items: readonly string[] | null | undefined) => mapAll(items, AGAINST_TEXT);

/*
 * calibrationSummary has no plain version and the page does not print it. Its
 * level reads as a comparison with past stories ("Historical calibration shows
 * moderate pattern support for this operator note read"), but patternConfidence
 * in situations-calibration sets that level from this story's own source count,
 * line move and official flag whenever no comparable matched. A plain line
 * ("similar past stories: moderate match") would claim a comparison that was
 * never made.
 */
