/**
 * Fixtures shaped like the prod /api/v2 payloads on 2026-12-03, when /nfl and
 * /cfb printed "0 updates" after the #151/#152 deploys:
 *   NFL: 42 single-source line_moves with game ids + 8 injury_updates with a
 *        null game_id (ESPN structured designations), 10 upcoming games.
 *   CFB: line_moves only, single source each.
 *   MLB: transactions + injury_updates, all with a null game_id.
 * Field names and values copy real rows; times are relative to now so the
 * board's age gates (BOARD_MAX_AGE_DAYS, kickoff) keep them.
 */

type League = "NFL" | "CFB" | "MLB";

const HOUR = 3_600_000;

const TEAMS: Record<League, string[]> = {
  NFL: ["BUF", "NE", "KC", "LV", "CLE", "PIT", "NO", "TB", "HOU", "JAX", "ARI", "SEA", "DET", "GB", "DAL", "PHI", "SF", "LAR", "MIA", "NYJ"],
  CFB: ["TEX", "UGA", "WAKE", "MIA", "JVST", "LIB", "UCLA", "IU", "DEL", "MOH", "OSU", "MICH", "ND", "USC", "BAMA", "LSU", "ORE", "WASH", "CLEM", "FSU"],
  MLB: ["LAD", "NYY", "BOS", "HOU", "ATL", "SD", "SEA", "TOR", "CHC", "STL"],
};

const INJURED: Array<[string, string, string, string]> = [
  // player, team, body part, designation
  ["Trey Smith", "KC", "Ankle", "OUT"],
  ["Deshaun Watson", "CLE", "Knee", "QUESTIONABLE"],
  ["Tyler Shough", "NO", "Shoulder", "QUESTIONABLE"],
  ["James Neal III", "HOU", "Hamstring", "OUT"],
  ["Cody Simon", "ARI", "Shoulder", "DOUBTFUL"],
  ["Anthony Lucas", "DET", "Foot", "OUT"],
  ["Jaylen Waddle", "MIA", "Hip", "QUESTIONABLE"],
  ["Garrett Wilson", "NYJ", "Knee", "OUT"],
];

function isoAgo(hours: number, now: number) {
  return new Date(now - hours * HOUR).toISOString();
}

function dayKey(ms: number) {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}_${pad(d.getUTCMonth() + 1)}_${pad(d.getUTCDate())}`;
}

export function prodGames(league: League, count: number, now = Date.now()) {
  const teams = TEAMS[league];
  return Array.from({ length: count }, (_, i) => {
    const away = teams[(i * 2) % teams.length];
    const home = teams[(i * 2 + 1) % teams.length];
    const gameTime = now + (6 + i * 3) * HOUR;
    return {
      id: `${league}_${dayKey(gameTime)}_${away}_${home}`,
      league,
      home_team: home,
      away_team: away,
      home_team_name: null,
      away_team_name: null,
      status: "scheduled",
      game_time: new Date(gameTime).toISOString(),
      home_score: null,
      away_score: null,
      open_spread: -3.5,
      open_total: 44.5,
      created_at: isoAgo(48, now),
      updated_at: isoAgo(1, now),
      source_game_id: `${league.toLowerCase()}-${i}`,
    };
  });
}

function base(league: League, id: string, hoursAgo: number, now: number) {
  const t = isoAgo(hoursAgo, now);
  return {
    id,
    league,
    action_note: null,
    lineup_status: null,
    weather_note: null,
    betting_relevance: true,
    fantasy_relevance: false,
    urgency_label: "WATCH",
    urgency_reason: "Actionable signal — monitor for confirmation or market movement",
    score_explanation: "Ranked Watchlist (60/100).",
    breakdown: { confidenceScore: 17, sourceQualityScore: 12, marketImpactScore: 11, recencyBonus: 12, relevanceScore: 8, contextScore: 0, rawBeforeMods: 60 },
    raw_event_ids: [`raw-${id}`],
    signal_time: t,
    created_at: t,
    updated_at: t,
    first_seen_at: t,
    outcome_id: null,
    alerted_at: null,
    is_archived: 0,
    settlement_expired: 0,
    graded_side: null,
  };
}

/** A single-source sportsbook line move on one of `games`, as the odds feed writes it. */
export function prodLineMove(league: League, game: ReturnType<typeof prodGames>[number], i: number, now = Date.now()) {
  const market = i % 2 === 0 ? "spread" : "total";
  const open = market === "spread" ? 12.5 - (i % 5) : 44.5 + (i % 7);
  const current = open - (i % 3 === 0 ? 3 : 1);
  const team = game.home_team;
  return {
    ...base(league, `${league.toLowerCase()}-move-${i}`, 2 + i * 0.5, now),
    game_id: game.id,
    signal_type: "line_move",
    headline: market === "spread" ? `${team}: +${open} → +${current} — market movement` : `${game.away_team} @ ${team} total ${open} → ${current} — market movement`,
    body: `Line moved ${(open - current).toFixed(1)} points down from open. `,
    why_it_matters: "Market movement may be reacting to new sports context before full public confirmation.",
    team,
    player: null,
    matchup: `${game.away_team} @ ${team}`,
    sources: [{ name: i % 2 ? "FanDuel" : "DraftKings", type: "sportsbook" }],
    source_count: 1,
    verdict: "likely",
    confidence: 84,
    confirmation_strength: "Corroborated",
    trust_label: "Developing",
    line_movement: { open, current, delta: open - current, direction: "down" },
    injury_designation: null,
    injury_designation_source: null,
    score: 68,
    score_band: "Strong",
    market,
    line_move_first_received_at: isoAgo(2 + i * 0.5, now),
  };
}

/** An ESPN structured injury designation: one source, no game id. */
export function prodInjury(league: League, i: number, now = Date.now()) {
  const [player, team, part, designation] = INJURED[i % INJURED.length];
  return {
    ...base(league, `${league.toLowerCase()}-injury-${i}`, 1 + i, now),
    game_id: null,
    signal_type: "injury_update",
    headline: `${player} (${part}) — ${designation}`,
    body: designation.toLowerCase(),
    why_it_matters: `${player} availability affects ${team} game planning.`,
    team,
    player,
    matchup: null,
    sources: [{ name: `ESPN ${league}`, type: "sports_api" }],
    source_count: 1,
    verdict: "confirmed",
    confidence: 84,
    confirmation_strength: "Corroborated",
    trust_label: "Corroborated",
    line_movement: null,
    injury_designation: designation,
    injury_designation_source: `api:espn:${league}:payload.designation`,
    fantasy_relevance: true,
    score: 60.8,
    score_band: "Watchlist",
    market: null,
    line_move_first_received_at: null,
  };
}

/** An MLB roster transaction (IL placement), no game id. */
export function prodTransaction(i: number, now = Date.now()) {
  const players = ["Mookie Betts", "Aaron Judge", "Rafael Devers", "Yordan Alvarez", "Ronald Acuna Jr.", "Manny Machado", "Julio Rodriguez", "Bo Bichette"];
  const team = TEAMS.MLB[i % TEAMS.MLB.length];
  const player = players[i % players.length];
  return {
    ...base("MLB", `mlb-transaction-${i}`, 2 + i, now),
    game_id: null,
    signal_type: "transaction",
    headline: `${team} placed ${player} on the 10-day injured list`,
    body: `${team} placed ${player} on the 10-day injured list.`,
    why_it_matters: `${player} leaves the ${team} active roster.`,
    team,
    player,
    matchup: null,
    sources: [{ name: "MLB StatsAPI", type: "sports_api" }],
    source_count: 1,
    verdict: "confirmed",
    confidence: 80,
    confirmation_strength: "Corroborated",
    trust_label: "Corroborated",
    line_movement: null,
    injury_designation: null,
    injury_designation_source: null,
    score: 55,
    score_band: "Watchlist",
    market: null,
    line_move_first_received_at: null,
  };
}

export const INJURED_PLAYERS = INJURED.map(([player]) => player);

/** NFL as on prod: 42 line moves over 10 games + 8 gameless injuries. */
export function prodNflPayload(now = Date.now()) {
  const games = prodGames("NFL", 10, now);
  const moves = Array.from({ length: 42 }, (_, i) => prodLineMove("NFL", games[i % games.length], i, now));
  const injuries = Array.from({ length: 8 }, (_, i) => prodInjury("NFL", i, now));
  return { games, signals: [...moves, ...injuries] };
}

/** CFB with the NFL mix (the brief's fixture), and CFB as on prod: line moves only. */
export function prodCfbPayload(opts: { injuries: boolean }, now = Date.now()) {
  const games = prodGames("CFB", 10, now);
  const moves = Array.from({ length: opts.injuries ? 42 : 50 }, (_, i) => prodLineMove("CFB", games[i % games.length], i, now));
  const injuries = opts.injuries ? Array.from({ length: 8 }, (_, i) => ({ ...prodInjury("CFB", i, now), team: games[i % games.length].home_team })) : [];
  return { games, signals: [...moves, ...injuries] };
}

/** MLB as on prod: gameless transactions + injuries. */
export function prodMlbPayload(now = Date.now()) {
  const games = prodGames("MLB", 10, now);
  const transactions = Array.from({ length: 30 }, (_, i) => prodTransaction(i, now));
  const injuries = Array.from({ length: 8 }, (_, i) => ({ ...prodInjury("MLB", i, now), team: TEAMS.MLB[i % TEAMS.MLB.length] }));
  return { games, signals: [...injuries, ...transactions] };
}
