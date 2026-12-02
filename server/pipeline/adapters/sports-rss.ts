/**
 * Edge Setter — Sports RSS Adapter
 *
 * Polls high-signal sports RSS feeds that work without authentication.
 * These complement the X adapter and fill the gap while X API access is limited.
 *
 * Sources:
 *   - ProFootballTalk (NFL news, injuries, transactions)
 *   - Rotowire (injury reports, lineup news)
 *   - ESPN NFL/CFB RSS
 *   - NFL team official sites
 *   - Beat writers (Kansas City Star, Philadelphia Inquirer)
 *
 * Removed 2026-12-01 after a probe from Render's IP, no verifiable RSS replacement:
 *   - nfl_official (feedburner → JS redirect) and nfl_official_news (nfl.com
 *     homepage): nfl.com publishes no RSS.
 *   - dmn_cowboys, sfchronicle_49ers: 404 on Render; every other path sits
 *     behind a JavaScript "Client Challenge" page.
 *   - buffalo_news_bills: 429 to every non-browser User-Agent tried.
 * Per-feed health is logged every poll (see sports-rss-health.ts).
 */

import { insertRawEvent, getRawEvents, loadRssSeenHashes, insertRssSeenHash, purgeOldRssSeenHashes, getTeamRoster, getTeamStaff, setPlayerCandidate } from "../store";
import { matchRosterPlayer } from "../roster-matcher";
import { ensureRssSeenItemsSeeded, hasRssSeenItem, recordRssSeenItem, rssGuidKey, rssLegacyKey } from "../rss-seen-items";
import { createHash } from "crypto";
import { FeedHealthTracker, formatFeedHealthLine, type FeedPollResult } from "./sports-rss-health";

const SPORTS_RSS_FEEDS = [
  // ── NFL ────────────────────────────────────────────────────────────────────
  {
    // profootballtalk.com/feed/ redirects to an HTML section page; the .rss
    // sibling of the section's own <link rel="alternate"> Atom URL is RSS 2.0
    // (the Atom one has no <item>s for parseRSS).
    url: "https://www.nbcsports.com/nfl/profootballtalk.rss",
    label: "profootballtalk",
    league: "NFL" as const,
    sourceName: "Pro Football Talk",
    tier: "tier2",
    confidenceBonus: 5,
  },
  {
    url: "https://www.rotowire.com/rss/news.php?sport=NFL",
    label: "rotowire_nfl",
    league: "NFL" as const,
    sourceName: "Rotowire NFL",
    tier: "tier2",
    confidenceBonus: 8, // Rotowire is structured injury/lineup data
  },
  {
    url: "https://www.rotowire.com/rss/news.php?sport=CFB",
    label: "rotowire_cfb",
    league: "CFB" as const,
    sourceName: "Rotowire CFB",
    tier: "tier2",
    confidenceBonus: 8,
  },
  {
    url: "https://www.espn.com/espn/rss/nfl/news",
    label: "espn_nfl_rss",
    league: "NFL" as const,
    sourceName: "ESPN NFL",
    tier: "tier2",
    confidenceBonus: 8,
  },
  {
    url: "https://www.espn.com/espn/rss/ncf/news",
    label: "espn_cfb_rss",
    league: "CFB" as const,
    sourceName: "ESPN CFB",
    tier: "tier2",
    confidenceBonus: 8,
  },
  // ── CFB specific ───────────────────────────────────────────────────────────
  {
    url: "https://www.on3.com/transfer-portal/wire/football/",
    label: "on3_transfer_portal",
    league: "CFB" as const,
    sourceName: "On3 Transfer Portal",
    tier: "tier2",
    confidenceBonus: 10,
  },
  {
    url: "https://247sports.com/college/football/recruiting/",
    label: "247_cfb_recruiting",
    league: "CFB" as const,
    sourceName: "247Sports Recruiting",
    tier: "tier2",
    confidenceBonus: 8,
  },
  { url: "https://www.chiefs.com/rss/news", label: "chiefs_official", league: "NFL" as const, sourceName: "Kansas City Chiefs Official", tier: "tier1", confidenceBonus: 12, team: "KC" },
  { url: "https://www.philadelphiaeagles.com/rss/news", label: "eagles_official", league: "NFL" as const, sourceName: "Philadelphia Eagles Official", tier: "tier1", confidenceBonus: 12, team: "PHI" },
  { url: "https://www.buffalobills.com/rss/news", label: "bills_official", league: "NFL" as const, sourceName: "Buffalo Bills Official", tier: "tier1", confidenceBonus: 12, team: "BUF" },
  { url: "https://www.baltimoreravens.com/rss/news", label: "ravens_official", league: "NFL" as const, sourceName: "Baltimore Ravens Official", tier: "tier1", confidenceBonus: 12, team: "BAL" },
  { url: "https://www.dallascowboys.com/rss/news", label: "cowboys_official", league: "NFL" as const, sourceName: "Dallas Cowboys Official", tier: "tier1", confidenceBonus: 12, team: "DAL" },
  { url: "https://www.49ers.com/rss/news", label: "49ers_official", league: "NFL" as const, sourceName: "San Francisco 49ers Official", tier: "tier1", confidenceBonus: 12, team: "SF" },
  { url: "https://www.miamidolphins.com/rss/news", label: "dolphins_official", league: "NFL" as const, sourceName: "Miami Dolphins Official", tier: "tier1", confidenceBonus: 12, team: "MIA" },
  { url: "https://www.denverbroncos.com/rss/news", label: "broncos_official", league: "NFL" as const, sourceName: "Denver Broncos Official", tier: "tier1", confidenceBonus: 12, team: "DEN" },
  { url: "https://www.seahawks.com/rss/news", label: "seahawks_official", league: "NFL" as const, sourceName: "Seattle Seahawks Official", tier: "tier1", confidenceBonus: 12, team: "SEA" },
  { url: "https://www.detroitlions.com/rss/news", label: "lions_official", league: "NFL" as const, sourceName: "Detroit Lions Official", tier: "tier1", confidenceBonus: 12, team: "DET" },
  { url: "https://www.packers.com/rss/news", label: "packers_official", league: "NFL" as const, sourceName: "Green Bay Packers Official", tier: "tier1", confidenceBonus: 12, team: "GB" },
  // ── NFL Beat Writers ────────────────────────────────────────────────────────
  {
    // Chiefs section feed, from the <link rel="alternate"> on
    // kansascity.com/sports/nfl/kansas-city-chiefs/ (old /sports/nfl/rss is 404).
    url: "https://feeds.mcclatchy.com/kansascity/sections/sports/nfl/kansas-city-chiefs/stories",
    label: "kc_star_nfl",
    league: "NFL" as const,
    sourceName: "Kansas City Star NFL",
    tier: "tier2",
    confidenceBonus: 7,
    team: "KC",
  },
  {
    // Arc outbound feed; the category is "eagles", not "sports/eagles" (that one
    // is a valid but permanently empty channel).
    url: "https://www.inquirer.com/arc/outboundfeeds/rss/category/eagles/?outputType=xml",
    label: "inquirer_eagles",
    league: "NFL" as const,
    sourceName: "Philadelphia Inquirer Eagles",
    tier: "tier2",
    confidenceBonus: 7,
    team: "PHI",
  },
];

// ─── LockedOn podcast RSS feeds ───────────────────────────────────────────────
// One per team — episode titles contain practice reports, injury updates
// These are the local beat reporters EdgeSetter needs

// LockedOn podcast feeds removed — episode titles are not beat intel.
// Requires YouTube transcript API for usable content. Not wired.
const LOCKEDON_NFL_FEEDS: { team: string; url: string; label: string }[] = [];

const LOCKEDON_CFB_FEEDS: { team: string; url: string; label: string }[] = [
];

// ─── Signal classification ────────────────────────────────────────────────────

const ELIGIBILITY_PATTERNS = [/\beligib(?:le|ility)\b/i, /\bwaiver\b/i, /\breinstate/i, /\bcleared\s+to\s+play\b/i, /\bgranted\s+eligibility\b/i];
// NFL-only fix; other leagues pending census. Every league except NFL (today: CFB,
// mid firing/hiring season) keeps these exact legacy patterns on headline +
// description, so "Florida moves on from Billy Napier" with "head coach" in the
// description is still a coaching_change there.
const LEGACY_COACHING_PATTERNS = [/\bhired\s+as\b/i, /\bcoaching\s+change\b/i, /\bfired\b/i, /\bhead\s+coach\b/i];
// NFL: coaching patterns run on the HEADLINE ONLY (see classifyText). They used to be
// bare /head coach/ and /fired/ over headline+description, and because coaching
// is checked before injury, any coach quote, mailbag or notebook that mentioned
// "head coach Dan Campbell" anywhere filed as coaching_change — including
// "Campbell: Hutchinson out for season with knee injury".
// A coaching change now needs a hire verb near "head coach", or an exit verb near
// a coaching or GM title. "dismiss" and "resign" have common non-exit senses
// ("dismisses talk of a rift", "resigned to playing without Rodgers"), so they
// only count in their exit shapes: "resigns as …", "dismiss head coach X",
// "was dismissed as/after …".
const COACH_TITLE = String.raw`(?:(?:interim|acting|assistant|associate)\s+)?(?:head\s+coach|coach(?:ing\s+staff)?|(?:offensive|defensive|special\s+teams)\s+coordinator|coordinator|general\s+manager|GM)`;
const COACH_TITLE_RE = new RegExp(String.raw`\b${COACH_TITLE}\b`, "i");
// Exit verbs safe in either order around a title.
const EXIT_VERB = String.raw`(?:fire[sd]?|firing|part(?:s|ed|ing)?\s+ways\s+with|steps?\s+down|stepped\s+down|stepping\s+down)`;
const COACHING_PATTERNS = [
  // "Raiders hire X as head coach", "X named interim head coach", "promoted to head coach"
  new RegExp(String.raw`\b(?:hire[sd]?|hiring|name[sd]?|naming|appoint(?:s|ed|ing)?|promote[sd]?|promoting)\b(?:\s+[\w.'’-]+){0,5}?\s+(?:to\s+|as\s+)?(?:(?:the|its|their)\s+)?(?:new\s+)?(?:(?:interim|acting)\s+)?head\s+coach\b`, "i"),
  /\bhired\s+as\b/i,
  /\bcoaching\s+change\b/i,
  // "Bears fire head coach X", "Saints part ways with offensive coordinator", "X resigns as head coach"
  new RegExp(String.raw`\b(?:${EXIT_VERB}|resign(?:s|ed|ing)?\s+as)\b(?:\s+[\w.'’-]+){0,4}?\s+(?:as\s+)?${COACH_TITLE}\b`, "i"),
  // "Lions dismiss defensive coordinator X": the title is the direct object
  new RegExp(String.raw`\bdismiss(?:es|ed|ing)?\s+(?:(?:the|its|their)\s+)?${COACH_TITLE}\b`, "i"),
  // "Head coach X fired after 3-9 start", "GM steps down" (no dismiss/resign here)
  new RegExp(String.raw`\b${COACH_TITLE}\b[^.!?:]{0,60}?\b${EXIT_VERB}\b`, "i"),
];
// Passive dismissal: "Coordinator X was dismissed after …". Needs a title in the
// headline too, so "WR was dismissed after arrest" isn't a coaching change.
const PASSIVE_DISMISSED = /\b(?:was|were|is|been|gets|got|being)\s+dismissed\s+(?:as|after)\b/i;
// No title in the headline: "Raiders fire Pete Carroll". The headline must have the
// exit verb aimed at a capitalized name, and the description must tie THAT name to a
// coach/GM title within 3 words ("head coach Pete Carroll", "Pete Carroll, the
// Raiders' head coach"). A title elsewhere in the description doesn't count, so
// "Mahomes fires Kelce a touchdown pass" or "Rams part ways with Cooper Kupp" stay
// out. The description only corroborates; it never triggers on its own.
const NAME = String.raw`([A-Z][a-z'’.-]+(?:\s+[A-Z][a-z'’.-]+){0,2})`;
const NAMED_EXIT = [
  new RegExp(String.raw`\b(?:[Ff]ire[sd]?|[Pp]art(?:s|ed)?\s+ways\s+with)\s+${NAME}`),
  new RegExp(String.raw`${NAME}\s+(?:steps|stepped)\s+down\b`),
];
// Title-first: directly adjacent, no words between ("head coach Pete Carroll").
// Name-first: comma-bound, at most "the" plus 2 words before the title ("Pete
// Carroll, the Raiders' head coach"); "Aaron Rodgers, who played for coach X" fails.
function descriptionTiesTitle(name: string, description: string): boolean {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(String.raw`\b${COACH_TITLE}\s+${n}\b|\b${n},\s+(?:the\s+)?(?:[\w.'’-]+\s+){0,2}${COACH_TITLE}\b`, "i").test(description);
}
// Never a coaching change: pep talk, criticism, and mailbag/notebook/newsletter or
// question headlines (speculation about a change, not a change).
const COACHING_REJECTIONS = [
  /\bfire[sd]?\s+up\b/i,
  /\bunder\s+fire\b/i,
  /\bfire[sd]?\s+back\b/i,
  /\b(?:mail\s?bag|mailbox|newsletter|notebook)\b/i,
  /\?\s*["'”’)\]]*\s*$/,
];
function isCoachingHeadline(headline: string, description: string): boolean {
  if (COACHING_REJECTIONS.some(p => p.test(headline))) return false;
  if (COACHING_PATTERNS.some(p => p.test(headline))) return true;
  if (PASSIVE_DISMISSED.test(headline) && COACH_TITLE_RE.test(headline)) return true;
  return NAMED_EXIT.some(p => { const m = p.exec(headline); return !!m && descriptionTiesTitle(m[1], description); });
}
const INJURY_PATTERNS     = [/\binjur(?:ed|y)\b/i, /\btorn\s+(?:acl|mcl|achilles)\b/i, /\bout\s+(?:for\s+)?(?:season|year|game)\b/i, /\bdoubtful\b/i, /\bquestionable\b/i, /\bIR\b/, /\bIL-/i];
// NFL only (other leagues pending census): status and practice-report shapes the
// patterns above miss, e.g. "Shough out indefinitely due to separated shoulder",
// "Tyler Shough: Could be done for season", "Kyren Williams: Remains limited".
// These run on the HEADLINE ONLY; the legacy patterns above keep headline +
// description. Each needs an injury-report context word, so bare "limited",
// "full" or "ready" never match ("limited edition jersey", "full 7-round mock").
const DAY = String.raw`(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)`;
const NFL_AVAILABILITY_PATTERNS = [
  /\bout\s+indefinitely\b/i,
  /\bout\s+for\s+the\s+(?:rest\s+of\s+the\s+)?season\b/i,
  // "limited in practice", "limited Wednesday", "logs limited session"; never bare "limited"
  new RegExp(String.raw`\blimited\s+(?:(?:in|at|during)\s+(?:(?:${DAY}|walkthrough|the|team|individual)(?:'s)?\s+)?practice|practice|participant|participation|session|${DAY})\b`, "i"),
  // "after full practice", "practiced in full"; not "full practice squad/schedule"
  /\bfull\s+(?:practice|participant|participation)\b(?!\s+(?:squad|schedule|facility|field|dates?|times?)\b)/i,
  /\bpractic(?:ed|es|ing)\s+(?:in\s+full|fully)\b/i,
  /\bfully\s+participat(?:ed|es|ing)\b/i,
];
// "Done for (the) season": also said of eliminated teams ("Jets done for the season
// after loss"), so it's rejected when the words right before it are only team
// words or a "playoff hopes"/"season" subject.
const DONE_FOR_SEASON = /\b(?:done|finished)\s+for\s+(?:the\s+)?(?:rest\s+of\s+the\s+)?(?:season|year)\b/i;
function isPlayerDoneForSeason(headline: string): boolean {
  const m = DONE_FOR_SEASON.exec(headline);
  if (!m) return false;
  const before = headline.slice(0, m.index)
    .replace(/(?:\b(?:are|is|could|may|might|likely|probably|officially|be|now|all\s+but)\s*)+$/i, "")
    .trim();
  if (/\b(?:playoff|hopes|season|year|chances|odds)\W*$/i.test(before)) return false;
  const tokens = (before.split(/[:;,.!?—–-]/).filter(seg => seg.trim()).pop() ?? "").replace(/['’]s?\b/g, "").trim().split(/\s+/).filter(Boolean);
  return !(tokens.length > 0 && tokens.every(t => TEAM_NAME_WORDS.has(t) || /^the$/i.test(t)));
}
// Rotowire-style "First Last: <status>" player headlines. These shapes are too
// loose without a player label: "Rams' run game remains limited", "Bills ready
// for Sunday's showdown". A label made only of team words ("Kansas City:") is
// rejected.
const PLAYER_LABEL = /^([A-Z][\w.'’-]+(?:\s+[A-Z][\w.'’-]+){1,3}):\s+(.*)$/;
const PLAYER_STATUS_PATTERNS = [
  // "Kyren Williams: Remains limited", "X: Limited again Wednesday"; not "X: Limited to 12 snaps"
  /^(?:(?:remains?|remained|was|is|still|listed\s+as|logs?|logged)\s+)?limited\b(?!\s+(?:to|edition|role|snaps|reps|work(?:load)?|playing\s+time|action|opportunities|touches|usage|series|number|run)\b)/i,
  // "Kenneth Walker: Ready for Thursday", "X: On track for Sunday"
  new RegExp(String.raw`^(?:(?:should|will|expects?\s+to|expected\s+to)\s+be\s+|is\s+)?(?:ready\s+(?:to\s+go\s+)?for|on\s+track\s+(?:to\s+play\s+)?for)\s+${DAY}\b`, "i"),
];
function isPlayerStatusHeadline(headline: string): boolean {
  const m = PLAYER_LABEL.exec(headline);
  if (!m || m[1].split(/\s+/).every(t => TEAM_NAME_WORDS.has(t))) return false;
  return PLAYER_STATUS_PATTERNS.some(p => p.test(m[2]));
}
// NFL only: a negated injury mention ("struggles 'not injury-related at all'",
// "no injury", "injury-free") is masked out before any injury pattern runs.
const INJURY_NEGATIONS = /\bnot\s+(?:an?\s+)?injury[\s-]?related\b|\bnon[\s-]?injury(?:[\s-]related)?\b|\bnot\s+(?:an?\s+|due\s+to\s+(?:an?\s+)?)?injur(?:y|ed)\b|\bno\s+injur(?:y|ies)\b|\binjury[\s-]free\b/gi;
function maskInjuryNegations(s: string): string { return s.replace(INJURY_NEGATIONS, " "); }
function isNflInjury(headline: string, description: string): boolean {
  const h = maskInjuryNegations(headline);
  if (INJURY_PATTERNS.some(p => p.test(h))) return true;
  if (NFL_AVAILABILITY_PATTERNS.some(p => p.test(h)) || isPlayerDoneForSeason(h) || isPlayerStatusHeadline(h)) return true;
  // A headline that explicitly denies an injury isn't overruled by its description.
  if (h !== headline) return false;
  const d = maskInjuryNegations(description);
  return INJURY_PATTERNS.some(p => p.test(d));
}
const TRANSACTION_PATTERNS = [/\btrad(?:ed|e)\b/i, /\bsign(?:ed|s)\b/i, /\breleased\b/i, /\bwaived\b/i, /\bextension\b/i, /\bdrafted\b/i];
const LINEUP_PATTERNS      = [/\bstarting\b/i, /\binactive\b/i, /\bscratched\b/i, /\bgame\s+time\s+decision\b/i, /\bGTD\b/i, /\bdepth\s+chart\b/i];
const TRANSFER_PATTERNS    = [/\btransfer\s+portal\b/i, /\bcommits?\s+to\b/i, /\bdecommit/i];

type EventType = "eligibility_ruling" | "coaching_change" | "transaction" | "injury_update" | "lineup_change";

/**
 * NFL: coaching patterns trigger on the headline only, so a description that
 * merely mentions a coach can't win; the description may only corroborate a title
 * for a title-less headline exit ("Raiders fire Pete Carroll"). Other leagues use
 * LEGACY_COACHING_PATTERNS on headline + description (NFL-only fix; other leagues
 * pending census). NFL injury: legacy patterns on headline + description, the
 * availability patterns on the headline only, negated mentions masked first (see
 * isNflInjury). Every other class runs on headline + description, as before.
 */
export function classifyText(league: string, headline: string, description: string, tierBonus: number): { eventType: EventType; confidence: number; signalType: string } | null {
  const text = `${headline} ${description}`;
  const coaching = league === "NFL"
    ? isCoachingHeadline(headline, description)
    : LEGACY_COACHING_PATTERNS.some(p => p.test(text));
  if (ELIGIBILITY_PATTERNS.some(p => p.test(text))) return { eventType: "eligibility_ruling", confidence: Math.min(95, 88 + tierBonus), signalType: "eligibility_ruling" };
  if (coaching)                                     return { eventType: "coaching_change",    confidence: Math.min(95, 82 + tierBonus), signalType: "coaching_change" };
  const injury = league === "NFL"
    ? isNflInjury(headline, description)
    : INJURY_PATTERNS.some(p => p.test(text));
  if (injury)                                       return { eventType: "injury_update",      confidence: Math.min(92, 74 + tierBonus), signalType: "injury_update" };
  if (LINEUP_PATTERNS.some(p => p.test(text)))      return { eventType: "lineup_change",      confidence: Math.min(90, 70 + tierBonus), signalType: "lineup_change" };
  if (TRANSACTION_PATTERNS.some(p => p.test(text))) return { eventType: "transaction",        confidence: Math.min(90, 72 + tierBonus), signalType: "transaction" };
  if (TRANSFER_PATTERNS.some(p => p.test(text)))    return { eventType: "transaction",        confidence: Math.min(88, 76 + tierBonus), signalType: "transfer_portal" };
  return null; // no signal pattern matched
}

// Team/section labels are often two title-case words before a colon ("Denver
// Broncos: …", "Ohio State: …"), which pattern 5 below would otherwise capture as
// a player. A candidate is treated as a team ONLY when EVERY token is a known team
// word — so real surnames that happen to be team words ("Darnell Washington",
// "Ron Rivera") survive, since their other token is not a team word.
const TEAM_NAME_WORDS = new Set<string>([
  // NFL nicknames
  "Cardinals", "Falcons", "Ravens", "Bills", "Panthers", "Bears", "Bengals",
  "Browns", "Cowboys", "Broncos", "Lions", "Packers", "Texans", "Colts",
  "Jaguars", "Chiefs", "Raiders", "Chargers", "Rams", "Dolphins", "Vikings",
  "Patriots", "Saints", "Giants", "Jets", "Eagles", "Steelers", "Seahawks",
  "Titans", "Commanders", "Buccaneers",
  // NFL city / place words
  "Arizona", "Atlanta", "Baltimore", "Buffalo", "Carolina", "Chicago",
  "Cincinnati", "Cleveland", "Dallas", "Denver", "Detroit", "Green", "Bay",
  "Houston", "Indianapolis", "Jacksonville", "Kansas", "City", "Las", "Vegas",
  "Los", "Angeles", "Miami", "Minnesota", "New", "England", "Orleans", "York",
  "Philadelphia", "Pittsburgh", "San", "Francisco", "Seattle", "Tampa",
  "Tennessee", "Washington",
  // CFB schools / places (title-case tokens; mirrors CFB_TEAM_PATTERNS)
  "Alabama", "Georgia", "Ohio", "State", "Michigan", "Texas", "Tech", "Clemson",
  "Notre", "Dame", "Oklahoma", "Penn", "Oregon", "Florida", "Auburn", "Arkansas",
  "Mississippi", "Ole", "Miss",
]);

/** True only when every whitespace-separated token is a known team word — i.e. the
 *  phrase is a team/section label, not a player name. */
function looksLikeTeamName(name: string): boolean {
  const tokens = name.split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every(t => TEAM_NAME_WORDS.has(t));
}

export function extractPlayer(title: string): string | null {
  // Strip "Report:" / "Sources:" / "Breaking:" / "Update:" prefixes
  const cleaned = title.replace(/^(?:sources?|reports?|breaking|update|developing)\s*:\s*/i, "").trim();

  // Name pattern: 2–3 title-case words, optional generational suffix
  // (keeps the same character class as the original — no external NER)
  const N = "([A-Z][a-z]+(?:\\s+[A-Z][a-z]+){1,2}(?:\\s+(?:Jr\\.?|Sr\\.?|II|III|IV))?)";
  const A = "(?:is|has|will|was|out|injured|traded|signs?|signed|commits?|enters?|granted|cleared|hired|fired|listed|expected|returns?|misses?|miss|questionable|doubtful|probable|inactive|scratched|suspended|placed|activated|agrees?)";

  // 1. Prefix match — existing fast path, now also covers stripped titles.
  //    Case-sensitive: player names are title-case, action words are lowercase.
  //    Using "i" would cause "[A-Z][a-z]+" to capture lowercase action words
  //    ("is", "out") as additional name tokens.
  let m = cleaned.match(new RegExp(`^${N}\\s+${A}`));
  if (m) return m[1];

  // 2. After team possessive: "Chiefs' Rashee Rice" — apostrophe variants
  m = cleaned.match(new RegExp(`[A-Z][A-Za-z]+['’]s?\\s+${N}`));
  if (m) return m[1];

  // 3. After NFL/NBA position abbreviation: "WR Name", "RB Name", "QB Name"
  m = cleaned.match(new RegExp(`\\b(?:WR|RB|QB|TE|CB|LB|OT|DT|DE|SS|FS|OL|DL|DB|OG|PG|SG|SF|PF)\\b\\s+${N}`));
  if (m) return m[1];

  // 4. Headline-start name before parenthetical: "Rashee Rice (knee)"
  //    Anchored to ^ so "Super Bowl Preview (Updated)" at mid-title is skipped
  m = cleaned.match(new RegExp(`^${N}\\s*\\(`));
  if (m) return m[1];

  // 5. Name before a colon / em-dash / hyphen delimiter: "Darius Slayton: Cut loose".
  //    Rotowire's canonical "{Player}: {status}" shape, which patterns 1–4 all miss.
  //    Placed LAST so the prose patterns above win first (pattern 1 also anchors on
  //    ^N but requires a following action verb, so it never competes with a colon).
  //    Guarded against team/section labels that are also two title-case words + colon.
  m = cleaned.match(new RegExp(`^${N}\\s*[:—-]`));
  if (m && !looksLikeTeamName(m[1])) return m[1];

  return null;
}

const CFB_TEAM_PATTERNS: [RegExp, string][] = [
  [/\bAlabama\b/i, "ALA"], [/\bGeorgia\b/i, "UGA"], [/\bOhio\s+State\b/i, "OSU"],
  [/\bMichigan\b/i, "MICH"], [/\bTexas\b(?!\s+Tech)/i, "TEX"], [/\bTexas\s+Tech\b/i, "TTU"],
  [/\bLSU\b/i, "LSU"], [/\bClemson\b/i, "CLEM"], [/\bNotre\s+Dame\b/i, "ND"],
  [/\bOklahoma\b/i, "OU"], [/\bPenn\s+State\b/i, "PSU"], [/\bOregon\b/i, "ORE"],
  [/\bFlorida\b/i, "FLA"], [/\bTennessee\b/i, "TENN"], [/\bUSC\b/i, "USC"],
  [/\bWashington\b/i, "WASH"], [/\bMiami\b/i, "MIA"], [/\bAuburn\b/i, "AUB"],
  [/\bArkansas\b/i, "ARK"], [/\bMississippi\b|\bOle\s+Miss\b/i, "MISS"],
];

function extractTeamFromText(text: string): string | null {
  for (const [pattern, abbr] of CFB_TEAM_PATTERNS) {
    if (pattern.test(text)) return abbr;
  }
  return null;
}

// ─── RSS parsing ──────────────────────────────────────────────────────────────

interface RSSItem { title: string; link: string; description: string; pubDate: string; guid: string; }

/** Exported for tests. */
export function parseRSS(xml: string): RSSItem[] {
  const items: RSSItem[] = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(xml)) !== null) {
    const block = m[1];
    const title       = extractField(block, "title");
    const link        = extractField(block, "link");
    const description = extractField(block, "description");
    const pubDate     = extractField(block, "pubDate");
    const guid        = extractField(block, "guid");
    if (title) items.push({ title, link, description, pubDate, guid });
  }
  return items;
}

function extractField(block: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, "i");
  const m = block.match(re);
  return m ? m[1].trim() : "";
}

function itemHash(label: string, title: string, pubDate: string): string {
  return createHash("sha1").update(`${label}|${title.toLowerCase()}|${pubDate.substring(0, 10)}`).digest("hex").substring(0, 16);
}

// Persistent dedup: loaded from SQLite on first use, written through on every new hash.
// Survives dyno restarts — hashes older than 72h are purged daily.
let _seenHashes: Set<string> | null = null;
let _purgeTimer: ReturnType<typeof setInterval> | null = null;

function getSeenHashes(): Set<string> {
  if (!_seenHashes) {
    _seenHashes = loadRssSeenHashes(50_000);
    if (!_purgeTimer) {
      _purgeTimer = setInterval(() => {
        purgeOldRssSeenHashes();
        _seenHashes = loadRssSeenHashes(50_000);
      }, 24 * 60 * 60 * 1000);
      // Don't block process exit on this timer
      _purgeTimer.unref?.();
    }
  }
  return _seenHashes;
}

// Feed health is per process: counters reset on deploy (no DB table by design).
const feedHealth = new FeedHealthTracker();

/** Status, content-type and body for one poll; status null on fetch error/timeout. Never throws. */
async function fetchFeed(url: string, timeoutMs = 8000): Promise<Omit<FeedPollResult, "items">> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "EdgeSetter-NewsMonitor/1.0",
        "Accept": "application/rss+xml, application/xml, text/xml, */*",
      },
    });
    const contentType = res.headers?.get?.("content-type") ?? null;
    // Non-2xx bodies are not parsed; the status alone marks the poll failed.
    const body = res.ok ? await res.text() : null;
    return { status: res.status, contentType, body };
  } catch (err: any) {
    const timedOut = err?.name === "AbortError" || err?.name === "TimeoutError";
    return { status: null, contentType: null, body: null, error: timedOut ? "timeout" : String(err?.message ?? err) };
  } finally {
    clearTimeout(timer);
  }
}

/** One health line per feed per poll; ERROR from the 3rd consecutive failure on. */
function logFeedHealth(label: string, result: FeedPollResult): void {
  const verdict = feedHealth.record(label, result);
  const line = formatFeedHealthLine(label, result, verdict);
  if (verdict.isError) console.error(line);
  else console.log(line);
}

// ─── Process one feed ─────────────────────────────────────────────────────────

async function processFeed(
  url: string,
  label: string,
  league: "NFL" | "CFB",
  sourceName: string,
  tier: string,
  confidenceBonus: number,
  team: string | null,
  seenPayloadHashes: Set<string>,
): Promise<{ created: number; skipped: number }> {
  const fetched = await fetchFeed(url);
  const items = fetched.body ? parseRSS(fetched.body) : [];
  logFeedHealth(label, { ...fetched, items: items.length });
  if (!fetched.body) return { created: 0, skipped: 0 };

  let created = 0;
  let skipped = 0;

  // Gazetteer is team-scoped: only feeds that own a team match against a roster,
  // and only against THAT team's roster. Loaded once per feed. Empty for feeds
  // with no team (national aggregators) and for leagues without rosters (CFB).
  const teamRoster = team ? getTeamRoster(league, team) : [];
  const teamStaff  = team ? getTeamStaff(league, team) : [];

  for (const item of items) {
    const combined = `${item.title} ${item.description}`;
    const hash = itemHash(label, item.title, item.pubDate);
    const sourceId = `rss_${label}`;
    // Permanent identity: the feed's GUID (else its link) plus the normalized
    // headline (see rss-seen-items.ts). A new headline under the same GUID is a
    // new event; a pubDate rewrite with the same headline is not.
    const guidKey = rssGuidKey(sourceId, item.guid || item.link, item.title);
    const legacyKey = rssLegacyKey(hash);

    const seenHashes = getSeenHashes();
    const seenByGuid = hasRssSeenItem(guidKey);
    if (seenByGuid || seenHashes.has(hash) || seenPayloadHashes.has(hash) || hasRssSeenItem(legacyKey)) {
      // An item first ingested before this change is on record only by its
      // legacy hash. Remember its GUID+headline key too, so a later pubDate
      // rewrite (which changes the legacy hash) is still recognised as the same item.
      if (guidKey && !seenByGuid) recordRssSeenItem(sourceId, [guidKey]);
      skipped++;
      continue;
    }

    const classified = classifyText(league, item.title, item.description, confidenceBonus);
    if (!classified) { skipped++; continue; }

    const player = extractPlayer(item.title);
    const extractedTeam = team ?? extractTeamFromText(combined);

    // Gazetteer match — team-scoped, independent of the regex `player` above.
    // Written to player_candidate so it never overwrites the regex extraction.
    const candidate = teamRoster.length ? matchRosterPlayer(item.title, teamRoster, teamStaff) : null;

    try {
      const raw = insertRawEvent({
        source_id:   sourceId,
        source_type: "rss",
        league,
        game_id:     null,
        team:        extractedTeam,
        player:      player ?? null,
        event_type:  classified.eventType,
        payload: {
          headline:      item.title,
          notes:         item.description?.substring(0, 300) || item.title,
          source_url:    item.link,
          published_at:  item.pubDate,
          confidence:    classified.confidence,
          confirmation:  classified.confidence >= 85 ? "Corroborated" : "Developing",
          verdict:       classified.confidence >= 85 ? "confirmed" : "likely",
          signal_type:   classified.signalType,
          source_types:  ["rss"],
          source_labels: [sourceName],
          source_count:  1,
          sources:       [{ id: `rss_${label}`, name: sourceName, type: "rss" }],
          rss_feed:      label,
          dedup_hash:    hash,
          rss_guid:      item.guid || null,
        },
      });
      if (candidate) setPlayerCandidate(raw.id, candidate.name, candidate.confidence, candidate.espn_id, candidate.jersey);
      recordRssSeenItem(sourceId, [guidKey, legacyKey]);
      insertRssSeenHash(hash);
      seenHashes.add(hash);
      created++;
    } catch (err: any) {
      if (!err.message?.includes("UNIQUE")) console.warn(`[sports-rss] Failed to store "${item.title}": ${err.message}`);
      skipped++;
    }
  }

  return { created, skipped };
}

// ─── Main exports ─────────────────────────────────────────────────────────────

export async function ingestSportsRSSFeeds(): Promise<{ created: number; skipped: number }> {
  // First poll after boot: seed the permanent dedupe from existing rows (chunked, yields).
  await ensureRssSeenItemsSeeded();
  const recentEvents = getRawEvents({ processed: false, limit: 1000 });
  const seenPayloadHashes = new Set<string>(
    recentEvents.map(e => (e.payload as any)?.dedup_hash).filter((h): h is string => !!h)
  );

  const results = await Promise.allSettled([
    ...SPORTS_RSS_FEEDS.map(f =>
      processFeed(f.url, f.label, f.league, f.sourceName, f.tier, f.confidenceBonus, (f as any).team ?? null, seenPayloadHashes)
    ),
  ]);

  let totalCreated = 0;
  let totalSkipped = 0;
  for (const r of results) {
    if (r.status === "fulfilled") { totalCreated += r.value.created; totalSkipped += r.value.skipped; }
  }

  console.log(`[sports-rss] ${totalCreated} RawEvents created, ${totalSkipped} skipped`);
  return { created: totalCreated, skipped: totalSkipped };
}

export async function ingestLockedOnFeeds(): Promise<{ created: number; skipped: number }> {
  // First poll after boot: seed the permanent dedupe from existing rows (chunked, yields).
  await ensureRssSeenItemsSeeded();
  const recentEvents = getRawEvents({ processed: false, limit: 1000 });
  const seenPayloadHashes = new Set<string>(
    recentEvents.map(e => (e.payload as any)?.dedup_hash).filter((h): h is string => !!h)
  );

  const allFeeds = [
    ...LOCKEDON_NFL_FEEDS.map(f => ({ ...f, league: "NFL" as const })),
    ...LOCKEDON_CFB_FEEDS.map(f => ({ ...f, league: "CFB" as const })),
  ];

  const results = await Promise.allSettled(
    allFeeds.map(f =>
      processFeed(f.url, f.label, f.league, `LockedOn ${f.team}`, "tier2", 6, f.team, seenPayloadHashes)
    )
  );

  let totalCreated = 0;
  let totalSkipped = 0;
  let failures = 0;
  for (const r of results) {
    if (r.status === "fulfilled") { totalCreated += r.value.created; totalSkipped += r.value.skipped; }
    else failures++;
  }

  if (failures > 0) console.warn(`[lockedon] ${failures}/${allFeeds.length} feeds failed`);
  console.log(`[lockedon] ${totalCreated} RawEvents created, ${totalSkipped} skipped`);
  return { created: totalCreated, skipped: totalSkipped };
}
