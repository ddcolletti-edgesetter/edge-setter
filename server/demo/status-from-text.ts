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
 *
 * Per player (explainStatusForPlayer, what the demo builder uses): a text that
 * names more than one player gives a player only the status phrase that sits
 * next to that player's name ("49ers Rule Out Mike Evans; Christian Kirk
 * Questionable": Evans Out, Kirk Questionable). No phrase next to the name in
 * such a text → null.
 *
 * Week 14 phrases (opts.extended, on by default; the audit turns it off to
 * count what they add): "listed as limited <day>" / "remains limited" →
 * Limited practice; "set to miss <game>" → Out; "season-ending
 * surgery/injury" / "out for the season" → Out for season; "likely out" /
 * "expected to miss" → Likely out, which is never read as Out (a text that
 * also states Out is conflicting and left out). These phrases are also
 * refused after a hedge ("could", "feared", "avoided", "if" ...): reason
 * "hedged".
 *
 * Activated vs designated to return (opts.designatedReturn, on by default; off
 * gives main's rule before the review fixes, for the audit): Activated only for
 * "activate(d/s) … from/off IR/PUP" and "activated/promoted … to the active
 * roster". "Designated (him) for/to return" opens a practice window; it is not
 * an activation, so it is its own status, Designated to return.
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
  designatedReturn: S("designated_return", "Designated to return"),
  expected: S("expected", "Expected to play"),
  probable: S("probable", "Probable"),
  dnp: S("dnp", "Did not practice"),
  limited: S("limited", "Limited practice"),
  full: S("full", "Full practice"),
  outSeason: S("out_season", "Out for season"),
  likelyOut: S("likely_out", "Likely out"),
} as const;

export interface StatusTextOptions {
  /** Week 14 phrases. Default true. */
  extended?: boolean;
  /**
   * "Designated for/to return" → Designated to return, and "activated/promoted
   * to the active roster" → Activated. Default true. false = main's rule before
   * the review fixes ("designated … return" read as Activated, no active-roster
   * phrase), so the audit can list what changed.
   */
  designatedReturn?: boolean;
}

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
type Pattern = { re: RegExp; status: DemoStatus; negated?: true; hedgeable?: true };
const P = (re: RegExp, status: DemoStatus, negated?: true): Pattern => ({ re, status, negated });
/** An extended phrase: refused after a negation or a hedge. */
const H = (re: RegExp, status: DemoStatus): Pattern => ({ re, status, hedgeable: true });

const DAY = "(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)";

// Game statuses. More than one distinct status in one text → null.
const GAME_PATTERNS: Pattern[] = [
  P(/\b(?:will not|won't|wont|is not going to|isn't going to|not going to)\s+play\b/gi, STATUS.out, true),
  P(/\b(?:not|isn't|is not)\s+(?:expected|set)\s+to\s+play\b/gi, STATUS.out, true),
  P(/\b(?:ruled|rules?) out\b/gi, STATUS.out),
  P(/\b(?:is|been|listed|declared|downgraded to|downgraded him to)\s+out\b(?!\s+(?:of|for practice|with|there|here))/gi, STATUS.out),
  P(/\binactive\b/gi, STATUS.out),
  P(/\bdoubtful\b/gi, STATUS.doubtful),
  P(/\bquestionable\b/gi, STATUS.questionable),
  P(/\bgame[- ]time decision\b/gi, STATUS.gtd),
  P(/\b(?:placed|placing|place|put|going|moved|landed|lands|heading|headed)\s+(?:\w+\s+){0,2}(?:on|to)\s+(?:injured reserve|IR)\b/gi, STATUS.ir),
  // "activated/activates/activate [WR Mike Evans] from IR": the name can sit inside the phrase.
  P(/\bactivat(?:ed|es?)\s+(?:[\w.'-]+\s+){0,4}(?:from|off)\s+(?:the\s+)?(?:injured reserve|reserve\/injured|IR|PUP)\b/gi, STATUS.activated),
  P(/\b(?:expected|set|cleared|good|going) to play\b/gi, STATUS.expected),
  P(/\bwill play\b/gi, STATUS.expected),
  P(/\bno injury designation\b/gi, STATUS.expected),
];

const PRACTICE_PATTERNS: Pattern[] = [
  P(/\b(?:did not|didn't|does not|doesn't) practice\b|\bDNP\b/g, STATUS.dnp, true),
  P(/\blimited\s+(?:in\s+)?(?:practice|participant|participation)\b|\bwas limited\b/gi, STATUS.limited),
  P(/\bfull(?:y)?\s+(?:participant|participation|practice)\b|\bpracticed fully\b/gi, STATUS.full),
];

/** "Designated (him) for/to return": its own status. */
const DESIGNATED_RETURN_RE = /\bdesignated (?:\w+\s+){0,2}(?:to|for) return\b/gi;
/** "activated [WR Mike Evans] to the active roster", "promoted … to the active roster". */
const ACTIVE_ROSTER_RE = /\b(?:activat(?:ed|es?)|promot(?:ed|es?))\s+(?:[\w.'’-]+\s+){0,4}to\s+(?:the|their|its|his)\s+active roster\b/gi;
const DESIGNATED_PATTERNS: Pattern[] = [P(DESIGNATED_RETURN_RE, STATUS.designatedReturn), P(ACTIVE_ROSTER_RE, STATUS.activated)];
/** Main's rule before the review fixes: "designated … return" was Activated. */
const DESIGNATED_PATTERNS_OLD: Pattern[] = [P(DESIGNATED_RETURN_RE, STATUS.activated)];

/** Week 14 game phrases. */
const EXTENDED_GAME_PATTERNS: Pattern[] = [
  // "set to miss Sunday's game", "set to miss Week 15", "set to miss the Bears game", "set to miss Sunday against ..."
  // Not "set to miss practice/meetings/time" and not "the rest of the season" (no game named).
  H(new RegExp(`\\bset to miss\\s+(?!practice\\b|meetings?\\b|time\\b|(?:the\\s+)?(?:rest|remainder)\\b)(?:${DAY}(?:'s|’s)?\\b|(?:this|next)\\s+week(?:'s|’s)?\\b|week\\s+\\d+\\b|(?:[\\w.'’-]+\\s+){0,3}(?:game|matchup|contest)\\b|(?:[\\w.'’-]+\\s+){0,2}(?:against|vs\\.?|at)\\s)`, "gi"), STATUS.out),
  H(/\bseason[- ]ending\s+(?:[\w-]+\s+){0,2}(?:surgery|injury)\b/gi, STATUS.outSeason),
  H(/\bout for the season\b/gi, STATUS.outSeason),
  H(/\blikely out\b/gi, STATUS.likelyOut),
  H(/\bexpected to miss\b(?!\s+(?:practice|meetings?)\b)/gi, STATUS.likelyOut),
];

/** Week 14 practice phrases. */
const EXTENDED_PRACTICE_PATTERNS: Pattern[] = [
  H(new RegExp(`\\blisted as limited\\s+(?:on\\s+)?${DAY}\\b`, "gi"), STATUS.limited),
  // Not "his role remains limited", "snaps remain limited", "remains limited to special teams".
  H(/(?<!\b(?:role|roles|snaps|reps|usage|workload|time|count|involvement|action|opportunities)\s)\bremain(?:s|ed)? limited\b(?!\s+to\b)/gi, STATUS.limited),
];

const gamePatterns = (o?: StatusTextOptions) => [
  ...GAME_PATTERNS,
  ...(o?.designatedReturn === false ? DESIGNATED_PATTERNS_OLD : DESIGNATED_PATTERNS),
  ...(o?.extended === false ? [] : EXTENDED_GAME_PATTERNS),
];
const practicePatterns = (o?: StatusTextOptions) => (o?.extended === false ? PRACTICE_PATTERNS : [...PRACTICE_PATTERNS, ...EXTENDED_PRACTICE_PATTERNS]);

/** A negation within the few words before a phrase: "has not been ", "no longer ", "won't be ". */
const NEGATION_BEFORE = /\b(?:not|never|no longer|isn't|wasn't|aren't|won't|wont|hasn't|haven't|didn't|doesn't|unlikely to|without)\b(?:\s+\w+){0,3}\s*$/i;

/** A hedge within the few words before an extended phrase: "could be", "what is feared to be a", "avoided a". */
const HEDGE_BEFORE = /\b(?:avoid(?:s|ed)?|dodg(?:e|es|ed)|escap(?:e|es|ed)|fear(?:s|ed)?|possibl[ey]|potential(?:ly)?|could|may|might|would|if|whether|believed|appears?|perhaps|maybe|unclear|reportedly)\b(?:\s+[\w'’-]+){0,4}\s*$/i;

/** In-game designations ("questionable to return") are about a game already being played. */
const IN_GAME = /\b(?:questionable|doubtful|probable|out)\s+to return\b|\b(?:will not|won't|wont|did not|didn't|not) return\b|\b(?:rest|remainder) of the (?:game|contest)\b/i;

type Match = { status: DemoStatus; start: number; end: number; negated: boolean; hedgeable: boolean };

function scan(text: string, patterns: Pattern[]): Match[] {
  const out: Match[] = [];
  for (const p of patterns) {
    for (const m of text.matchAll(p.re)) {
      const start = m.index ?? 0;
      out.push({ status: p.status, start, end: start + m[0].length, negated: p.negated === true, hedgeable: p.hedgeable === true });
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
type Decision = DemoStatus | null | "negated" | "conflicting" | "hedged";

/** A decision, and for a status the earliest phrase that gave it (audit: --status-map). */
type Decided = { decision: Decision; match: Match | null };

function decide(text: string, patterns: Pattern[]): Decided {
  return decideMatches(text, scan(text, patterns));
}

function decideMatches(text: string, matches: Match[]): Decided {
  const negatedSpans = matches.filter((m) => m.negated);
  const found = new Map<string, DemoStatus>();
  const firstMatch = new Map<string, Match>();
  for (const m of matches) {
    if (!m.negated) {
      if (negatedSpans.some((n) => m.start >= n.start && m.end <= n.end)) continue;
      const before = text.slice(Math.max(0, m.start - 40), m.start);
      if (NEGATION_BEFORE.test(before)) return { decision: "negated", match: null };
      if (m.hedgeable && HEDGE_BEFORE.test(before)) return { decision: "hedged", match: null };
    }
    found.set(m.status.key, m.status);
    const prev = firstMatch.get(m.status.key);
    if (!prev || m.start < prev.start) firstMatch.set(m.status.key, m);
  }
  // "ruled out for the season", "is out for the season": the Out phrase is part of Out for season.
  // Only Out folds in; IR, Likely out or any other status with it is still conflicting.
  if (found.has(STATUS.outSeason.key)) found.delete(STATUS.out.key);
  if (found.size === 0) return { decision: null, match: null };
  if (found.size > 1) return { decision: "conflicting", match: null };
  const status = [...found.values()][0];
  return { decision: status, match: firstMatch.get(status.key) ?? null };
}

/** Why a text did or did not yield a status. Audit only; the rules are statusFromText's. */
export type StatusTextReason = "ok" | "no_text" | "no_status" | "in_game" | "negated" | "hedged" | "conflicting" | "multi_player";

/**
 * A status check's result. phrase: for a status, the words in the text that
 * gave it (whitespace collapsed), e.g. "Designated for Return"; null otherwise.
 */
export interface StatusTextResult {
  status: DemoStatus | null;
  reason: StatusTextReason;
  phrase: string | null;
}

const refused = (reason: StatusTextReason): StatusTextResult => ({ status: null, reason, phrase: null });

function fromDecided(t: string, d: Decided): StatusTextResult | null {
  if (typeof d.decision === "string") return refused(d.decision);
  if (!d.decision) return null;
  return { status: d.decision, reason: "ok", phrase: d.match ? t.slice(d.match.start, d.match.end) : null };
}

/** statusFromText with its reason. statusFromText is exactly explainStatusFromText(text).status. */
export function explainStatusFromText(text: string | null | undefined, opts?: StatusTextOptions): StatusTextResult {
  if (!text) return refused("no_text");
  const t = text.replace(/\s+/g, " ");
  if (IN_GAME.test(t)) return refused("in_game");
  return fromDecided(t, decide(t, gamePatterns(opts)))
    ?? fromDecided(t, decide(t, practicePatterns(opts)))
    ?? refused("no_status");
}

/** Status from post text, or null when none, more than one, a negated or an in-game status is stated. */
export function statusFromText(text: string | null | undefined, opts?: StatusTextOptions): DemoStatus | null {
  return explainStatusFromText(text, opts).status;
}

/* ── per player ─────────────────────────────────────────────────────────── */

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SUFFIX = /^(?:jr|sr|ii|iii|iv|v)\.?$/i;

/** A name as a regex over whole words, any whitespace between its parts. */
function nameRe(name: string): RegExp | null {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  return new RegExp(`(?<![\\w'])${parts.map(escapeRe).join("\\s+")}(?![\\w])`, "gi");
}

type Span = { start: number; end: number };
function spansOf(text: string, re: RegExp | null): Span[] {
  if (!re) return [];
  return [...text.matchAll(re)].map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
}

/** Where the text names this player: full name, else the last name alone (3+ letters). */
function playerSpans(text: string, player: string): Span[] {
  const full = spansOf(text, nameRe(player));
  if (full.length) return full;
  const parts = player.trim().split(/\s+/).filter((w) => !SUFFIX.test(w));
  const last = parts.length >= 2 ? parts[parts.length - 1] : null;
  return last && last.replace(/[^a-z]/gi, "").length >= 3 ? spansOf(text, nameRe(last)) : [];
}

/** Between a status phrase and the name after it: "Rule Out [WR ]Mike Evans", "ruled out: Evans". */
const GAP_BEFORE_NAME = /^[\s:,–—-]*(?:(?:QB|RB|FB|WR|TE|OL|OT|OG|DL|DE|DT|NT|LB|ILB|OLB|EDGE|CB|DB|FS|SS|K|P|LS|rookie|veteran|starting|starter|star)\.?\s+){0,2}$/i;
/** Between the name and a status phrase after it: "Kirk Questionable", "Evans (hamstring) is listed as doubtful". */
const GAP_AFTER_NAME = /^(?:'s?)?\s*(?:\([^()]{0,40}\)\s*)?(?:[,:–—-]\s*)?(?:(?:is|was|has|had|have|been|being|will|be|now|also|officially|again|listed|as|remains|remained|still)\s+){0,4}$/i;

function nextToName(text: string, m: Match, names: Span[]): boolean {
  return names.some((n) =>
    (m.start <= n.start && m.end >= n.end) // the name sits inside the phrase: "placed Evans on IR"
    || (m.end <= n.start && GAP_BEFORE_NAME.test(text.slice(m.end, n.start)))
    || (n.end <= m.start && GAP_AFTER_NAME.test(text.slice(n.end, m.start))));
}

/** "list four questionable", "three others": the text speaks about players it does not name. */
const UNNAMED_GROUP = /\b(?:two|three|four|five|six|seven|eight|nine|ten|\d+|several|multiple)\s+(?:others?|players|starters|more|questionable|doubtful|out|inactives?)\b|\b(?:and|,)\s+others\b/i;

/**
 * Status for one player from a text. When the text names another player (any
 * name in knownNames other than this one) or an unnamed group ("list four
 * questionable"), only a status phrase next to this player's name counts, and
 * none → "multi_player". A text about this player alone reads as
 * explainStatusFromText.
 *
 * knownNames: full player names (rosters, injury lists, other rows' players).
 */
export function explainStatusForPlayer(
  text: string | null | undefined,
  player: string | null | undefined,
  knownNames: Iterable<string> = [],
  opts?: StatusTextOptions,
): StatusTextResult {
  if (!text) return refused("no_text");
  const t = text.replace(/\s+/g, " ");
  if (IN_GAME.test(t)) return refused("in_game");
  const names = player ? playerSpans(t, player) : [];
  const own = (player ?? "").trim().toLowerCase();
  const lower = t.toLowerCase();
  let others = UNNAMED_GROUP.test(t);
  if (!others) {
    for (const k of knownNames) {
      const key = k.trim().toLowerCase();
      if (!key.includes(" ") || key === own || !lower.includes(key)) continue;
      // a known name overlapping this player's own mention is the same person ("Kirk" in "Christian Kirk")
      if (spansOf(t, nameRe(k)).some((s) => !names.some((n) => s.start < n.end && n.start < s.end))) { others = true; break; }
    }
  }
  if (!others) return explainStatusFromText(text, opts);

  const game = scan(t, gamePatterns(opts));
  const practice = scan(t, practicePatterns(opts));
  if (!game.length && !practice.length) return refused("no_status");
  for (const matches of [game, practice]) {
    const near = matches.filter((m) => nextToName(t, m, names));
    if (!near.length) continue;
    const r = fromDecided(t, decideMatches(t, near));
    if (r) return r;
  }
  return refused("multi_player");
}
