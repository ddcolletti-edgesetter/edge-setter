/**
 * Replay demo story cards: one card per player, built from the snapshot's
 * structured fields only.
 *
 * Headline and description come from fixed templates over: player, team,
 * status, prior status, source name, source type, and the posted / seen times.
 * No LLM, no free text, and no third-party headline or post text (the snapshot
 * holds none). The only text taken from a row is our own body-part tag inside
 * its summary ("Out (shoulder)" → "shoulder").
 *
 * Wording rules (tested in server/demo/__tests__/story-cards.test.ts):
 *   - never "Verified", "Strong" or "Corroborated"; one source is never strong
 *   - ESPN injury-list rows are "Seen", never "Posted" or "reported"
 *   - no claim to have had a story first: "earliest report we have" only
 *   - sources are listed by name; nothing says or implies they are independent
 *   - "N sources" counts organizations, not accounts: a reporter's X account and
 *     his employer's story are one. Unknown organization = counted on its own.
 *     All sources from one organization = "Reported".
 *   - a source from the same organization as an earlier source in the run (a
 *     reporter's X account and his employer's story) is "Also reported by",
 *     never "Same status from": it is not a second confirmation. Unknown
 *     organization keeps "Same status from".
 *   - the credit line names only handles the stored text credits in so many
 *     words ("per @x", "via @x" ...): "The post credits @x."
 *   - no prediction or analysis words. The status labels "Likely out" and
 *     "Expected to play" are the only places "likely" / "expected" appear: they
 *     are what the source said, printed as the status.
 *
 * Card shape:
 *   current status  the status of the player's newest row (time order below)
 *   story rows      the unbroken run of rows with that status, back from the newest
 *   primary         the earliest story row: "Who reported it"
 *   also            every other source in the run, its earliest row each
 *   prior           the row just before the run (a different status), if any
 *   timeline        every kept row on the player this week, oldest first
 * Time order: posted time, otherwise the time we saw the row (ESPN, and X/RSS
 * with no stored publish time).
 */
import {
  NFL_TEAM_NAMES,
  demoChipLabel,
  demoSameOrg,
  demoFeedTier,
  demoOrgKey,
  demoSourceTypeLabel,
  type DemoHomeRow,
  type DemoLifecycle,
  type DemoTeam,
} from "./demo-snapshot";

export interface DemoStoryCard {
  /** The player id: one card per player. */
  id: string;
  playerId: string;
  player: string;
  team: DemoTeam;
  status: string;
  statusLabel: string;
  /** Our body-part tag from the primary row's summary, or null. */
  bodyPart: string | null;
  headline: string;
  description: string;
  /** "Official", "N sources", "Reported", or null (ESPN injury list only). */
  chip: string | null;
  lifecycle: DemoLifecycle | null;
  /**
   * Distinct organizations that gave the current status in the current run
   * (demoOrgKey: a source whose organization we do not know counts on its own).
   * The "N sources" chip, the audit's "sources for this status" and the ranking.
   */
  sourceCount: number;
  /** demoFeedTier of the card: 0 strongest … 3 ESPN injury list only. */
  tier: 0 | 1 | 2 | 3;
  /** Time-order instant of the newest row (posted, else seen). */
  latestAt: string;
  primary: DemoHomeRow;
  also: DemoHomeRow[];
  prior: DemoHomeRow | null;
  timeline: DemoHomeRow[];
}

export interface DemoStoryWindow {
  windowStart: string;
  windowEnd: string;
}

/* ── Time ────────────────────────────────────────────────────────────────── */

const TZ = "America/New_York";
const weekdayFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long" });
const shortDateFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric" });
const clockFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });

/** The instant a row sorts by: its posted time, else when we saw it. */
export const storyRowTime = (row: Pick<DemoHomeRow, "postedAt" | "spottedAt">): string => row.postedAt ?? row.spottedAt;

/** "Posted" (X/RSS with a publish time), "Seen" (ESPN injury list), "Spotted" (X/RSS with none). */
export function storyTimeKind(row: Pick<DemoHomeRow, "postedAt" | "kind">): "Posted" | "Seen" | "Spotted" {
  if (row.kind === "espn") return "Seen";
  return row.postedAt ? "Posted" : "Spotted";
}

const ms = (iso: string): number => Date.parse(iso);

/** Oldest first; ties by seen time, then id, so the order never depends on input order. */
export function storyTimeOrder(a: DemoHomeRow, b: DemoHomeRow): number {
  return ms(storyRowTime(a)) - ms(storyRowTime(b)) || ms(a.spottedAt) - ms(b.spottedAt) || a.id.localeCompare(b.id);
}

/**
 * "Tuesday at 11:20 AM ET". The replay window runs Tuesday to Tuesday, so its
 * first and last weekdays happen twice: those also print the date,
 * "Tuesday, Dec 9, at 11:20 AM ET".
 */
export function storyWhen(iso: string, win: DemoStoryWindow): string {
  const d = new Date(ms(iso));
  if (!Number.isFinite(d.getTime())) return "at an unknown time";
  const day = weekdayFmt.format(d);
  const edges = [ms(win.windowStart), ms(win.windowEnd) - 1]
    .filter(Number.isFinite)
    .map((t) => weekdayFmt.format(new Date(t)));
  const withDate = edges.includes(day);
  return `${day}${withDate ? `, ${shortDateFmt.format(d)},` : ""} at ${clockFmt.format(d)} ET`;
}

/* ── Names ───────────────────────────────────────────────────────────────── */

const SUFFIX = /^(?:jr|sr|ii|iii|iv|v)\.?$/i;

/** "Andrew Van Ginkel" → "Van Ginkel"; "Marvin Sample Jr." → "Sample"; one word stays. */
export function storySurname(name: string): string {
  const parts = name.trim().split(/\s+/);
  while (parts.length > 2 && SUFFIX.test(parts[parts.length - 1])) parts.pop();
  if (parts.length > 1 && SUFFIX.test(parts[parts.length - 1])) parts.pop();
  return parts.length > 1 ? parts.slice(1).join(" ") : parts[0] ?? name;
}

const possessive = (s: string): string => (/s$/i.test(s) ? `${s}'` : `${s}'s`);

/** "Minnesota Vikings" → { city: "Minnesota", nickname: "Vikings" }. Unknown code: the code for both. */
export function storyTeamWords(code: string): { city: string; nickname: string } {
  const name = NFL_TEAM_NAMES[code];
  if (!name) return { city: code, nickname: code };
  const words = name.split(" ");
  return { nickname: words[words.length - 1], city: words.slice(0, -1).join(" ") };
}

/** Our body-part tag inside a row's summary: "Out (shoulder)" → "shoulder". */
export function storyBodyPart(row: Pick<DemoHomeRow, "summary" | "statusLabel">): string | null {
  const prefix = `${row.statusLabel} (`;
  if (!row.summary.startsWith(prefix) || !row.summary.endsWith(")")) return null;
  const tag = row.summary.slice(prefix.length, -1).trim();
  return tag || null;
}

/* ── Status display names ─────────────────────────────────────────────── */

/**
 * Display names on demo pages for statuses whose parser label says
 * "practice": a source may be describing a walkthrough. Keyed by the parser's
 * status key; the stored statusLabel, the snapshot and the parser are unchanged.
 */
export const DEMO_STATUS_DISPLAY: Readonly<Record<string, string>> = {
  dnp: "Did not participate",
  full: "Full participant",
  limited: "Limited participant",
};

/** The status name a demo page prints (pill, timeline rows, sentences). */
export function demoStatusDisplay(row: { status: string; statusLabel: string }): string {
  return DEMO_STATUS_DISPLAY[row.status] ?? row.statusLabel;
}

/** A row's summary as printed: "Did not practice (knee)" → "Did not participate (knee)". */
export function demoSummaryDisplay(row: { status: string; statusLabel: string; summary: string }): string {
  const shown = demoStatusDisplay(row);
  if (shown === row.statusLabel || !row.summary.startsWith(row.statusLabel)) return row.summary;
  return shown + row.summary.slice(row.statusLabel.length);
}

/* ── Status wording ──────────────────────────────────────────────────────── */

/**
 * Per status: the headline's verb phrase, and the description's ("…that
 * Minnesota's Van Ginkel <says>"). Unknown keys fall back to the label.
 */
const STATUS_WORDS: Record<string, { head: string; says: string }> = {
  out: { head: "out", says: "is out" },
  out_season: { head: "out for season", says: "is out for the season" },
  likely_out: { head: "likely out", says: "is likely out" },
  doubtful: { head: "doubtful", says: "is doubtful" },
  questionable: { head: "questionable", says: "is questionable" },
  gtd: { head: "a game-time decision", says: "is a game-time decision" },
  ir: { head: "on injured reserve", says: "is on injured reserve" },
  pup: { head: "on PUP list", says: "is on the PUP list" },
  activated: { head: "activated", says: "was activated" },
  // Opens a practice window; not an activation.
  designated_return: { head: "designated to return", says: "was designated to return" },
  expected: { head: "expected to play", says: "is expected to play" },
  probable: { head: "probable", says: "is probable" },
  dnp: { head: "did not participate", says: "did not participate" },
  // Participation only (dnp above too): a source may be describing a walkthrough, so never "practiced".
  limited: { head: "was a limited participant", says: "was a limited participant" },
  full: { head: "was a full participant", says: "was a full participant" },
};

export const STORY_STATUS_KEYS = Object.keys(STATUS_WORDS);

const wordsFor = (status: string, label: string) =>
  STATUS_WORDS[status] ?? { head: `status: ${label}`, says: `has the status ${label}` };

/* ── Copy ────────────────────────────────────────────────────────────────── */

/** "Vikings' Andrew Van Ginkel out for season" */
export function storyHeadline(card: { player: string; team: string; status: string; statusLabel: string }): string {
  const { nickname } = storyTeamWords(card.team);
  return `${possessive(nickname)} ${card.player} ${wordsFor(card.status, card.statusLabel).head}`;
}

/** A source as the lead sentence names it: "Sample Wire (@sample_wire)", "RotoWire", "ESPN injury list". */
const nameOf = (row: DemoHomeRow): string => (row.source.handle ? `${row.source.name} (@${row.source.handle})` : row.source.name);
/** A source in a list or a later sentence: "@sample_wire", "RotoWire". */
const shortNameOf = (row: DemoHomeRow): string => (row.source.handle ? `@${row.source.handle}` : row.source.name);

/** "posted Tuesday at 9:00 AM ET" / "seen Tuesday at …" / "spotted Tuesday at …" */
const whenOf = (row: DemoHomeRow, win: DemoStoryWindow): string =>
  `${storyTimeKind(row).toLowerCase()} ${storyWhen(storyRowTime(row), win)}`;

const listNames = (names: string[]): string =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** Most names a description sentence lists before "and N more". */
const ALSO_IN_SENTENCE = 3;

/**
 * The description. First sentence: who said it and when, from the primary row.
 *   X/RSS with a posted time: "ESPN reported Tuesday at 11:20 AM ET that Minnesota's Van Ginkel is out for the season (shoulder)."
 *   X/RSS with none:          "RotoWire reported that … . We spotted it Tuesday at …; it has no stored publish time."
 *   ESPN injury list:         "Seen on ESPN's injury list Tuesday at 3:47 PM ET: Minnesota's Van Ginkel, Out (knee)."
 * Then, only when the data has it: the other sources with the same status, by
 * name and time; and the status before this one, with its source and time.
 */
export function storyDescription(
  card: Pick<DemoStoryCard, "player" | "status" | "statusLabel" | "bodyPart" | "primary" | "also" | "prior"> & { team: string },
  win: DemoStoryWindow,
): string {
  const { city } = storyTeamWords(card.team);
  const who = `${possessive(city)} ${storySurname(card.player)}`;
  const body = card.bodyPart ? ` (${card.bodyPart})` : "";
  const p = card.primary;
  const out: string[] = [];

  if (p.kind === "espn") {
    out.push(`Seen on ESPN's injury list ${storyWhen(p.spottedAt, win)}: ${who}, ${demoStatusDisplay(card)}${body}.`);
  } else if (p.postedAt) {
    out.push(`${nameOf(p)} reported ${storyWhen(p.postedAt, win)} that ${who} ${wordsFor(card.status, card.statusLabel).says}${body}.`);
  } else {
    out.push(`${nameOf(p)} reported that ${who} ${wordsFor(card.status, card.statusLabel).says}${body}.`);
    out.push(`We spotted it ${storyWhen(p.spottedAt, win)}; it has no stored publish time.`);
  }

  const { other, sameOrg } = splitAlsoByOrg(card.primary, card.also);
  const listed = (rows: DemoHomeRow[]): string => {
    const shown = rows.slice(0, ALSO_IN_SENTENCE).map((r) => `${shortNameOf(r)} (${whenOf(r, win)})`);
    const more = rows.length - shown.length;
    return listNames(more > 0 ? [...shown, `${more} more`] : shown);
  };
  if (other.length > 0) out.push(`Same status from ${listed(other)}.`);
  if (sameOrg.length > 0) out.push(`Also reported by ${listed(sameOrg)}.`);

  if (card.prior) {
    const r = card.prior;
    out.push(`Before that, ${shortNameOf(r)} had ${storySurname(card.player)} as ${demoStatusDisplay(r)} (${whenOf(r, win)}).`);
  }
  return out.join(" ");
}

/**
 * The other sources of the current status, in time order, split by
 * organization: sameOrg = from the same organization as the primary or an
 * earlier listed source (both known, equal); other = the rest, including every
 * source whose organization we do not know.
 */
export function splitAlsoByOrg(primary: DemoHomeRow, also: DemoHomeRow[]): { other: DemoHomeRow[]; sameOrg: DemoHomeRow[] } {
  const other: DemoHomeRow[] = [];
  const sameOrg: DemoHomeRow[] = [];
  const earlier: DemoHomeRow[] = [primary];
  for (const r of also) {
    (earlier.some((e) => demoSameOrg(e.source.org, r.source.org)) ? sameOrg : other).push(r);
    earlier.push(r);
  }
  return { other, sameOrg };
}

/** "The post credits @a." / "The post credits @a and @b." for a row whose stored text credits handles; else null. */
export function storyCreditLine(row: Pick<DemoHomeRow, "credits">): string | null {
  const handles = row.credits ?? [];
  return handles.length ? `The post credits ${listNames(handles.map((h) => `@${h}`))}.` : null;
}

/* ── Cards ───────────────────────────────────────────────────────────────── */

/** One card from one player's rows (any order). Null when there are none. */
export function buildStoryCard(playerRows: DemoHomeRow[], win: DemoStoryWindow): DemoStoryCard | null {
  if (playerRows.length === 0) return null;
  const timeline = [...playerRows].sort(storyTimeOrder);
  const newest = timeline[timeline.length - 1];

  let start = timeline.length - 1;
  while (start > 0 && timeline[start - 1].status === newest.status) start--;
  const run = timeline.slice(start);
  const prior = start > 0 ? timeline[start - 1] : null;

  const primary = run[0];
  const seen = new Set([primary.sourceId]);
  const also: DemoHomeRow[] = [];
  for (const r of run) {
    if (seen.has(r.sourceId)) continue;
    seen.add(r.sourceId);
    also.push(r);
  }
  const sourceCount = new Set([primary, ...also].map((r) => demoOrgKey(r.source))).size;

  const lifecycle: DemoLifecycle | null = run.some((r) => r.lifecycle === "Official")
    ? "Official"
    : sourceCount >= 2
      ? "Sources"
      : primary.kind === "espn" ? null : "Reported";
  const chip = demoChipLabel({ lifecycle, statusSourceCount: sourceCount });

  const nonEspn = run.filter((r) => r.kind !== "espn");
  const tier = lifecycle == null
    ? 3
    : demoFeedTier({ lifecycle, kind: nonEspn.length ? nonEspn[0].kind : "espn", postedAt: nonEspn.find((r) => r.postedAt)?.postedAt ?? null });

  const team: DemoTeam = { code: newest.team, name: NFL_TEAM_NAMES[newest.team] ?? newest.team };
  const core = {
    id: newest.playerId,
    playerId: newest.playerId,
    player: newest.player,
    team,
    status: newest.status,
    statusLabel: newest.statusLabel,
    bodyPart: storyBodyPart(primary),
    primary,
    also,
    prior,
  };
  return {
    ...core,
    headline: storyHeadline({ player: core.player, team: team.code, status: core.status, statusLabel: core.statusLabel }),
    description: storyDescription({ ...core, team: team.code }, win),
    chip,
    lifecycle,
    sourceCount,
    tier,
    latestAt: storyRowTime(newest),
    timeline,
  };
}

/** One card per player, strongest first: tier, then most organizations, then newest. */
export function buildStoryCards(rows: DemoHomeRow[], win: DemoStoryWindow): DemoStoryCard[] {
  const byPlayer = new Map<string, DemoHomeRow[]>();
  for (const r of rows) {
    const list = byPlayer.get(r.playerId);
    if (list) list.push(r);
    else byPlayer.set(r.playerId, [r]);
  }
  const cards: DemoStoryCard[] = [];
  for (const list of byPlayer.values()) {
    const card = buildStoryCard(list, win);
    if (card) cards.push(card);
  }
  return cards.sort(storyStrength);
}

/** Grid order: tier, then most distinct organizations, then newest, then id. */
export function storyStrength(a: DemoStoryCard, b: DemoStoryCard): number {
  return a.tier - b.tier || b.sourceCount - a.sourceCount || ms(b.latestAt) - ms(a.latestAt) || a.id.localeCompare(b.id);
}

/**
 * The home lead: of the cards outside the ESPN-only list (tier < 3), the one
 * with the most distinct organizations (sourceCount), then the longest
 * timeline, then grid order.
 */
export function pickLeadCard(cards: DemoStoryCard[]): DemoStoryCard | null {
  let best: DemoStoryCard | null = null;
  for (const c of cards) {
    if (c.tier === 3) continue;
    if (!best
      || c.sourceCount > best.sourceCount
      || (c.sourceCount === best.sourceCount && c.timeline.length > best.timeline.length)
      || (c.sourceCount === best.sourceCount && c.timeline.length === best.timeline.length && storyStrength(c, best) < 0)) {
      best = c;
    }
  }
  return best;
}

/** "News site", "Team official", "ESPN structured" … for a row's source. */
export const storySourceType = (row: DemoHomeRow): string => demoSourceTypeLabel(row.source);
