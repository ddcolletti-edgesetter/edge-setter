export function humanizeSignalType(value?: string | null) {
  const normalized = String(value ?? "").trim().toLowerCase();
  const map: Record<string, string> = {
    injury: "Injury update",
    injury_update: "Injury update",
    lineup: "Lineup update",
    lineup_change: "Lineup change",
    lineup_confirm: "Lineup confirmed",
    rotation: "Rotation update",
    role_change: "Role change",
    line_move: "Market movement",
    line_moves: "Market movement",
    odds_move: "Market movement",
    odds_open: "Market movement",
    market: "Market movement",
    sharp: "Market movement",
    sharp_money: "Market movement",
    transaction: "Roster update",
    roster: "Roster update",
    weather: "Weather update",
  };
  if (!normalized) return "Story update";
  return map[normalized] ?? titleCase(normalized.replace(/_/g, " "));
}

export function publicStoryText(value?: string | number | null, league?: string) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const label = league?.toUpperCase();
  return raw
    .replace(/\bline_move\b/gi, "Market movement")
    .replace(/\binjury_update\b/gi, "Injury update")
    .replace(/\blineup_change\b/gi, "Lineup change")
    .replace(/\bodds_move\b/gi, "Market movement")
    .replace(/\bsource reliability tested\b/gi, "Source check complete")
    .replace(/\bsource reliability pending\b/gi, "Source check pending")
    .replace(/\btiming pattern compared\b/gi, "Timing check complete")
    .replace(/\btiming watch\b/gi, "Timing check pending")
    .replace(/\bverification still thin\b/gi, "Needs more confirmation")
    .replace(/\bsports context moving\b/gi, "Market is reacting")
    .replace(/\bcontext moving\b/gi, "Market reacting")
    .replace(/\bContext Moving\b/g, "Market reacting")
    .replace(/\bsports moving\b/gi, "Market is reacting")
    .replace(/\bsingle-source\b/gi, "Single source")
    .replace(/\bsource agreement\b/gi, "Reports aligned")
    .replace(/\bcorroborated\b/gi, "Multiple reports")
    .replace(/\bbefore full confirmed update\b/gi, "before public confirmation")
    .replace(/\bbefore full public confirmation\b/gi, "before public confirmation")
    .replace(/\bbefore a Confirmed update\b/g, "before a confirmed update")
    .replace(/\bfull confirmed update\b/gi, "public confirmation")
    .replace(/\bpublic confirmation\b/gi, "public confirmation")
    .replace(/\bofficial confirmation\b/gi, "official update")
    .replace(/\bforming\b/gi, "Still forming")
    .replace(/\bthin\b/gi, "Needs more confirmation")
    .replace(/\bStill Still forming\b/gi, "Still forming")
    .replace(/Line moved ([+-]?\d+(?:\.\d+)?) points? (up|down) from open\.?/gi, (_match, points, direction) => {
      const leagueContext = label === "NBA" ? "pre-tip context" : label === "MLB" ? "lineup, pitching, injury, or weather context" : "sports context";
      return `The number has moved ${points} points ${direction} from the opener, suggesting the market is reacting before the full ${leagueContext} is clear.`;
    })
    .replace(/Moved ([+-]?\d+(?:\.\d+)?) pts/gi, "Moved $1 points from the opener")
    .trim();
}

export function sourceCountText(count?: number | null) {
  if (!count) return "Source check pending";
  return `${count} report check${count === 1 ? "" : "s"}`;
}

export function evidenceCountText(count?: number | null) {
  if (!count) return "Evidence pending";
  return `${count} report${count === 1 ? "" : "s"}`;
}

export function publicLifecycleLabel(value?: string | null, context?: VerifiedClaimContext | null) {
  const normalized = String(value ?? "").trim();
  if (!normalized) return "Developing";
  if (/context moving|market-reacting/i.test(normalized)) return "Market reacting";
  if (/urgent|breaking|live/i.test(normalized)) return "Urgent";
  // "Confirmed" is a claim about corroboration, so it needs corroboration. A
  // lone source that reported a designation gets "Reported" — true, and it no
  // longer contradicts the "1 report" sitting next to it. Callers that pass no
  // context are unchanged. See verifiedClaimIsBacked.
  if (/verified|confirmed|consensus|official/i.test(normalized)) {
    return verifiedClaimIsBacked(context) ? "Confirmed" : "Reported";
  }
  if (/watch|review|likely/i.test(normalized)) return "Watch";
  if (/developing|emerging|escalating|elevated|monitoring/i.test(normalized)) return "Developing";
  if (/resolved|stale|cooling/i.test(normalized)) return "Cooling";
  if (/detected/i.test(normalized)) return "New watch";
  return publicStoryText(normalized);
}

/**
 * Source context that governs whether an evidence-strength label may read as
 * "strong". A lone, not-yet-verified source cannot honestly present as strong
 * evidence in a view that also shows "1 report" / "single-source".
 */
export interface EvidenceStrengthContext {
  readonly sourceCount?: number | null;
  readonly verified?: boolean | null;
}

/**
 * The single-source evidence-strength cap, in ONE place. Returns true when a
 * signal's evidence-strength wording must be held back from "strong"/multi-
 * source language: a single (or zero) source that has NOT reached a Verified /
 * official state. Verified stories and 2+ source stories are never capped.
 *
 * Every surface that renders an evidence-strength / confidence tier next to a
 * source count (board top card, stories-to-watch rows, the drawer, the
 * confidence narrative) routes through this predicate — via
 * `publicConfidenceLabel(value, context)` for tier labels, or directly for copy
 * it composes itself — so the card, the list, and the drawer can never disagree
 * about the same single-source story.
 */
export function shouldCapSingleSourceStrength(context?: EvidenceStrengthContext | null): boolean {
  if (!context) return false;
  // No "verified" exemption. A verified flag on one source is that one source's
  // own designation (see verifiedClaimIsBacked), and the rule is about support
  // strength: one distinct source has supported nothing, verified or not.
  return (context.sourceCount ?? 0) < 2;
}

/**
 * Whether a "verified" / "confirmed" claim has anything behind it.
 *
 * The pipeline sets `verdict: "confirmed"` on an injury row as soon as it has a
 * DESIGNATION — one wire saying "OUT" is enough — and the board then derived
 * the operational lifecycle "Verified" from that verdict and printed "ES Agents
 * verified". On prod today 36 of the 37 rows making that claim carry
 * `source_count: 1`, and the same card prints "1 report / Needs more
 * confirmation" a few pixels away. One source reporting a designation is a
 * report, not a verification, and "ES Agents verified" says Edge Setter did
 * something it did not do.
 *
 * This is the companion to {@link shouldCapSingleSourceStrength}, which caps
 * STRENGTH wording and treats `verified` as a reason not to cap. That is right
 * for strength and wrong here: this predicate asks whether the verified flag
 * was earned in the first place. Two or more sources, or an official source
 * attached, earns it; a lone designation does not.
 */
export interface VerifiedClaimContext {
  readonly sourceCount?: number | null;
  /** An official report / injury report / transaction wire source is attached. */
  readonly officialSource?: boolean | null;
}

export function verifiedClaimIsBacked(context?: VerifiedClaimContext | null): boolean {
  if (!context) return true;
  if (context.officialSource) return true;
  return (context.sourceCount ?? 0) >= 2;
}

export function publicConfidenceLabel(value?: string | number | null, context?: EvidenceStrengthContext | null) {
  const text = String(value ?? "").trim();
  const parsed = Number.parseFloat(text.replace("%", ""));
  const label = !Number.isNaN(parsed)
    // No "Strong pattern match" band: no historical matching exists anywhere
    // in the system, so nothing stands behind the word "pattern".
    ? parsed >= 70
      ? "Strong support"
      : parsed >= 55
        ? "Still forming"
        : "Needs more confirmation"
    : publicStoryText(text || "Still forming");
  // A single, unverified source can't read as "Strong ..." in the same view that
  // shows its lone report count. Downgrade only that wording; everything else
  // (including callers that pass no context) is unchanged.
  // The evidence stage, in the Signal Feed's words: "Single source" for one,
  // "Still forming" when no count is known.
  if (shouldCapSingleSourceStrength(context) && /strong/i.test(label)) {
    return context?.sourceCount === 1 ? "Single source" : "Still forming";
  }
  return label;
}

/**
 * The canonical engine's `confidenceFactors.whatRemainsUncertain[0]` has
 * exactly three values, and all three describe the ENGINE's state rather than
 * the story. On the four prod boards they account for every uncertainty line
 * printed — 299 / 64 / 37 rows, 400 of 610 in all.
 *
 * Under a "Watch next" label they tell a reader to watch nothing: the first two
 * restate the source count already on the card, and the third is a claim about
 * confidence, not a next step. Both surfaces that print that tile — the story
 * card's `storyWatchNext` and SituationRow's own "Watch next" line — route
 * through here so they cannot disagree.
 */
const SUPPRESSED_UNCERTAINTY_VALUES = [
  "independent confirmation is still limited",
  "validator agreement is not yet strong enough",
  "remaining uncertainty is low relative to the current evidence",
];

export function isGenericUncertaintyLine(value?: string | null): boolean {
  const text = String(value ?? "").toLowerCase();
  if (!text.trim()) return false;
  return SUPPRESSED_UNCERTAINTY_VALUES.some((v) => text.includes(v));
}

export function publicTimingLabel(value?: string | null, league?: string) {
  if (value?.startsWith('visual:')) {
    return value.replace('visual:', '').trim()
  }
  const raw = String(value ?? "").trim();
  const text = publicStoryText(value, league).toLowerCase();
  if (!text) return "Timing check pending";
  // Market signals — "market is reacting", "market reaction", any market reference
  if (text.includes("market is reacting") || text.includes("market reaction") || text.includes("market"))
    return league?.toUpperCase() === "NBA" ? "Pre-tip market reaction" : "Market moving";
  if (text.includes("early") || text.includes("new signal") || text.includes("new development")) return "New watch";
  if (text.includes("developing")) return "Developing window";
  // Confirmed / officially settled
  if (text.includes("confirmed") || text.includes("official") || text.includes("consensus forming") || text.includes("widely known"))
    return "Confirmed update";
  // Cooling / priced out / stale
  if (text.includes("cooling") || text.includes("priced") || text.includes("stale signal") || text.includes("no remaining edge"))
    return "Cooling";
  // "ES Agents verified" used to pass through here as the Timing pill. Nothing
  // on a card names what was verified or by whom, so the word is not printed;
  // the board's own stage now says "<n> reports" (boardAdapters
  // verifiedTimingStage). Any other source of the phrase falls to the
  // "es agents" branch below.
  // Internal pipeline labels that should not reach the UI as-is
  if (
    text.includes("context moving") ||
    text.includes("source pressure") ||
    text.includes("watch tightening") ||
    text.includes("monitoring only") ||
    text.includes("es agents")
  ) return "ES Agents monitoring";
  return titleCase(text);
}

export function publicUrgencyLabel(score?: number | null) {
  if (score == null) return "Watch";
  if (score >= 95) return "Urgent";
  if (score >= 78) return "Watch";
  if (score >= 58) return "Watch";
  return "Developing";
}

export function marketFocusHeadline(identity: string, league?: string) {
  const leagueLabel = league?.toUpperCase();
  const cleanedIdentity = identity.replace(/\s+/g, " ").trim();
  const hasMatchup = /[@/-]/.test(cleanedIdentity);
  if (leagueLabel === "NBA") {
    return hasMatchup
      ? `${cleanedIdentity} number moves before tip`
      : `Market shifts around ${cleanedIdentity} before tip`;
  }
  if (leagueLabel === "MLB") {
    return hasMatchup
      ? `${cleanedIdentity} line move draws attention before first pitch`
      : `Market shifts toward ${cleanedIdentity} before first pitch`;
  }
  return hasMatchup ? `${cleanedIdentity} market move draws attention` : `Market shifts around ${cleanedIdentity}`;
}

function titleCase(value: string) {
  return value.replace(/\w\S*/g, (part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase());
}
