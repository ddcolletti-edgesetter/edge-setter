/**
 * Page views for the replay demo, built from the snapshot alone. Pure.
 *
 * Each view returns null when the id is not in the snapshot (route → 404).
 * Every link a view hands the client points at something that is in the
 * snapshot: rows exist only with a known source, players only with rows,
 * games only when known at the clock, teams only from games or rows.
 */
import {
  NFL_TEAM_NAMES,
  demoOrgKey,
  type DemoGame,
  type DemoGameView,
  type DemoGamesIndex,
  type DemoHomeRow,
  type DemoMeta,
  type DemoPlayerLine,
  type DemoPlayerView,
  type DemoSnapshot,
  type DemoSourceView,
  type DemoSourcesIndex,
  type DemoTeam,
  type DemoTeamView,
  type DemoTeamsIndex,
} from "../../shared/demo-snapshot";
import { buildStoryCard, buildStoryCards } from "../../shared/demo-story";

export function demoMeta(s: DemoSnapshot): DemoMeta {
  return { week: s.week, windowStart: s.windowStart, windowEnd: s.windowEnd, clock: s.clock };
}

/** Every row with its source attached, newest first. Rows with an unknown source are dropped. */
export function demoRows(s: DemoSnapshot): DemoHomeRow[] {
  const sources = new Map(s.sources.map((src) => [src.id, src]));
  const rows: DemoHomeRow[] = [];
  for (const item of s.items) {
    const src = sources.get(item.sourceId);
    if (!src) continue;
    const { storyCount: _c, ...source } = src;
    rows.push({ ...item, source });
  }
  return rows;
}

const teamOf = (s: DemoSnapshot, code: string): DemoTeam =>
  s.teams.find((t) => t.code === code) ?? { code, name: NFL_TEAM_NAMES[code] ?? code };

const gameForTeam = (s: DemoSnapshot, code: string): DemoGame | null =>
  s.games.find((g) => g.home.code === code || g.away.code === code) ?? null;

/** Newest row per player, for rows already newest first. */
function playerLines(rows: DemoHomeRow[]): DemoPlayerLine[] {
  const lines = new Map<string, DemoPlayerLine>();
  for (const r of rows) {
    const line = lines.get(r.playerId);
    if (line) line.changeCount++;
    else lines.set(r.playerId, { playerId: r.playerId, player: r.player, team: r.team, latest: r, changeCount: 1 });
  }
  return [...lines.values()];
}

export function buildPlayerView(s: DemoSnapshot, id: string): DemoPlayerView | null {
  const timeline = demoRows(s).filter((r) => r.playerId === id);
  if (timeline.length === 0) return null;
  const latest = timeline[0];
  return {
    ...demoMeta(s),
    player: { id, name: latest.player, team: teamOf(s, latest.team) },
    card: buildStoryCard(timeline, s)!,
    game: gameForTeam(s, latest.team),
    latest,
    timeline,
    // Same rule as the "N sources" chip: distinct organizations, unknown = the source on its own.
    sourceCount: new Set(timeline.map((r) => demoOrgKey(r.source))).size,
  };
}

export function buildGamesIndex(s: DemoSnapshot): DemoGamesIndex {
  return { ...demoMeta(s), games: s.games };
}

export function buildGameView(s: DemoSnapshot, id: string): DemoGameView | null {
  const game = s.games.find((g) => g.id === id);
  if (!game) return null;
  const rows = demoRows(s);
  const side = (team: DemoTeam) => {
    const teamRows = rows.filter((r) => r.team === team.code);
    return { team, players: playerLines(teamRows), rows: teamRows, cards: buildStoryCards(teamRows, s) };
  };
  return { ...demoMeta(s), game, sides: [side(game.away), side(game.home)] };
}

export function buildTeamsIndex(s: DemoSnapshot): DemoTeamsIndex {
  const rows = demoRows(s);
  return {
    ...demoMeta(s),
    teams: s.teams
      .map((t) => ({ ...t, changeCount: rows.filter((r) => r.team === t.code).length, gameId: gameForTeam(s, t.code)?.id ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export function buildTeamView(s: DemoSnapshot, code: string): DemoTeamView | null {
  const upper = code.toUpperCase();
  if (!s.teams.some((t) => t.code === upper)) return null;
  const rows = demoRows(s).filter((r) => r.team === upper);
  return { ...demoMeta(s), team: teamOf(s, upper), game: gameForTeam(s, upper), players: playerLines(rows), rows, cards: buildStoryCards(rows, s) };
}

export function buildSourcesIndex(s: DemoSnapshot): DemoSourcesIndex {
  return { ...demoMeta(s), sources: s.sources.filter((src) => src.storyCount > 0) };
}

export function buildSourceView(s: DemoSnapshot, id: string): DemoSourceView | null {
  const source = s.sources.find((src) => src.id === id);
  if (!source) return null;
  const rows = demoRows(s).filter((r) => r.sourceId === id);
  if (rows.length === 0) return null;
  return { ...demoMeta(s), source, rows };
}
