/**
 * Status word for one replay-demo row.
 *
 * ESPN injury-list rows carry a structured designation. X posts and RSS items
 * do not: their status is read from the post text here, at export time, so the
 * snapshot keeps only our status word and never the text itself.
 *
 * Conservative on purpose. A text yields a status only when it matches exactly
 * one game status (or, with no game status, exactly one practice status). Two
 * different game statuses in one text ("questionable … ruled out"), a negated
 * status ("has not been ruled out") and an in-game status ("questionable to
 * return") all yield null and the row is left out: a wrong answer to "is he
 * playing" is worse than none.
 */

export interface DemoStatus {
  key: string;
  label: string;
}

const S = (key: string, label: string): DemoStatus => ({ key, label });

export const STATUS = {
  out: S("out", "Out"),
  doubtful: S("doubtful", "Doubtful"),
  questionable: S("questionable", "Questionable"),
  gtd: S("gtd", "Game-time decision"),
  ir: S("ir", "Injured reserve"),
  pup: S("pup", "PUP list"),
  activated: S("activated", "Activated"),
  expected: S("expected", "Expected to play"),
  probable: S("probable", "Probable"),
  dnp: S("dnp", "Did not practice"),
  limited: S("limited", "Limited practice"),
  full: S("full", "Full practice"),
} as const;

/** ESPN's normalized designation (espn-nfl.ts normalizeDesignation) → status. */
export function statusFromEspnDesignation(designation: string | null | undefined): DemoStatus | null {
  switch ((designation ?? "").trim().toUpperCase()) {
    case "OUT": return STATUS.out;
    case "DOUBTFUL": return STATUS.doubtful;
    case "QUESTIONABLE": return STATUS.questionable;
    case "IR": return STATUS.ir;
    case "PUP": return STATUS.pup;
    case "PROBABLE": return STATUS.probable;
    default: return null;
  }
}

/**
 * Pattern table. `negated: true` marks a phrase whose meaning already carries
 * its negation ("will not play" = Out, "did not practice"); every other phrase
 * is refused when a negation sits just before it ("has not been ruled out",
 * "no longer questionable", "won't be placed on IR").
 */
type Pattern = { re: RegExp; status: DemoStatus; negated?: true };
const P = (re: RegExp, status: DemoStatus, negated?: true): Pattern => ({ re, status, negated });

// Game statuses. More than one distinct status in one text → null.
const GAME_PATTERNS: Pattern[] = [
  P(/\b(?:will not|won't|wont|is not going to|isn't going to|not going to)\s+play\b/gi, STATUS.out, true),
  P(/\b(?:not|isn't|is not)\s+(?:expected|set)\s+to\s+play\b/gi, STATUS.out, true),
  P(/\bruled out\b/gi, STATUS.out),
  P(/\b(?:is|been|listed|declared|downgraded to|downgraded him to)\s+out\b(?!\s+(?:of|for practice|with|there|here))/gi, STATUS.out),
  P(/\binactive\b/gi, STATUS.out),
  P(/\bdoubtful\b/gi, STATUS.doubtful),
  P(/\bquestionable\b/gi, STATUS.questionable),
  P(/\bgame[- ]time decision\b/gi, STATUS.gtd),
  P(/\b(?:placed|placing|place|put|going|moved|landed|lands|heading|headed)\s+(?:\w+\s+){0,2}(?:on|to)\s+(?:injured reserve|IR)\b/gi, STATUS.ir),
  P(/\bactivated\s+(?:\w+\s+){0,2}(?:from|off)\s+(?:injured reserve|IR|the PUP|PUP)\b/gi, STATUS.activated),
  P(/\bdesignated (?:\w+\s+){0,2}(?:to|for) return\b/gi, STATUS.activated),
  P(/\b(?:expected|set|cleared|good|going) to play\b/gi, STATUS.expected),
  P(/\bwill play\b/gi, STATUS.expected),
  P(/\bno injury designation\b/gi, STATUS.expected),
];

const PRACTICE_PATTERNS: Pattern[] = [
  P(/\b(?:did not|didn't|does not|doesn't) practice\b|\bDNP\b/g, STATUS.dnp, true),
  P(/\blimited\s+(?:in\s+)?(?:practice|participant|participation)\b|\bwas limited\b/gi, STATUS.limited),
  P(/\bfull(?:y)?\s+(?:participant|participation|practice)\b|\bpracticed fully\b/gi, STATUS.full),
];

/** A negation within the few words before a phrase: "has not been ", "no longer ", "won't be ". */
const NEGATION_BEFORE = /\b(?:not|never|no longer|isn't|wasn't|aren't|won't|wont|hasn't|haven't|didn't|doesn't|unlikely to|without)\b(?:\s+\w+){0,3}\s*$/i;

/** In-game designations ("questionable to return") are about a game already being played. */
const IN_GAME = /\b(?:questionable|doubtful|probable|out)\s+to return\b|\b(?:will not|won't|wont|did not|didn't|not) return\b|\b(?:rest|remainder) of the (?:game|contest)\b/i;

type Match = { status: DemoStatus; start: number; end: number; negated: boolean };

function scan(text: string, patterns: Pattern[]): Match[] {
  const out: Match[] = [];
  for (const p of patterns) {
    for (const m of text.matchAll(p.re)) {
      const start = m.index ?? 0;
      out.push({ status: p.status, start, end: start + m[0].length, negated: p.negated === true });
    }
  }
  return out;
}

/**
 * One status, null (none), or a refusal: "negated" (a negation just before a
 * phrase) or "conflicting" (more than one distinct status). A plain phrase
 * that sits inside a self-negated one ("expected to play" in "not expected to
 * play") belongs to it and is ignored.
 */
function decide(text: string, patterns: Pattern[]): DemoStatus | null | "negated" | "conflicting" {
  const matches = scan(text, patterns);
  const negatedSpans = matches.filter((m) => m.negated);
  const found = new Map<string, DemoStatus>();
  for (const m of matches) {
    if (!m.negated) {
      if (negatedSpans.some((n) => m.start >= n.start && m.end <= n.end)) continue;
      if (NEGATION_BEFORE.test(text.slice(Math.max(0, m.start - 40), m.start))) return "negated";
    }
    found.set(m.status.key, m.status);
  }
  if (found.size === 0) return null;
  if (found.size > 1) return "conflicting";
  return [...found.values()][0];
}

/** Why a text did or did not yield a status. Audit only; the rules are statusFromText's. */
export type StatusTextReason = "ok" | "no_text" | "no_status" | "in_game" | "negated" | "conflicting";

/** statusFromText with its reason. statusFromText is exactly explainStatusFromText(text).status. */
export function explainStatusFromText(text: string | null | undefined): { status: DemoStatus | null; reason: StatusTextReason } {
  if (!text) return { status: null, reason: "no_text" };
  const t = text.replace(/\s+/g, " ");
  if (IN_GAME.test(t)) return { status: null, reason: "in_game" };
  const game = decide(t, GAME_PATTERNS);
  if (game === "negated" || game === "conflicting") return { status: null, reason: game };
  if (game) return { status: game, reason: "ok" };
  const practice = decide(t, PRACTICE_PATTERNS);
  if (practice === "negated" || practice === "conflicting") return { status: null, reason: practice };
  return practice ? { status: practice, reason: "ok" } : { status: null, reason: "no_status" };
}

/** Status from post text, or null when none, more than one, a negated or an in-game status is stated. */
export function statusFromText(text: string | null | undefined): DemoStatus | null {
  return explainStatusFromText(text).status;
}
