/**
 * Which game, if any, a signal belongs to. One rule for every surface that
 * hangs signals on game cards: the board game rows, the board live pills, and
 * the homepage game windows.
 *
 * WHY. Each of those surfaces matched on team tokens alone and never read the
 * signal's own game_id, so a signal for team X attached to EVERY game X was in,
 * and a line move matched on its opponent token too. On prod (2026-12-02) a
 * PHI @ ATL line move sat on the ATL @ NYK card, and the homepage — which
 * matched by substring — put a Mavericks injury on SAS @ MIL because "Marcus
 * Sasser" contains "sas".
 *
 * THE RULE.
 * 1. A signal that names its game (game_id) attaches to that game and no other.
 *    It never falls back to team tokens, even when its game is not on the board:
 *    a game_id is the signal saying which game it is about.
 * 2. A signal without a game_id attaches by team only when exactly ONE game on
 *    the board could be the one it is about:
 *    - it names two teams (subject + opponent): the game must be between those
 *      two teams. One shared team is not enough.
 *    - it names one team: the game must involve that team.
 *    - the signal's time must fall in the game's window (from LEAD_HOURS before
 *      the start to POST_HOURS after it), when both times are known.
 *    Two or more candidates, or none, attaches nothing. An ambiguous signal is
 *    left off every game card rather than guessed onto one.
 *
 * Matching is on whole normalized tokens ("sas" never matches inside
 * "sasser"), across every name field a games row carries.
 */

/**
 * How long before its start a game can be what an undated-to-a-game signal is
 * about. Weekly sports get the week; daily sports a day and a half, so a
 * morning injury report reaches tonight's game and a back-to-back stays
 * ambiguous rather than guessed.
 */
export const SIGNAL_GAME_LEAD_HOURS: Record<string, number> = {
  NFL: 7 * 24,
  CFB: 7 * 24,
  NBA: 36,
  MLB: 24,
};
const DEFAULT_LEAD_HOURS = 36;
/** A game stays the subject of team news until well after it starts (in-game news). */
export const SIGNAL_GAME_POST_HOURS = 4;

const HOUR_MS = 60 * 60 * 1000;

/** The parts of a signal the rule reads. */
export type SignalAttachView = {
  gameId: string | null;
  team: string;
  opponent: string;
  /** Epoch ms of when the signal was reported, or null when unknown. */
  timeMs: number | null;
};

/** The parts of a game the rule reads. */
export type GameAttachView = {
  /** Every id the row is known by (games.id, source_game_id). */
  ids: string[];
  /** Normalized tokens naming the away side / the home side. */
  away: string[];
  home: string[];
  /** Epoch ms of the scheduled start, or null when unknown. */
  startMs: number | null;
};

export function normalizeTeamToken(value?: string | null): string {
  const token = String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return token === "tbd" ? "" : token;
}

function normalizeId(value: unknown): string | null {
  if (value == null) return null;
  const id = String(value).trim();
  return id ? id : null;
}

export function toEpochMs(value: unknown): number | null {
  if (value == null || value === "") return null;
  const ms = value instanceof Date ? value.getTime() : new Date(value as string).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function makeSignalView(input: {
  gameId?: unknown;
  team?: string | null;
  opponent?: string | null;
  time?: unknown;
}): SignalAttachView {
  return {
    gameId: normalizeId(input.gameId),
    team: normalizeTeamToken(input.team),
    opponent: normalizeTeamToken(input.opponent),
    timeMs: toEpochMs(input.time),
  };
}

export function makeGameView(input: {
  ids: unknown[];
  away: Array<string | null | undefined>;
  home: Array<string | null | undefined>;
  start?: unknown;
}): GameAttachView {
  const tokens = (values: Array<string | null | undefined>) =>
    Array.from(new Set(values.map(normalizeTeamToken).filter(Boolean)));
  return {
    ids: input.ids.map(normalizeId).filter((id): id is string => id !== null),
    away: tokens(input.away),
    home: tokens(input.home),
    startMs: toEpochMs(input.start),
  };
}

function involves(game: GameAttachView, token: string) {
  return game.away.includes(token) || game.home.includes(token);
}

function isBetween(game: GameAttachView, a: string, b: string) {
  return (game.away.includes(a) && game.home.includes(b)) || (game.away.includes(b) && game.home.includes(a));
}

function inWindow(signal: SignalAttachView, game: GameAttachView, league?: string | null) {
  if (signal.timeMs == null || game.startMs == null) return true;
  const lead = (league ? SIGNAL_GAME_LEAD_HOURS[league.toUpperCase()] : undefined) ?? DEFAULT_LEAD_HOURS;
  return signal.timeMs >= game.startMs - lead * HOUR_MS
    && signal.timeMs <= game.startMs + SIGNAL_GAME_POST_HOURS * HOUR_MS;
}

/**
 * The index into `games` of the one game this signal belongs to, or -1.
 * `games` must be the whole board slate the card could appear on, because
 * "exactly one candidate" is a claim about all of them.
 */
export function attachedGameIndex(
  signal: SignalAttachView,
  games: readonly GameAttachView[],
  league?: string | null,
): number {
  if (signal.gameId) {
    return games.findIndex((game) => game.ids.includes(signal.gameId as string));
  }
  const { team, opponent } = signal;
  const pair = team && opponent && team !== opponent;
  const single = team || opponent;
  if (!single) return -1;
  let found = -1;
  for (let i = 0; i < games.length; i++) {
    const game = games[i];
    const named = pair ? isBetween(game, team, opponent) : involves(game, single);
    if (!named || !inWindow(signal, game, league)) continue;
    if (found !== -1) return -1;
    found = i;
  }
  return found;
}

/**
 * Group signals under the games they belong to. Returns one array per game,
 * in the order of `games`; a signal appears under at most one game.
 */
export function attachSignalsToGames<S, G>(
  signals: readonly S[],
  games: readonly G[],
  signalView: (signal: S) => SignalAttachView,
  gameView: (game: G) => GameAttachView,
  league?: string | null,
): S[][] {
  const views = games.map(gameView);
  const byGame: S[][] = games.map(() => []);
  for (const signal of signals) {
    const index = attachedGameIndex(signalView(signal), views, league);
    if (index !== -1) byGame[index].push(signal);
  }
  return byGame;
}

// ---------------------------------------------------------------------------
// Views for the shapes the boards carry.

export type BoardAttachSignal = {
  gameId?: unknown;
  game_id?: unknown;
  team?: string | null;
  opponent?: string | null;
  isoTimestamp?: string | null;
  signal_time?: string | null;
  created_at?: string | null;
};

export type BoardAttachGame = {
  id?: unknown;
  source_game_id?: unknown;
  away?: string | null;
  home?: string | null;
  awayFull?: string | null;
  homeFull?: string | null;
  awayTeam?: string | null;
  homeTeam?: string | null;
  away_team?: string | null;
  home_team?: string | null;
  awayTeamName?: string | null;
  homeTeamName?: string | null;
  away_team_name?: string | null;
  home_team_name?: string | null;
  gameDate?: unknown;
  game_time?: unknown;
};

export function boardSignalView(signal: BoardAttachSignal): SignalAttachView {
  return makeSignalView({
    gameId: signal.gameId ?? signal.game_id,
    team: signal.team,
    opponent: signal.opponent,
    time: signal.isoTimestamp ?? signal.signal_time ?? signal.created_at,
  });
}

export function boardGameView(game: BoardAttachGame): GameAttachView {
  return makeGameView({
    ids: [game.id, game.source_game_id],
    away: [game.away, game.awayFull, game.awayTeam, game.away_team, game.awayTeamName, game.away_team_name],
    home: [game.home, game.homeFull, game.homeTeam, game.home_team, game.homeTeamName, game.home_team_name],
    start: game.gameDate ?? game.game_time,
  });
}

/** How many of `signals` belong to `game`, judged against the whole `slate`. */
export function countSignalsForGame(
  game: BoardAttachGame,
  signals: readonly BoardAttachSignal[],
  slate: readonly BoardAttachGame[],
  league?: string | null,
): number {
  const index = slate.indexOf(game);
  if (index === -1) return 0;
  return attachSignalsToGames(signals, slate, boardSignalView, boardGameView, league)[index].length;
}
