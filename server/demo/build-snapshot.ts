/**
 * Pure builder for the replay demo snapshot (shared/demo-snapshot.ts).
 *
 * Takes rows already read from pipeline.db and returns the snapshot. No DB, no
 * clock of its own, no app store import: the export script does the reading.
 *
 * Rules (each one is a test in __tests__/build-snapshot.test.ts):
 *   - Nothing after the clock. A row counts only when spottedAt (our ingest
 *     time) <= clock, and an X/RSS post only when its postedAt <= clock too.
 *   - Timestamps are copied unchanged. postedAt is payload.published_at only
 *     when it is valid (parses, has a clock time, not > 5 min after ingest);
 *     otherwise null and the row prints "Spotted" only.
 *   - ESPN rows: a status change is a designation that differs from the same
 *     player+team's previous ESPN row inside the window. Rows from before the
 *     window are never compared against (a gap of weeks says nothing about when
 *     it changed); a player's first row in the window counts only when he has
 *     no row at all before it (newly listed). OUT <-> IR is not a change (ESPN
 *     flips between the two for the same player).
 *   - X/RSS rows: status from the text, for this row's player
 *     (explainStatusForPlayer: in a text naming several players, only the
 *     phrase next to this player's name). Player as stored. Team as stored; a
 *     stored team that is not an NFL code (e.g. "FLA", "WASH") or blank is
 *     filled from this week's ESPN rows for the same name only when they give
 *     exactly one NFL team (2+ → ambiguous_team); a blank team also keeps the
 *     older rule (one team in all ESPN rows to the clock). No code is mapped
 *     to a team by itself. A surname alone ("Van Ginkel") becomes the full
 *     name only when the text names the team and exactly one player on that
 *     team has that surname in this week's rows. Posts published before the window start are old news re-read and
 *     are left out. The same source repeating the same status for the same
 *     player is kept once.
 *   - No third-party text leaves this function: summary is our status word plus
 *     a body-part tag. Two facts are read from the text and kept: the X
 *     handles it credits in so many words (credits: "per @x", "via @x" ...,
 *     verbatim) and, for each source, its organization from our own source
 *     lists (source-org.ts), never from the text.
 *   - Chip: Official only when the row's own source is official (the #179
 *     rule: official type/name; ESPN never). "N sources" when >= 2 distinct
 *     source ids gave this player this status by the row's spotted time (no
 *     independence test, so never called "Corroborated"). Else Reported for
 *     X/RSS and null for ESPN ("Seen" only).
 */
import {
  DEMO_SNAPSHOT_VERSION,
  NFL_TEAM_NAMES,
  canonicalNflCode,
  demoOrgKey,
  demoPlayerId,
  type DemoGame,
  type DemoItem,
  type DemoItemKind,
  type DemoLifecycle,
  type DemoPlayer,
  type DemoSnapshot,
  type DemoSource,
  type DemoSourceType,
  type DemoTeam,
} from "../../shared/demo-snapshot";
import { shortInjuryTag, UNDISCLOSED } from "../pipeline/adapters/injury-tag";
import { getSourceByHandle } from "../pipeline/adapters/x-source-manifest";
import { explainStatusForPlayer, statusFromEspnDesignation, type DemoStatus, type StatusTextReason } from "./status-from-text";
import { ESPN_INJURY_LIST_ORG, creditedHandles, demoOrgOfOutlet, demoOrgOfRssFeed } from "./source-org";

export interface DemoGameRow {
  id: string;
  home_team: string;
  away_team: string;
  home_team_name: string | null;
  away_team_name: string | null;
  game_time: string;
  created_at: string;
}

/** ESPN NFL injury_update rows, ALL history at or before the clock, any order. */
export interface DemoEspnRow {
  id: string;
  player: string;
  team: string | null;
  received_at: string;
  designation: string | null;
  body_part: string | null;
}

/** X and RSS NFL rows received in [windowStart, clock]. payload already parsed. */
export interface DemoNewsRow {
  id: string;
  source_id: string;
  team: string | null;
  player: string | null;
  player_candidate: string | null;
  received_at: string;
  payload: Record<string, unknown>;
}

export interface BuildDemoSnapshotInput {
  week: number;
  windowStart: string;
  windowEnd: string;
  clock: string;
  generatedAt: string;
  games: DemoGameRow[];
  espnRows: DemoEspnRow[];
  newsRows: DemoNewsRow[];
  /** Full player names known to exist (e.g. roster_players), so a text naming another player is seen. Optional. */
  knownPlayerNames?: Iterable<string>;
  /** Audit only: told about every X/RSS row left out, and why. Changes nothing. */
  onNewsDrop?: (drop: DemoNewsDrop) => void;
  /** Audit only: every team lookup on this week's ESPN rows (blank or non-NFL stored team). Changes nothing. */
  onTeamLookup?: (lookup: DemoTeamLookup) => void;
  /** Audit only: every X/RSS row kept, with the words that gave its status. Changes nothing. */
  onNewsKeep?: (keep: DemoNewsKeep) => void;
  /** The Week 14 fixes, each on unless set false (the audit turns them off to count what each adds). */
  fixes?: Partial<DemoParserFixes>;
}

export interface DemoParserFixes {
  /** Blank or non-NFL stored team → the one NFL team this week's ESPN rows give the player; 2+ → ambiguous_team. */
  team: boolean;
  /** Week 14 status phrases (status-from-text extended). */
  phrases: boolean;
  /** Surname-only player + the text names the team + exactly one player on it with that surname this week. */
  surname: boolean;
  /** Review fix: "designated for/to return" is Designated to return, not Activated (status-from-text designatedReturn). */
  designatedReturn: boolean;
}
export const DEMO_FIXES_ALL: DemoParserFixes = { team: true, phrases: true, surname: true, designatedReturn: true };
export const DEMO_FIXES_NONE: DemoParserFixes = { team: false, phrases: false, surname: false, designatedReturn: false };

/** One kept X/RSS row, for the audit. */
export interface DemoNewsKeep {
  row: DemoNewsRow;
  /** The text the status was read from. */
  text: string | null;
  player: string;
  team: string;
  status: DemoStatus;
  /** The words in the text that gave the status, e.g. "Designated for Return". */
  phrase: string | null;
}

export interface DemoTeamLookup {
  row: DemoNewsRow;
  player: string;
  storedTeam: string | null;
  /** NFL teams this week's ESPN rows list for the player. */
  candidates: string[];
  /** The team used, or null. */
  team: string | null;
}

/** Why an X/RSS row was left out, in the order the builder checks. */
export type DemoNewsDropReason =
  | "received_outside_window"
  | "not_x_or_rss"
  | "no_player"
  | "no_team"
  | "ambiguous_team"
  | Exclude<StatusTextReason, "ok">
  | "posted_after_clock"
  | "posted_before_start"
  | "duplicate";

export interface DemoNewsDrop {
  row: DemoNewsRow;
  reason: DemoNewsDropReason;
  /** The text the status was (or would have been) read from. */
  text: string | null;
  /** The status check on that text, run for every row so a "no team" row still shows whether it stated a status. */
  textReason: StatusTextReason;
  textStatus: string | null;
  /** Player and team as resolved when the row was left out (after the surname/team fixes), when known. */
  player: string | null;
  team: string | null;
}

const MIN = 60_000;
const ms = (v: unknown): number | null => {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** payload.published_at when valid for display, else null. Value unchanged. */
export function validPostedAt(published: unknown, receivedAt: string): string | null {
  const s = str(published);
  if (!s) return null;
  const pub = ms(s);
  const rec = ms(receivedAt);
  if (pub == null || !/\d{1,2}:\d{2}/.test(s)) return null;
  if (rec != null && pub - rec > 5 * MIN) return null;
  return s;
}

/* ── official rule (#179, scripts/official-confirmation-census.cjs) ─────── */
const OFFICIAL_TYPES = /^(official|official_source|team_official|league_official)$/i;
const OFFICIAL_NAME = /\bofficial\b|\bstats ?api\b/i;
function entryOfficial(name: unknown, type: unknown): boolean {
  const n = typeof name === "string" ? name : "";
  const t = typeof type === "string" ? type : "";
  if (/\bespn\b/i.test(n)) return false;
  return OFFICIAL_TYPES.test(t) || OFFICIAL_NAME.test(n);
}
export function payloadIsOfficial(sourceId: string, p: Record<string, unknown>): boolean {
  if (sourceId === "espn") return false;
  if (sourceId === "mlb_statsapi") return true;
  for (const s of Array.isArray(p.sources) ? (p.sources as any[]) : []) if (entryOfficial(s?.name, s?.type)) return true;
  const labels = Array.isArray(p.source_labels) ? (p.source_labels as unknown[]) : [];
  const types = Array.isArray(p.source_types) ? (p.source_types as unknown[]) : [];
  for (let i = 0; i < Math.max(labels.length, types.length); i++) if (entryOfficial(labels[i], types[i])) return true;
  return entryOfficial(p.author, "");
}

/* ── source identity and type ───────────────────────────────────────────── */
/** Team-scoped news sites (sports-rss.ts beat-writer feeds). */
const LOCAL_RSS = /^(kc_star_nfl|inquirer_eagles|lockedon_)/;

function newsKind(sourceId: string): DemoItemKind | null {
  if (sourceId.startsWith("x_")) return "x";
  if (sourceId.startsWith("rss_")) return "rss";
  return null;
}

function newsSource(row: DemoNewsRow, official: boolean): Omit<DemoSource, "storyCount"> {
  const p = row.payload;
  if (row.source_id.startsWith("x_")) {
    const handle = str(p.author_handle) ?? row.source_id.slice(2);
    const account = getSourceByHandle(handle);
    const type: DemoSourceType = official ? "team_official" : account?.teams?.length ? "local" : "wire";
    const org = demoOrgOfOutlet(str(p.outlet) ?? account?.outlet);
    return { id: row.source_id, name: str(p.author) ?? account?.name ?? `@${handle}`, handle, type, org };
  }
  const label = row.source_id.slice(4);
  const labels = Array.isArray(p.source_labels) ? p.source_labels : [];
  const name = str(labels[0]) ?? str((Array.isArray(p.sources) ? (p.sources as any[])[0] : null)?.name) ?? label;
  const type: DemoSourceType = official ? "team_official" : LOCAL_RSS.test(label) ? "local" : "wire";
  return { id: row.source_id, name, handle: null, type, org: demoOrgOfRssFeed(label, str(labels[0])) };
}

const ESPN_SOURCE: Omit<DemoSource, "storyCount"> = { id: "espn", name: "ESPN injury list", handle: null, type: "espn_structured", org: ESPN_INJURY_LIST_ORG };

/**
 * Status word plus a body-part tag. textIsThirdParty: the source is an X post or
 * headline, so only a known body-part term may come out of it (maxLen 0 turns
 * off shortInjuryTag's pass-through of short text, which would copy a short
 * post such as "Dak Prescott ruled out" into the snapshot word for word).
 */
function summaryOf(status: DemoStatus, bodyPartSource: string | null, textIsThirdParty = false): string {
  const tag = textIsThirdParty ? shortInjuryTag(bodyPartSource, 0) : shortInjuryTag(bodyPartSource);
  return tag === UNDISCLOSED ? status.label : `${status.label} (${tag.toLowerCase()})`;
}

/** ESPN designation for change detection: OUT and IR are one ("Out" either way, ESPN flips between them). */
export function designationGroup(designation: string | null | undefined): string {
  const d = (designation ?? "").trim().toUpperCase();
  return d === "IR" ? "OUT" : d;
}

/* ── surname-only names ─────────────────────────────────────────────────── */
const NAME_SUFFIX = /^(?:jr|sr|ii|iii|iv|v)\.?$/i;
const normName = (n: string) => n.trim().replace(/[’`]/g, "'").replace(/\s+/g, " ").toLowerCase();
/** "Andrew Van Ginkel" → "van ginkel", "Michael Penix Jr." → "penix". null for a one-word name. */
export function surnameKey(full: string): string | null {
  const parts = full.trim().split(/\s+/).filter((w) => !NAME_SUFFIX.test(w));
  return parts.length >= 2 ? normName(parts.slice(1).join(" ")) : null;
}
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TEAM_NAME_RES: Array<{ code: string; re: RegExp }> = Object.entries(NFL_TEAM_NAMES).map(([code, full]) => {
  const nick = full.split(" ").pop()!;
  // Capitalized as written ("Vikings", "Bears'", "Minnesota Vikings"): "bills" or "giants" in lower case is not a team.
  return { code, re: new RegExp(`(?<![\\w])(?:${escRe(full)}|${escRe(nick)})(?![\\w])`) };
});
/** NFL teams a text names by nickname or full name. */
export function teamsNamedIn(text: string | null): string[] {
  if (!text) return [];
  return TEAM_NAME_RES.filter((t) => t.re.test(text)).map((t) => t.code);
}

/* ── builder ────────────────────────────────────────────────────────────── */
interface Draft extends Omit<DemoItem, "lifecycle" | "statusSourceCount" | "playerSourceCount" | "playerId"> {
  official: boolean;
  spottedMs: number;
}

export function buildDemoSnapshot(input: BuildDemoSnapshotInput): DemoSnapshot {
  const fixes: DemoParserFixes = { ...DEMO_FIXES_ALL, ...input.fixes };
  const textOpts = { extended: fixes.phrases, designatedReturn: fixes.designatedReturn };
  const clock = ms(input.clock);
  const start = ms(input.windowStart);
  const end = ms(input.windowEnd);
  if (clock == null || start == null || end == null) throw new Error("bad clock or window");

  const drafts: Draft[] = [];
  const sources = new Map<string, Omit<DemoSource, "storyCount">>();

  // ESPN: designation changes. Team seen for a name helps place X/RSS rows.
  const espnTeamsByName = new Map<string, Set<string>>();
  /** Same, from this week's rows only (spotted in [start, clock]): the team fix reads these. */
  const espnWeekTeamsByName = new Map<string, Set<string>>();
  /** team → surname → full names, from this week's rows (ESPN, and X/RSS rows with a full name and an NFL team). */
  const weekSurnames = new Map<string, Map<string, Set<string>>>();
  const weekFullNames = new Set<string>();
  const addWeekName = (full: string, team: string) => {
    weekFullNames.add(normName(full));
    const sk = surnameKey(full);
    if (!sk) return;
    if (!weekSurnames.has(team)) weekSurnames.set(team, new Map());
    const byName = weekSurnames.get(team)!;
    if (!byName.has(sk)) byName.set(sk, new Set());
    byName.get(sk)!.add(full.trim());
  };
  const lastInWindow = new Map<string, string>();
  const listedBefore = new Set<string>();
  const espnSorted = input.espnRows
    .map((r) => ({ r, t: ms(r.received_at) }))
    .filter((x): x is { r: DemoEspnRow; t: number } => x.t != null && x.t <= clock)
    .sort((a, b) => a.t - b.t || a.r.id.localeCompare(b.r.id));
  for (const { r, t } of espnSorted) {
    const team = canonicalNflCode(r.team);
    if (!team || !r.player) continue;
    const nameKey = r.player.toLowerCase();
    if (!espnTeamsByName.has(nameKey)) espnTeamsByName.set(nameKey, new Set());
    espnTeamsByName.get(nameKey)!.add(team);
    const key = `${nameKey}|${team}`;
    if (t < start) { listedBefore.add(key); continue; }
    const weekKey = normName(r.player);
    if (!espnWeekTeamsByName.has(weekKey)) espnWeekTeamsByName.set(weekKey, new Set());
    espnWeekTeamsByName.get(weekKey)!.add(team);
    addWeekName(r.player, team);
    const group = designationGroup(r.designation);
    const prev = lastInWindow.get(key);
    const changed = prev === undefined ? !listedBefore.has(key) : prev !== group;
    lastInWindow.set(key, group);
    if (!changed) continue;
    const status = statusFromEspnDesignation(r.designation);
    if (!status) continue;
    sources.set("espn", ESPN_SOURCE);
    drafts.push({
      id: r.id, kind: "espn", player: r.player, team, status: status.key, statusLabel: status.label,
      summary: summaryOf(status, r.body_part), sourceId: "espn", postedAt: null, spottedAt: r.received_at,
      link: null, official: false, spottedMs: t,
    });
  }

  // X and RSS: status from text, one row per source+player+status.
  const knownNames = new Set<string>();
  const addName = (n: string | null | undefined) => { const v = n?.trim(); if (v && /\s/.test(v)) knownNames.add(v.toLowerCase()); };
  for (const n of input.knownPlayerNames ?? []) addName(n);
  for (const r of input.espnRows) addName(r.player);
  for (const r of input.newsRows) { addName(r.player); addName(r.player_candidate); }
  const seenNews = new Set<string>();
  const onDrop = input.onNewsDrop;
  const drop = (row: DemoNewsRow, reason: DemoNewsDropReason): void => {
    if (!onDrop) return;
    const kind = newsKind(row.source_id);
    const p = row.payload ?? {};
    const text = kind === "x" ? str(p.notes) ?? str(p.headline) : str(p.headline);
    const who = resolved ?? str(row.player) ?? str(row.player_candidate);
    const explained = explainStatusForPlayer(text, who, knownNames, textOpts);
    onDrop({ row, reason, text, textReason: explained.reason, textStatus: explained.status?.key ?? null, player: who, team: resolvedTeam });
  };
  let resolved: string | null = null;
  let resolvedTeam: string | null = null;
  const newsSorted: Array<{ r: DemoNewsRow; t: number }> = [];
  for (const r of input.newsRows) {
    const t = ms(r.received_at);
    if (t != null && t >= start && t <= clock) newsSorted.push({ r, t });
    else drop(r, "received_outside_window");
  }
  newsSorted.sort((a, b) => a.t - b.t || a.r.id.localeCompare(b.r.id));
  for (const { r } of newsSorted) {
    const full = str(r.player) ?? str(r.player_candidate);
    const team = canonicalNflCode(r.team);
    if (full && team && /\s/.test(full)) addWeekName(full, team);
  }
  for (const { r, t } of newsSorted) {
    resolved = null;
    resolvedTeam = null;
    const kind = newsKind(r.source_id);
    if (!kind) { drop(r, "not_x_or_rss"); continue; }
    const p = r.payload ?? {};
    const text = kind === "x" ? str(p.notes) ?? str(p.headline) : str(p.headline);
    let player = str(r.player) ?? str(r.player_candidate);
    if (!player) { drop(r, "no_player"); continue; }
    const storedTeam = str(r.team);
    let team = canonicalNflCode(storedTeam);

    // Fix 3: a surname alone ("Van Ginkel") becomes the full name only when the text names
    // the team and exactly one player on it has that surname in this week's rows.
    if (fixes.surname && !weekFullNames.has(normName(player))) {
      const sk = normName(player);
      const named = teamsNamedIn(text).filter((c) => !team || c === team);
      const hits = new Map<string, { name: string; team: string }>();
      for (const c of named) for (const n of weekSurnames.get(c)?.get(sk) ?? []) hits.set(`${normName(n)}|${c}`, { name: n, team: c });
      if (hits.size === 1) {
        const [hit] = [...hits.values()];
        player = hit.name;
        team = hit.team;
        resolved = player;
      }
    }

    if (fixes.team) {
      // Fix 1: blank or non-NFL stored team → this week's ESPN rows for the same name, one team only.
      if (!team) {
        const candidates = [...(espnWeekTeamsByName.get(normName(player)) ?? [])].sort();
        if (candidates.length === 1) team = candidates[0];
        // A blank team keeps the older rule too: one team in all ESPN rows to the clock.
        else if (candidates.length === 0 && !storedTeam) {
          const all = [...(espnTeamsByName.get(player.toLowerCase()) ?? [])].sort();
          if (all.length === 1) team = all[0];
          else if (all.length > 1) candidates.push(...all);
        }
        input.onTeamLookup?.({ row: r, player, storedTeam, candidates, team });
        if (!team && candidates.length > 1) { resolved = player; drop(r, "ambiguous_team"); continue; }
      }
    } else {
      if (storedTeam && !team) { drop(r, "no_team"); continue; } // junk code ("FLA"): no team, not filled from ESPN
      if (!team) {
        const espnTeams = espnTeamsByName.get(player.toLowerCase());
        if (espnTeams?.size === 1) team = [...espnTeams][0];
      }
    }
    resolvedTeam = team;
    if (!team) { drop(r, "no_team"); continue; }
    const { status, reason: textReason, phrase } = explainStatusForPlayer(text, player, knownNames, textOpts);
    if (!status) { drop(r, textReason as DemoNewsDropReason); continue; }
    const postedAt = validPostedAt(p.published_at, r.received_at);
    const postedMs = ms(postedAt);
    if (postedMs != null && postedMs > clock) { drop(r, "posted_after_clock"); continue; }
    if (postedMs != null && postedMs < start) { drop(r, "posted_before_start"); continue; }
    const dedupe = `${r.source_id}|${player.toLowerCase()}|${team}|${status.key}`;
    if (seenNews.has(dedupe)) { drop(r, "duplicate"); continue; }
    seenNews.add(dedupe);
    const official = payloadIsOfficial(r.source_id, p);
    sources.set(r.source_id, newsSource(r, official));
    input.onNewsKeep?.({ row: r, text, player, team, status, phrase });
    drafts.push({
      id: r.id, kind, player, team, status: status.key, statusLabel: status.label,
      summary: summaryOf(status, text, true), sourceId: r.source_id, postedAt, spottedAt: r.received_at,
      link: str(p.source_url), credits: creditedHandles(str(p.headline), str(p.notes)), official, spottedMs: t,
    });
  }

  // Lifecycle and source counts, in spotted order. The status count (the
  // "N sources" chip) counts organizations; the player count counts source ids.
  drafts.sort((a, b) => a.spottedMs - b.spottedMs || a.id.localeCompare(b.id));
  const byPlayerStatus = new Map<string, Set<string>>();
  const byPlayer = new Map<string, Set<string>>();
  const items: DemoItem[] = drafts.map((d) => {
    const playerId = demoPlayerId(d.player, d.team);
    const psKey = `${playerId}|${d.status}`;
    if (!byPlayerStatus.has(psKey)) byPlayerStatus.set(psKey, new Set());
    byPlayerStatus.get(psKey)!.add(demoOrgKey(sources.get(d.sourceId) ?? { id: d.sourceId }));
    if (!byPlayer.has(playerId)) byPlayer.set(playerId, new Set());
    byPlayer.get(playerId)!.add(d.sourceId);
    const statusSourceCount = byPlayerStatus.get(psKey)!.size;
    const lifecycle: DemoLifecycle | null = d.official
      ? "Official"
      : statusSourceCount >= 2
        ? "Sources"
        : d.kind === "espn" ? null : "Reported";
    const { official: _o, spottedMs: _s, ...rest } = d;
    return { ...rest, playerId, lifecycle, statusSourceCount, playerSourceCount: byPlayer.get(playerId)!.size };
  });
  items.reverse(); // newest first

  // Games known at the clock, one per matchup.
  const pairs = new Map<string, DemoGameRow>();
  for (const g of input.games) {
    const t = ms(g.game_time);
    const created = ms(g.created_at);
    if (t == null || t < start || t >= end || created == null || created > clock) continue;
    const home = canonicalNflCode(g.home_team);
    const away = canonicalNflCode(g.away_team);
    if (!home || !away) continue;
    const key = [home, away].sort().join("|");
    const prev = pairs.get(key);
    if (!prev || (ms(prev.created_at) ?? Infinity) > created) pairs.set(key, g);
  }
  const teamName = (code: string, stored: string | null) => NFL_TEAM_NAMES[code] ?? stored ?? code;
  const games: DemoGame[] = [...pairs.values()]
    .map((g) => {
      const home = canonicalNflCode(g.home_team)!;
      const away = canonicalNflCode(g.away_team)!;
      return {
        id: g.id,
        home: { code: home, name: teamName(home, g.home_team_name) },
        away: { code: away, name: teamName(away, g.away_team_name) },
        kickoff: g.game_time,
        statusChangeCount: items.filter((i) => i.team === home || i.team === away).length,
      };
    })
    .sort((a, b) => (ms(a.kickoff)! - ms(b.kickoff)!) || a.id.localeCompare(b.id));

  const teamCodes = new Set<string>([...games.flatMap((g) => [g.home.code, g.away.code]), ...items.map((i) => i.team)]);
  const teams: DemoTeam[] = [...teamCodes].sort().map((code) => ({ code, name: NFL_TEAM_NAMES[code] ?? code }));

  const players: DemoPlayer[] = [];
  for (const item of items) {
    const existing = players.find((p) => p.id === item.playerId);
    if (existing) existing.itemCount++;
    else players.push({ id: item.playerId, name: item.player, team: item.team, latestItemId: item.id, itemCount: 1 });
  }

  const storyCounts = new Map<string, number>();
  for (const item of items) storyCounts.set(item.sourceId, (storyCounts.get(item.sourceId) ?? 0) + 1);
  const sourceList: DemoSource[] = [...sources.values()]
    .map((s) => ({ ...s, storyCount: storyCounts.get(s.id) ?? 0 }))
    .sort((a, b) => b.storyCount - a.storyCount || a.name.localeCompare(b.name));

  return {
    version: DEMO_SNAPSHOT_VERSION,
    league: "NFL",
    week: input.week,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    clock: input.clock,
    generatedAt: input.generatedAt,
    teams,
    games,
    sources: sourceList,
    players,
    items,
  };
}
