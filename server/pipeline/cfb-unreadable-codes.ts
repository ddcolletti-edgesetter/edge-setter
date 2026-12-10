/**
 * STOPGAP: withhold CFB market stories whose team codes a reader cannot read.
 *
 * A CFB game stored under its pre-#152 legacy id keeps its legacy codes
 * (resolveGameTeamCodes, odds-team-codes.ts), and every line move on it copies
 * them into new signals (headline "RED: -2.5 → +2.5", matchup "HEN @ RED") and
 * market situations (teams ["HEN","RED"], title "HEN / RED: line move"). FCS
 * schools absent from ESPN's FBS data get a mascot slice as their code (BIS for
 * North Dakota State). The client prints those fields raw on boards, the lead,
 * the ticker and the homepage. The proper fix is display fields plus client
 * printers (parked); until CFB is in launch scope, such rows are not delivered.
 *
 * Scope: CFB market situations and CFB line-move signals, on the list APIs
 * (GET /api/v2/situations, GET /api/v2/signals) only. Nothing stored changes;
 * the story-by-id route is untouched.
 *
 * READABLE: a code is readable when it equals the #152 current code computed
 * from the game row's team NAME through NAME_TO_CODE or ESPN's abbreviation,
 * never the mascot-slice fallback. A token is never mapped by itself: RED is
 * Miami (OH)'s legacy code and Illinois State's current (FCS) one, so only the
 * game row's name says who it is. No game row, or a game row without both team
 * names, means unreadable.
 *
 * Kill switch: CFB_HIDE_UNREADABLE_CODES=off delivers everything as before.
 * Read per call.
 */
import type Database from "better-sqlite3";
import { NAME_TO_CODE } from "./adapters/the-odds-api";
import { cfbEspnCode } from "./odds-team-codes";
import { getPipelineDb } from "./store";

export function cfbHideUnreadableCodesEnabled(): boolean {
  return String(process.env.CFB_HIDE_UNREADABLE_CODES ?? "").trim().toLowerCase() !== "off";
}

/** The #152 code for a CFB team name without the mascot-slice fallback, or null. */
export function readableCfbCode(name: string | null | undefined): string | null {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed) return null;
  return NAME_TO_CODE[trimmed] ?? cfbEspnCode(trimmed) ?? null;
}

export interface CfbGameTeamRow {
  readonly id: string;
  readonly home_team: string | null;
  readonly away_team: string | null;
  readonly home_team_name: string | null;
  readonly away_team_name: string | null;
}

const token = (value: string | null | undefined) => String(value ?? "").trim().toUpperCase();

/**
 * Whether every code a story prints is readable: both of the game row's codes,
 * and every extra code the story itself carries (situation teams, signal team),
 * each of which must be one of the game's readable sides.
 */
export function cfbCodesReadable(game: CfbGameTeamRow | null | undefined, storyCodes: readonly (string | null | undefined)[]): boolean {
  if (!game) return false;
  const sides = [
    { code: token(game.home_team), name: game.home_team_name },
    { code: token(game.away_team), name: game.away_team_name },
  ];
  const readable = new Set<string>();
  for (const side of sides) {
    if (!side.code) return false;
    if (readableCfbCode(side.name) !== side.code) return false;
    readable.add(side.code);
  }
  return storyCodes.map(token).filter(Boolean).every((code) => readable.has(code));
}

function readGameTeamRows(ids: readonly string[], db: Database.Database): Map<string, CfbGameTeamRow> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const out = new Map<string, CfbGameTeamRow>();
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const rows = db.prepare(`
      SELECT id, home_team, away_team, home_team_name, away_team_name
      FROM games WHERE id IN (${chunk.map(() => "?").join(",")})
    `).all(...chunk) as CfbGameTeamRow[];
    for (const row of rows) out.set(row.id, row);
  }
  return out;
}

interface MarketSituationLike {
  readonly league: string;
  readonly situation_type: string;
  readonly teams: readonly string[];
  readonly game_id: string | null;
  readonly resolved_game_id?: string | null;
}

const isCfb = (league: string | null | undefined) => String(league ?? "").toUpperCase() === "CFB";

/** Situation records minus CFB market rows with an unreadable code. Same order; nothing else touched. */
export function withholdUnreadableCfbMarketSituations<T extends MarketSituationLike>(
  records: readonly T[],
  db: Database.Database = getPipelineDb(),
): T[] {
  if (!cfbHideUnreadableCodesEnabled()) return [...records];
  const targets = records.filter((r) => isCfb(r.league) && r.situation_type === "market");
  if (targets.length === 0) return [...records];
  const games = readGameTeamRows(targets.map((r) => r.game_id ?? r.resolved_game_id ?? "").filter(Boolean), db);
  return records.filter((r) => {
    if (!isCfb(r.league) || r.situation_type !== "market") return true;
    const gid = r.game_id ?? r.resolved_game_id ?? null;
    return cfbCodesReadable(gid ? games.get(gid) : null, r.teams);
  });
}

interface LineMoveSignalLike {
  readonly league: string;
  readonly signal_type: string;
  readonly game_id: string | null;
  readonly team?: string | null;
}

/** Signals minus CFB line moves with an unreadable code. Same order; nothing else touched. */
export function withholdUnreadableCfbLineMoves<T extends LineMoveSignalLike>(
  signals: readonly T[],
  db: Database.Database = getPipelineDb(),
): T[] {
  if (!cfbHideUnreadableCodesEnabled()) return [...signals];
  const targets = signals.filter((s) => isCfb(s.league) && s.signal_type === "line_move");
  if (targets.length === 0) return [...signals];
  const games = readGameTeamRows(targets.map((s) => s.game_id ?? "").filter(Boolean), db);
  return signals.filter((s) => {
    if (!isCfb(s.league) || s.signal_type !== "line_move") return true;
    return cfbCodesReadable(s.game_id ? games.get(s.game_id) : null, [s.team]);
  });
}
