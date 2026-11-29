import { computeCanonicalHash } from "./canonical-hash";
import type { SituationConfidenceInput } from "./situations-confidence";
import type { NormalizedEvent, SituationSport, SituationType } from "./situations-contract";
import type { League, LiveSignal, RawEvent } from "./types";
import { normalizeSituationTokens } from "./situations-hash";

/**
 * True when an event names no team and no player, after the same token
 * normalization the situation id hashes. Such an event's id depends only on
 * (league, type, fingerprint), so every one of them of a type shares a bucket.
 */
export function isKeylessSituationEvent(event: Pick<NormalizedEvent, "teams" | "players">): boolean {
  return normalizeSituationTokens(event.teams).length === 0 && normalizeSituationTokens(event.players).length === 0;
}

export function rawEventToNormalizedEvent(raw: RawEvent, signal: LiveSignal): NormalizedEvent {
  const payload = raw.payload as Record<string, any>;
  const teams = normalizeTeams([
    raw.team,
    payload.team,
    payload.home_team,
    payload.away_team,
    ...teamsFromMatchup(payload.matchup ?? signal.matchup),
  ]);
  // Player identity feeds player_overlap (the matcher's largest factor). The
  // regex extractor only resolves a name on ~20% of team-official RSS injury
  // headlines; when it misses, fall back to the roster-gazetteer's
  // player_candidate so those headlines can still contribute player_overlap and
  // confirm an existing situation. Pure fallback — a successful regex/payload
  // extraction always wins, so this can only ADD players where there were none,
  // never change or drop an existing one (monotonic: cannot lower a match).
  const players = (() => {
    const fromRegex = normalizePlayers([raw.player, payload.player, payload.player_name]);
    if (fromRegex.length > 0) return fromRegex;
    return normalizePlayers([raw.player_candidate]);
  })();
  const situationType = situationTypeFromRaw(raw);
  const semanticFingerprint = semanticFingerprintFor(raw, signal, situationType);
  const seed = {
    raw_event_id: raw.id,
    source_id: raw.source_id,
    league: raw.league,
    game_id: raw.game_id,
    team: raw.team,
    player: raw.player,
    event_type: raw.event_type,
    semantic_fingerprint: semanticFingerprint,
    received_at: raw.received_at,
  };

  return {
    normalized_event_id: `ne_${computeCanonicalHash(seed).slice(0, 24)}`,
    raw_event_id: raw.id,
    source_id: raw.source_id,
    source_type: raw.source_type,
    sport: sportForLeague(raw.league),
    league: raw.league,
    game_id: raw.game_id,
    teams,
    players,
    event_type: raw.event_type,
    situation_type: situationType,
    semantic_fingerprint: semanticFingerprint,
    occurred_at: payload.occurred_at ?? payload.event_time ?? raw.created_at,
    received_at: raw.received_at,
    summary: signal.headline || signal.body || `${raw.event_type} event`,
    market_context: signal.line_movement
      ? {
          market: payload.market ?? "spread",
          open: signal.line_movement.open,
          current: signal.line_movement.current,
          delta: signal.line_movement.delta,
          direction: signal.line_movement.direction,
          sportsbook: payload.sportsbook ?? null,
        }
      : undefined,
    roster_context: {
      position: payload.position ?? null,
      starter: payload.starter ?? payload.is_starter ?? null,
      depth_chart_role: payload.depth_chart_role ?? payload.role ?? null,
      replacement_player: payload.replacement_player ?? null,
    },
    payload: {
      raw_payload: payload,
      signal_id: signal.id,
      signalId: signal.id,
      signal_lineage: {
        signalId: signal.id,
        rawEventId: raw.id,
        sourceEventId: raw.source_id,
        lineageStatus: "signal_linked",
      },
      signal_type: signal.signal_type,
      signal_verdict: signal.verdict,
      trust_label: signal.trust_label,
      score_band: signal.score_band,
      confidence: signal.confidence,
    },
  };
}

/**
 * ESPN athlete id that pairs with the player name the adapter resolved above.
 * Mirrors the same fallback precedence as `players` in rawEventToNormalizedEvent:
 * a successful regex/payload extraction has no roster match, so it carries no id
 * (returns null); only when the regex path is empty AND the roster gazetteer wrote
 * a player_candidate do we pass its espn_id through. Deliberately kept OUT of the
 * NormalizedEvent — that object is embedded verbatim in the append-only situation
 * event payload and hashed into replay_hash, so it must stay identity-stable. The
 * id rides to the Situation record instead (see evolveCanonicalSituation).
 */
export function playerEspnIdFromRaw(raw: RawEvent): string | null {
  const payload = raw.payload as Record<string, any>;
  const fromRegex = normalizePlayers([raw.player, payload.player, payload.player_name]);
  if (fromRegex.length > 0) return null;
  return raw.player_candidate ? (raw.player_candidate_espn_id ?? null) : null;
}

/**
 * Jersey number that pairs with the roster-matched player name, carried parallel
 * to {@link playerEspnIdFromRaw}. Same fallback precedence: only a roster
 * player_candidate (no regex extraction) carries a jersey; a regex/payload
 * extraction has no roster match and so no jersey (returns null). Like the
 * espn_id, it is a display passenger kept OFF the hashed NormalizedEvent and
 * rides to the Situation record instead.
 */
export function playerJerseyFromRaw(raw: RawEvent): string | null {
  const payload = raw.payload as Record<string, any>;
  const fromRegex = normalizePlayers([raw.player, payload.player, payload.player_name]);
  if (fromRegex.length > 0) return null;
  return raw.player_candidate ? (raw.player_candidate_jersey ?? null) : null;
}

export function confidenceInputFromRawEvent(raw: RawEvent, signal: LiveSignal, validatorAgreement = 0): SituationConfidenceInput {
  const payload = raw.payload as Record<string, any>;
  const sourceCount = Math.max(signal.source_count, Number(payload.source_count ?? 1));
  const confirmation = String(signal.confirmation_strength ?? payload.confirmation ?? "").toLowerCase();
  const sourceTypes = Array.isArray(payload.source_types) ? payload.source_types.map(String) : signal.sources.map((source) => source.type);
  const consensus = confirmation.includes("consensus");
  // League-tier official data (league_api, team/official feeds, MLB StatsAPI, ESPN NBA) — weight 3.0 in scorer.ts.
  const leagueTierOfficial =
    sourceTypes.some((source) => /official|league|team|statsapi|espn/i.test(source)) ||
    consensus ||
    signal.verdict === "confirmed";
  // sports_api-tagged feeds (ESPN structured NFL/CFB injuries + transactions) are verified-official too,
  // but weighted 2.0 vs league_api's 3.0 in scorer.ts — credit them at a lower cap so the trust tier is
  // preserved instead of erased. Previously these matched nothing here and earned official_confirmation: 0.
  const sportsApiOfficial = sourceTypes.some((source) => /sports_api/i.test(source));
  const lineDelta = signal.line_movement?.delta ?? Number(payload.line_delta ?? 0);
  const freshness = freshnessScore(raw.received_at, new Date(raw.received_at).toISOString());
  const confidenceBase = Math.max(0, Math.min(100, signal.confidence));

 
  return {
    source_reliability: Math.min(22, Math.max(8, confidenceBase * 0.22)),
    independent_confirmations: Math.min(18, Math.max(0, (sourceCount - 1) * 6 + (confirmation.includes("corroborated") ? 4 : 0))),
    market_alignment: Math.min(16, Math.abs(lineDelta) * 4 + (signal.betting_relevance ? 2 : 0)),
    validator_agreement: validatorAgreement,
    official_confirmation: leagueTierOfficial
      ? Math.min(20, consensus ? 18 : 12)
      : sportsApiOfficial
        ? Math.min(14, consensus ? 12 : 8)
        : 0,
    freshness,
    contradiction_penalty: signal.verdict === "contradicted" ? 30 : Number(payload.contradiction_penalty ?? 0),
    computed_at: raw.received_at,
    // Drives the non-market factor-cap profile in computeSituationConfidence (market_alignment is inapplicable
    // to injury/roster/lineup news; its cap is reallocated to official_confirmation).
    situation_type: situationTypeFromRaw(raw),
  };
}

function sportForLeague(league: League): SituationSport {
  if (league === "MLB") return "baseball";
  if (league === "NBA") return "basketball";
  return "football";
}

function situationTypeFromRaw(raw: RawEvent): SituationType {
  switch (raw.event_type) {
    case "injury_update": return "injury";
    case "lineup_confirm":
    case "lineup_change": return "lineup";
    case "line_move":
    case "odds_open": return "market";
    case "weather_update": return "weather";
    case "transaction": return "roster";
    case "scheme_note": return "scheme";
    default: return "operator_note";
  }
}

function semanticFingerprintFor(raw: RawEvent, signal: LiveSignal, situationType: SituationType): string {
  const payload = raw.payload as Record<string, any>;
  const pieces = [
    situationType,
    raw.event_type,
    raw.player,
    raw.team,
    payload.designation,
    payload.status,
    payload.body_part,
    payload.injury,
    payload.transaction_type,
    payload.market,
    payload.conditions,
    signal.injury_designation,
    signal.lineup_status,
  ];
  return pieces.filter(Boolean).join(" ");
}

function normalizeTeams(values: readonly unknown[]): string[] {
  return Array.from(new Set(values.map((value) => String(value ?? "").trim().toUpperCase()).filter(Boolean))).sort();
}

function normalizePlayers(values: readonly unknown[]): string[] {
  return Array.from(new Set(values.map((value) => String(value ?? "").trim()).filter(Boolean))).sort();
}

function teamsFromMatchup(matchup: unknown): string[] {
  if (!matchup || typeof matchup !== "string") return [];
  return matchup.split(/\s+@\s+|\s+vs\.?\s+/i).map((team) => team.trim()).filter(Boolean);
}

function freshnessScore(occurredAt: string, receivedAt: string): number {
  const occurred = Date.parse(occurredAt);
  const received = Date.parse(receivedAt);
  if (!Number.isFinite(occurred) || !Number.isFinite(received)) return 6;
  const hours = Math.max(0, Math.abs(received - occurred) / 36e5);
  if (hours <= 1) return 10;
  if (hours <= 6) return 8;
  if (hours <= 24) return 5;
  return 2;
}
