/**
 * Status word for one replay-demo row.
 *
 * ESPN injury-list rows carry a structured designation. X posts and RSS items
 * do not: their status is read from the post text here, at export time, so the
 * snapshot keeps only our status word and never the text itself.
 *
 * Conservative on purpose. A text yields a status only when it matches exactly
 * one game status (or, with no game status, exactly one practice status). Two
 * different game statuses in one text ("questionable … ruled out") yield null
 * and the row is left out: a wrong answer to "is he playing" is worse than none.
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

const NEG = String.raw`(?:not|n't|never|unlikely to|no longer)\s+(?:\w+\s+){0,2}`;

// Game statuses. Order does not matter: more than one distinct match → null.
const GAME_PATTERNS: Array<[RegExp, DemoStatus]> = [
  [/\bruled out\b/i, STATUS.out],
  [/\b(?:will not|won't|wont|is not going to|isn't going to)\s+play\b/i, STATUS.out],
  [/\bnot (?:expected|going|set) to play\b/i, STATUS.out],
  [/\b(?:is|been|listed|declared|downgraded to|downgraded him to)\s+out\b(?!\s+(?:of|for practice|with|there|here))/i, STATUS.out],
  [/\binactive\b/i, STATUS.out],
  [/\bdoubtful\b/i, STATUS.doubtful],
  [/\bquestionable\b/i, STATUS.questionable],
  [/\bgame[- ]time decision\b/i, STATUS.gtd],
  [/\b(?:placed|placing|place|put|going|moved|landed|lands|heading|headed)\s+(?:\w+\s+){0,2}(?:on|to)\s+(?:injured reserve|IR)\b/i, STATUS.ir],
  [/\bactivated\s+(?:\w+\s+){0,2}(?:from|off)\s+(?:injured reserve|IR|the PUP|PUP)\b/i, STATUS.activated],
  [/\bdesignated (?:\w+\s+){0,2}(?:to|for) return\b/i, STATUS.activated],
  [/\b(?:expected|set|cleared|good|going) to play\b/i, STATUS.expected],
  [/\bwill play\b/i, STATUS.expected],
  [/\bno injury designation\b/i, STATUS.expected],
];

const PRACTICE_PATTERNS: Array<[RegExp, DemoStatus]> = [
  [/\bdid not practice\b|\bdidn't practice\b|\bDNP\b/, STATUS.dnp],
  [/\blimited\s+(?:in\s+)?(?:practice|participant|participation)\b|\bwas limited\b/i, STATUS.limited],
  [/\bfull(?:y)?\s+(?:participant|participation|practice)\b|\bpracticed fully\b/i, STATUS.full],
];

/** A positive-status phrase preceded by a negation does not count as that status. */
const NEGATABLE = new Set(["expected", "activated"]);

function matchOne(text: string, patterns: Array<[RegExp, DemoStatus]>): DemoStatus | null | "ambiguous" {
  const found = new Map<string, DemoStatus>();
  for (const [re, status] of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    if (NEGATABLE.has(status.key)) {
      const before = text.slice(Math.max(0, m.index - 40), m.index + m[0].length);
      if (new RegExp(`${NEG}${m[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(before)) continue;
    }
    found.set(status.key, status);
  }
  if (found.size === 0) return null;
  if (found.size > 1) return "ambiguous";
  return [...found.values()][0];
}

/** Status from post text, or null when none or more than one is stated. */
export function statusFromText(text: string | null | undefined): DemoStatus | null {
  if (!text) return null;
  const t = text.replace(/\s+/g, " ");
  const game = matchOne(t, GAME_PATTERNS);
  if (game === "ambiguous") return null;
  if (game) return game;
  const practice = matchOne(t, PRACTICE_PATTERNS);
  return practice === "ambiguous" ? null : practice;
}
