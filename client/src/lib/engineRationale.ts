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

/** The phrases the guard tests search rendered text for. */
export const ENGINE_RATIONALE_PATTERNS = ENGINE_RATIONALE;
