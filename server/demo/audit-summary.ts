/**
 * Week summary and "check by hand" lists for the demo audit script. Pure:
 * takes the built snapshot and the rows it was built from, reads nothing.
 *
 * The problem lists only flag rows to look at. They fix nothing and change no
 * parser rule; each list is a heuristic and can hold false alarms.
 *
 * Kinds of problem, from the Week 7 audit:
 *   - multi_player: a kept X/RSS row whose text names another known player (or
 *     an unnamed group), so its status may belong to someone else.
 *   - junk_name: a kept X/RSS row whose player is not a name on any roster or
 *     ESPN list, or does not look like a person's name.
 *   - hyphen_cut: the text has the stored name joined to more name by a hyphen
 *     ("Jaxon Smith" in "Jaxon Smith-Njigba"), so the name was cut short.
 *   - bad_team: an X/RSS row (or an ESPN row inside the window) whose stored
 *     team is not an NFL code (e.g. FLA). Such rows are never in the
 *     snapshot; this counts them.
 */
import { canonicalNflCode, type DemoItem, type DemoSnapshot } from "../../shared/demo-snapshot";
import type { DemoEspnRow, DemoNewsRow } from "./build-snapshot";

export interface DemoWeekCounts {
  items: number;
  bySourceType: { espn: number; rss: number; x: number };
  /** Items with a stored, valid publish time (only X/RSS can have one). */
  withPostedTime: { total: number; x: number; rss: number };
  players: number;
  /** Players with rows from 2+ distinct source ids. */
  playersTwoPlusSources: number;
  /** Players whose earliest row (postedAt, else spottedAt) is an X post. */
  playersXEarliest: number;
  xEarliestPlayers: Array<{ player: string; team: string; source: string; at: string; otherSources: number }>;
  xSources: Array<{ id: string; name: string; handle: string | null; items: number }>;
}

export interface DemoProblem {
  kind: "multi_player" | "junk_name" | "hyphen_cut";
  item: DemoItem;
  text: string | null;
  note: string;
}

export interface DemoBadTeam {
  code: string;
  rows: number;
  x: number;
  rss: number;
  espn: number;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
/** The text the builder reads status from: X notes (full post), else headline. */
export const newsText = (r: DemoNewsRow): string | null =>
  r.source_id.startsWith("x_") ? str(r.payload?.notes) ?? str(r.payload?.headline) : str(r.payload?.headline);
const at = (i: DemoItem) => i.postedAt ?? i.spottedAt;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function countDemoWeek(snapshot: DemoSnapshot): DemoWeekCounts {
  const items = snapshot.items;
  const of = (k: DemoItem["kind"]) => items.filter((i) => i.kind === k);
  const byPlayer = new Map<string, DemoItem[]>();
  for (const i of items) {
    if (!byPlayer.has(i.playerId)) byPlayer.set(i.playerId, []);
    byPlayer.get(i.playerId)!.push(i);
  }
  let twoPlus = 0;
  const xEarliest: DemoWeekCounts["xEarliestPlayers"] = [];
  for (const rows of byPlayer.values()) {
    const sources = new Set(rows.map((r) => r.sourceId));
    if (sources.size >= 2) twoPlus++;
    const first = [...rows].sort((a, b) => Date.parse(at(a)) - Date.parse(at(b)) || Date.parse(a.spottedAt) - Date.parse(b.spottedAt) || a.id.localeCompare(b.id))[0];
    if (first.kind === "x") {
      const src = snapshot.sources.find((s) => s.id === first.sourceId);
      xEarliest.push({ player: first.player, team: first.team, source: src?.name ?? first.sourceId, at: at(first), otherSources: sources.size - 1 });
    }
  }
  const posted = items.filter((i) => i.postedAt);
  return {
    items: items.length,
    bySourceType: { espn: of("espn").length, rss: of("rss").length, x: of("x").length },
    withPostedTime: { total: posted.length, x: posted.filter((i) => i.kind === "x").length, rss: posted.filter((i) => i.kind === "rss").length },
    players: byPlayer.size,
    playersTwoPlusSources: twoPlus,
    playersXEarliest: xEarliest.length,
    xEarliestPlayers: xEarliest.sort((a, b) => a.at.localeCompare(b.at)),
    xSources: snapshot.sources
      .filter((s) => s.id.startsWith("x_"))
      .map((s) => ({ id: s.id, name: s.name, handle: s.handle, items: s.storyCount })),
  };
}

const UNNAMED_GROUP = /\b(?:two|three|four|five|six|seven|eight|nine|ten|\d+|several|multiple)\s+(?:others?|players|starters|more|questionable|doubtful|out|inactives?)\b|\b(?:and|,)\s+others\b/i;
/** Words that are never part of a player's name: positions, roles, status and news words. */
const NOT_NAME_WORD = /^(?:qb|rb|wr|te|ol|dl|lb|cb|db|edge|coach|head|the|a|an|and|of|on|in|to|from|with|for|out|questionable|doubtful|injured|reserve|ir|practice|report|injury|status|update|news|breaking|sources?|per|week|game|nfl|team|starter|rookie|veteran|signs?|signed|released|waived|activated?|placed|ruled|returns?|out)$/i;
const SUFFIX = /^(?:jr|sr|ii|iii|iv|v)\.?$/i;

/** Why a stored player string does not look like a person's name, or null. */
export function junkNameReason(name: string, known: ReadonlySet<string>): string | null {
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return "one word";
  if (/\d|[@#/|]/.test(name)) return "digits or symbols";
  const bad = parts.find((p) => !SUFFIX.test(p) && NOT_NAME_WORD.test(p.replace(/[.,:;'’]+$/g, "")));
  if (bad) return `"${bad}" is not a name word`;
  if (parts.some((p) => /^[a-z]/.test(p) && !/^(?:de|da|di|del|la|le|van|von|st\.?)$/i.test(p))) return "lowercase word";
  if (known.size && !known.has(name.trim().toLowerCase())) return "not on any NFL roster or ESPN list";
  return null;
}

/** The stored name followed or preceded by a hyphen and more letters in the text: a cut hyphenated name. */
export function hyphenCut(text: string | null, name: string): string | null {
  if (!text) return null;
  const n = escapeRe(name.trim()).replace(/\s+/g, "\\s+");
  const after = new RegExp(`(?<![\\w'])${n}-([A-Za-z][\\w'’]*)`, "i").exec(text);
  if (after) return `text has "${after[0]}"`;
  const before = new RegExp(`([A-Za-z][\\w'’]*)-${n}(?![\\w])`, "i").exec(text);
  if (before) return `text has "${before[0]}"`;
  return null;
}

/** Other known full names (or an unnamed group) in the text, apart from this player's own mention. */
export function otherPlayersIn(text: string | null, player: string, known: Iterable<string>): string[] {
  if (!text) return [];
  const t = text.replace(/\s+/g, " ").toLowerCase();
  const own = player.trim().toLowerCase();
  const found: string[] = [];
  for (const k of known) {
    const key = k.trim().toLowerCase();
    if (!key.includes(" ") || key === own || own.includes(key) || key.includes(own)) continue;
    if (new RegExp(`(?<![\\w'])${escapeRe(key)}(?![\\w])`).test(t)) found.push(k.trim());
  }
  if (UNNAMED_GROUP.test(t)) found.push("(an unnamed group of players)");
  return [...new Set(found)];
}

export function findDemoProblems(
  snapshot: DemoSnapshot,
  newsRows: DemoNewsRow[],
  espnRows: DemoEspnRow[],
  knownPlayerNames: Iterable<string>,
): { problems: DemoProblem[]; badTeams: DemoBadTeam[] } {
  const known = new Set<string>();
  const add = (n: string | null | undefined) => { const v = n?.trim(); if (v && /\s/.test(v)) known.add(v.toLowerCase()); };
  for (const n of knownPlayerNames) add(n);
  for (const r of espnRows) add(r.player);
  // Names for the multi-player check, as written (the builder uses these too, plus other rows' players).
  const textNames = new Map<string, string>();
  const addText = (n: string | null | undefined) => { const v = n?.trim(); if (v && /\s/.test(v) && !textNames.has(v.toLowerCase())) textNames.set(v.toLowerCase(), v); };
  for (const n of knownPlayerNames) addText(n);
  for (const r of espnRows) addText(r.player);
  for (const r of newsRows) addText(r.player ?? r.player_candidate);
  // Roster/ESPN names only for the junk-name check: a news row's own name proves nothing.
  const rosterOrEspn = known;

  const byId = new Map(newsRows.map((r) => [r.id, r]));
  const problems: DemoProblem[] = [];
  const news = snapshot.items.filter((i) => i.kind !== "espn").slice().reverse(); // oldest first
  for (const item of news) {
    const text = (() => { const r = byId.get(item.id); return r ? newsText(r) : null; })();
    const others = otherPlayersIn(text, item.player, textNames.values());
    if (others.length) problems.push({ kind: "multi_player", item, text, note: `also names ${others.join(", ")}` });
    const junk = junkNameReason(item.player, rosterOrEspn);
    if (junk) problems.push({ kind: "junk_name", item, text, note: junk });
    const cut = hyphenCut(text, item.player);
    if (cut) problems.push({ kind: "hyphen_cut", item, text, note: cut });
  }

  const bad = new Map<string, DemoBadTeam>();
  const tally = (code: string | null, kind: "x" | "rss" | "espn") => {
    const c = str(code);
    if (!c || canonicalNflCode(c)) return;
    const key = c.toUpperCase();
    if (!bad.has(key)) bad.set(key, { code: key, rows: 0, x: 0, rss: 0, espn: 0 });
    const b = bad.get(key)!;
    b.rows++;
    b[kind]++;
  };
  for (const r of newsRows) tally(r.team, r.source_id.startsWith("x_") ? "x" : "rss");
  // ESPN input is all history to the clock; count only this week's rows.
  const start = Date.parse(snapshot.windowStart);
  for (const r of espnRows) if (Date.parse(r.received_at) >= start) tally(r.team, "espn");
  return { problems, badTeams: [...bad.values()].sort((a, b) => b.rows - a.rows || a.code.localeCompare(b.code)) };
}
