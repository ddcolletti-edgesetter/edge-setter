/**
 * Sentences the scoring engine writes about ITSELF: why its confidence number
 * moved, what its factors weigh, what state its lifecycle machine is in. They
 * are true of the engine and of no story, and none of them was built from a
 * fact about the game, team or player. None may print as card copy.
 *
 * Sources (server/pipeline/situations-api.ts):
 * - explainConfidenceFactors: whyConfidenceIncreased / whyConfidenceDecreased /
 *   evidenceThatMattersMost / whatRemainsUncertain
 * - explainLifecycleState: lifecycleExplanation
 * - summarizeValidatorAgreement: latestEvidence[].validatorAgreement
 * and the client's own confidence-delta label ("Confidence building +N").
 *
 * On prod (2026-12-02) the MLB lead printed "Reliable source quality is a
 * meaningful contributor." as "What changed" and "Independent confirmation is
 * still limited." under it, and every canonical card's source line read
 * "Single report / Validator agreement is partial".
 */

import { splitSentences } from "./sentences";
const ENGINE_RATIONALE: readonly RegExp[] = [
  // explainConfidenceFactors
  /confidence (?:increased|decreased) by \d+ points/i,
  /official confirmation is now part of the evidence set/i,
  /independent confirmations? (?:support the same situation|show convergence|is still limited)/i,
  /market movement aligns with the reported development/i,
  /validator agreement/i,
  /validator evidence attached/i,
  /no material (?:positive|negative) confidence movement/i,
  /contradictory evidence (?:is applying|applied|still needs)/i,
  /freshness is weak/i,
  /reliable source quality is a meaningful contributor/i,
  /cross-source confirmation is materially supporting confidence/i,
  /aligned market movement is relevant evidence/i,
  /the current read depends on a limited evidence set/i,
  /remaining uncertainty is low relative to the current evidence/i,
  // explainLifecycleState
  /monitor only; evidence is not strong enough/i,
  // Matches both the current wording and the older server's "Early ...".
  /evidence is forming and should be tracked/i,
  /multiple inputs are active, but the situation is still changing/i,
  /operational attention is warranted/i,
  /supported strongly enough to treat as confirmed/i,
  /closed the verification loop/i,
  /losing immediacy but remains useful context/i,
  /reached an end state and should not drive/i,
  /historical record only; keep it available/i,
  /contradicted or failed validation and should not be surfaced/i,
  // client-side score movement
  /confidence (?:building|cooling) [+-−]?\d+/i,
  /\b\d+ evidence events tracked\b/i,
  // server/pipeline/situations-confidence.ts: the reasons on
  // confidenceHistoryPreview[].reasons. On the NFL lead of 2026-12-09 (Saquon
  // Barkley, PHI) these were the only "why" the story carried.
  /materially supports the situation/i,
  /convergence beyond a single source/i,
  /confidence remains low and watch-only/i,
  /confidence is supported by moderate evidence/i,
  /evidence strengthened the read/i,
  // explainLifecycleState transitions: stateHistoryPreview[].reason
  /moved situation to earned finality/i,
  /lifecycle advanced to \w+ from evidence/i,
  // confirmationSignals / historical-pattern basis
  /official confirmation attached/i,
  /official lifecycle state/i,
  /confidence increased on latest evidence/i,
];

/** Whether the text carries any engine-rationale sentence. */
export function isEngineRationale(value?: string | null): boolean {
  const text = String(value ?? "");
  if (!text.trim()) return false;
  return ENGINE_RATIONALE.some((pattern) => pattern.test(text));
}

/**
 * The value with every engine-rationale piece removed, or undefined when
 * nothing is left. Pieces are sentences, or the " / " segments the adapters
 * join engine lines with.
 */
export function withoutEngineRationale(value?: string | null): string | undefined {
  const text = String(value ?? "").trim();
  if (!text) return undefined;
  if (!isEngineRationale(text)) return text;
  const kept = text
    .split(/\s+\/\s+/)
    .flatMap((segment) => splitSentences(segment))
    .map((piece) => piece.trim())
    .filter((piece) => piece && !isEngineRationale(piece));
  return kept.length ? kept.join(" ") : undefined;
}

/**
 * Lines that are, in full, a word for where the engine's lifecycle or timing
 * machine stands, not a fact about the story: the canonical timing stage
 * (boardAdapters timingStageLabel) and the evidence stage, in their raw form and
 * after publicStoryText rewrote them ("official confirmation" → "official
 * update", "source agreement" → "Reports aligned").
 *
 * Whole-line only. "Eagles say the update is official" is a sentence about the
 * story; "official update" on its own is the lifecycle state "official".
 */
const ENGINE_STAGE_LINE = new RegExp(
  "^(?:" + [
    "official (?:confirmation|update)s?",
    "public confirmation",
    "confirmed update",
    "market (?:moving|reacting)",
    "market is reacting",
    "developing window",
    "new (?:signal|development)",
    "quiet board",
    "cooling story",
    "fully priced",
    "consensus forming",
    "reports aligned",
    "source agreement",
    "(?:still )?forming",
    "needs more confirmation",
    "(?:timing|source) check (?:pending|complete)",
  ].join("|") + ")\\.?$",
  "i",
);

/**
 * The pipeline's category line: a subject and the signal's type, "PHI: injury
 * update" (situation summary) or "Eyioma Uwazurike — injury report". It names
 * a category, and the headline already names it better. The subject may be a
 * team code or a name; a hyphen counts as the separator only with spaces round
 * it, so "Smith-Njigba" is not cut.
 */
const CATEGORY_LINE = /^[^:—–]{2,60}?(?:\s*:\s*|\s+[—–-]\s+)(?:injury|lineup|roster|transaction|coaching|depth chart|availability|status)(?:\s+(?:update|report|change|move|news))?\.?$/i;

/** Whether this one piece (a sentence or " / " segment) is engine state. */
function isEngineStatePiece(piece: string): boolean {
  const text = piece.trim();
  return Boolean(text) && (isEngineRationale(text) || ENGINE_STAGE_LINE.test(text) || CATEGORY_LINE.test(text));
}

/**
 * Whether any part of the text is engine state: a rationale sentence, a stage
 * word standing as the whole line, or the pipeline's category line.
 */
export function isEngineStateText(value?: string | null): boolean {
  const text = String(value ?? "").trim();
  if (!text) return false;
  if (isEngineStatePiece(text)) return true;
  return text.split(/\s+\/\s+/).flatMap((segment) => splitSentences(segment)).some(isEngineStatePiece);
}

/**
 * Story text with every engine-state piece removed, or undefined when nothing
 * is left. Every board card's story lines (deck, What happened, Why it matters,
 * Watch next, the lead's related items) pass through this, so none of them can
 * print the engine describing itself.
 */
export function withoutEngineState(value?: string | null): string | undefined {
  const text = String(value ?? "").trim();
  if (!text) return undefined;
  if (!isEngineStateText(text)) return text;
  const kept = text
    .split(/\s+\/\s+/)
    .flatMap((segment) => splitSentences(segment))
    .map((piece) => piece.trim())
    .filter((piece) => piece && !isEngineStatePiece(piece));
  return kept.length ? kept.join(" ") : undefined;
}

/** The phrases the guard tests search rendered text for. */
export const ENGINE_RATIONALE_PATTERNS = ENGINE_RATIONALE;
