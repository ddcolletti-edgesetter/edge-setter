/**
 * Edge Setter — The Odds API Adapter  (Sprint 7)
 *
 * Source: https://the-odds-api.com
 * Free tier: 500 requests/month.
 * Env: THE_ODDS_API_KEY
 *
 * Fetches spreads + totals + h2h for all four leagues (NBA, MLB, NFL, CFB —
 * see SPORT_KEYS). Normalizes each game into:
 *   1. A Game record (upserted to games table)
 *   2. A RawEvent of type "line_move" (if line changed) or "odds_open" (new game)
 *
 * CADENCE — two separate limits, and the second is the binding one:
 *   - the standard ingestion cycle ATTEMPTS this every 15 minutes, during
 *     active hours only (ingestion.ts: STANDARD_INTERVAL_MS, isActiveHours);
 *   - shouldSkipOddsFetch then throttles to at most one SUCCESSFUL fetch per
 *     ODDS_MIN_INTERVAL_MIN, default **60** minutes, per league.
 *
 * So the real cadence is hourly per league, not 15-minutely, and one fetch
 * covers that league's whole slate. That is why the last pre-kickoff snapshot
 * can be up to ~60 minutes old, and why the staleness is CORRELATED across
 * every game kicking off at the same time rather than averaging out. Anything
 * that calls the newest pre-kickoff snapshot a "closing line" is overstating
 * it by up to an hour.
 */

import { resolveGameTeamCodes } from "../odds-team-codes";
import { upsertGame, touchGameSchedule, getGame, insertRawEvent, insertOddsSnapshot, getOddsFetchState, recordOddsFetchState, type OddsFetchState } from "../store";
import { ODDS_FEED_SOURCE_KEY, type League } from "../types";
import { canonicalGameId } from "../canonical-game-id";
import { resolveObservedOpener, rebaselineGameOpen, logRebaseline, oddsOpenRebaselineDays, oddsOpenRebaselineEnabled } from "../odds-open-rebaseline";

const API_KEY = process.env.THE_ODDS_API_KEY ?? "";
const BASE_URL = "https://api.the-odds-api.com/v4";

/* ─── Persistent throttle + quota guard ───────────────────────
 *
 * The 20K-credit plan was burning ~34k credits/month: every /odds call costs 3
 * credits (spreads,totals,h2h × us region) and we fired 4 leagues every 15 min
 * plus on every boot, then kept hammering 401s once the quota ran dry. This guard
 * throttles each league to at most once per ODDS_MIN_INTERVAL_MIN and stops
 * calling entirely for the rest of the UTC month once credits are exhausted
 * (credits reset on the 1st at 00:00 UTC). State lives in SQLite so the frequent
 * Render restarts don't reset it.
 */

/** Minimum minutes between successful odds fetches per league (env-tunable). */
function oddsMinIntervalMin(): number {
  const v = Number(process.env.ODDS_MIN_INTERVAL_MIN);
  return Number.isFinite(v) && v > 0 ? v : 60;
}

/** True when `iso` falls in the same UTC year+month as `now` (credit-reset boundary). */
function sameUTCMonth(iso: string, now: Date): boolean {
  const d = new Date(iso);
  return d.getUTCFullYear() === now.getUTCFullYear() && d.getUTCMonth() === now.getUTCMonth();
}

/**
 * Decide whether to skip an odds fetch for a league, given its persisted state.
 * Pure + exported so the skip rules can be unit-tested without a DB or network.
 *
 * Skip when:
 *   a) the last success was within `minIntervalMin` minutes (throttle), or
 *   b) last_remaining is known and < 3 and the last attempt was this UTC month
 *      (out of credits — they only reset on the 1st at 00:00 UTC), or
 *   c) the last status was 401 and the last attempt was this UTC month.
 */

/**
 * The odds feed's independence key. the-odds-api aggregates many bookmakers
 * and the adapter names whichever one it picked (pinnacle, else the first),
 * which changes between polls. Evidence dedupe used to key on that name, so
 * one feed read as two sources (FanDuel then DraftKings) and took the +3
 * corroboration bump: on 2026-11-29 NBA ORL-DET printed "Consensus forming"
 * from this feed alone.
 */
export { ODDS_FEED_SOURCE_KEY };

export function oddsFeedSource(bm: { key: string; title: string }) {
  return { key: ODDS_FEED_SOURCE_KEY, name: bm.title, type: "sportsbook", bookmaker: bm.key };
}

export function shouldSkipOddsFetch(
  state: OddsFetchState | null | undefined,
  now: Date,
  minIntervalMin: number,
): { skip: boolean; reason?: string } {
  if (!state) return { skip: false };

  // a) throttle window since last SUCCESS
  if (state.last_success_at) {
    const ageMs = now.getTime() - new Date(state.last_success_at).getTime();
    if (ageMs >= 0 && ageMs < minIntervalMin * 60_000) {
      return { skip: true, reason: `throttled — last success ${Math.round(ageMs / 60_000)}m ago (< ${minIntervalMin}m)` };
    }
  }

  // b) low remaining credits, same UTC month as the last attempt
  if (
    state.last_remaining !== null && state.last_remaining !== undefined && state.last_remaining < 3 &&
    state.last_attempt_at && sameUTCMonth(state.last_attempt_at, now)
  ) {
    return { skip: true, reason: `low credits — ${state.last_remaining} remaining this UTC month` };
  }

  // c) out of credits (401), same UTC month as the last attempt
  if (state.last_status === 401 && state.last_attempt_at && sameUTCMonth(state.last_attempt_at, now)) {
    return { skip: true, reason: `out of credits — last call returned 401 this UTC month` };
  }

  return { skip: false };
}

// Betting key numbers — thresholds where public/sharp behavior shifts sharply.
// Same list the client scorer uses (client/src/lib/signalScorer.ts scoreMarketImpact),
// applied identically so a signal scores the same on server and client. A line move
// that crosses one of these sets crossed_key_number on the payload, which the scorer
// reads (buildScoreInputs -> ScoreInputs.crossedKeyNumber) for a +3 market bonus.
const KEY_NUMBERS = [3, 3.5, 6.5, 7, 10, 10.5, 14];

export function crossesKeyNumber(open: number, current: number): boolean {
  const o = Math.abs(open);
  const c = Math.abs(current);
  return KEY_NUMBERS.some((kn) => (o < kn && c >= kn) || (o > kn && c <= kn));
}

/* Sport keys for The Odds API */
const SPORT_KEYS: Record<League, string> = {
  NBA: "basketball_nba",
  MLB: "baseball_mlb",
  NFL: "americanfootball_nfl",
  CFB: "americanfootball_ncaaf",
};

/* ─── Kickoff guard ──────────────────────────────────────────────────
 *
 * Once a game has started, the books are pricing the game IN PLAY. This
 * adapter used to keep ingesting that: a snapshot every cycle, the five market
 * columns on the games row overwritten, and a line_move event per move. All
 * three are read back later as if they were pre-game market information.
 *
 * The damage is in settlement. getClosingSnapshot() is "newest snapshot for
 * this game", with no game_time bound, so a line_move signal's closing line
 * was whatever the book had mid-game — and `hit = clv > 0` then graded every
 * signal on the game against that one number, so they all lost together.
 * Measured on prod: of 258 CFB outcomes in the published record, 172 had a
 * closing snapshot after kickoff and 154 of those carried a non-null clv.
 * games.spread_line / total_line feed favoriteCovers() and the weather branch,
 * so injury, lineup and weather grading were reading in-play numbers too.
 *
 * So: after commence_time we write nothing that grading reads. The game row
 * still tracks status, because that is a schedule fact rather than a market
 * one. It does NOT re-point source_game_id: upsertGame treats that column as
 * insert-only, and the post-kickoff path must never write more than the
 * pre-kickoff path does (see touchGameSchedule).
 *
 * NOT MLB BY DEFAULT — and the reason is thinner than it first looks.
 *
 * canonicalGameId is LEAGUE_DATE_AWAY_HOME with no game number, so a
 * doubleheader really does collapse both games onto one row. But `started` is
 * computed per FEED ENTRY, not per row: once game 1 starts, its entry freezes
 * while game 2's entry — still pre-kickoff — keeps writing, so game 2 does not
 * lose its pre-game market data. The id collapse is a PRE-EXISTING defect that
 * the guard neither creates nor worsens; if anything it stops game 1's in-play
 * prices from landing on the shared row while game 2 is still pre-game.
 *
 * What ingestMLBSchedule (mlb-statsapi.ts) does is NOT a competing write. It
 * names all five market columns plus open_spread/open_total in its upsertGame
 * call, but every value is `existing?.<col> ?? null` — a read-then-write-back
 * of what is already stored. It is idempotent with respect to those columns
 * and never introduces a price of its own, so it would echo frozen pre-game
 * values rather than undo a guard.
 *
 * The actual reason MLB is out of the default is that it is UNTESTED here:
 * nothing exercises the guard against a live MLB slate, and the shared-row
 * collapse makes MLB market data ambiguous for independent reasons, so the
 * benefit cannot be verified from this branch. Unguarded is the conservative
 * default, not a claim that guarding it would break.
 *
 * Turning it on needs NO code change: ODDS_KICKOFF_GUARD_LEAGUES already takes
 * MLB, and the MLB postseason schedules no doubleheaders, so the id collapse is
 * dormant in exactly that window. The liability is that OddsAPIGame carries no
 * season-phase field, so this is a dated MANUAL setting — left set into spring
 * 2027 it applies during regular-season doubleheaders again.
 *
 * The time source is the FEED's commence_time, not games.game_time: the stored
 * column is not updated on conflict (see upsertGame) so it can be stale, and
 * the feed is authoritative for reschedules. That makes the predicate
 * deliberately NON-MONOTONIC — a postponed game whose commence_time moves
 * later starts writing again, which is what we want — so `started` is
 * recomputed every cycle and never persisted.
 *
 * A delayed start (weather) is frozen at the SCHEDULED time: the feed leaves
 * commence_time alone through a delay, and a bettor at signal time could not
 * have known about the delay either.
 */
const kickoffGuardEnabled = () => process.env.ODDS_KICKOFF_GUARD !== "0";

/** Every league this adapter has a sport key for — the only valid env tokens. */
const KICKOFF_GUARD_KNOWN_LEAGUES: ReadonlySet<string> = new Set(Object.keys(SPORT_KEYS));

/**
 * The guarded leagues, parsed from ODDS_KICKOFF_GUARD_LEAGUES.
 *
 * Both failure modes below leave the guard NARROWER than whoever set the
 * variable meant, and neither is visible from the dashboard, so both are
 * logged. Not reached at all when ODDS_KICKOFF_GUARD=0 (see
 * kickoffGuardActiveFor): with the whole guard off the scope is moot and the
 * warning would be noise.
 */
const kickoffGuardLeagues = (): ReadonlySet<string> => {
  const raw = process.env.ODDS_KICKOFF_GUARD_LEAGUES;

  // `??` does not catch "". Clearing the VALUE in Render's env editor rather
  // than deleting the row leaves an empty string, which splits to [""],
  // filters to nothing, and switches the guard off for every league while the
  // variable still reads as set in the dashboard. That is the one
  // misconfiguration that looks like the default and behaves like
  // ODDS_KICKOFF_GUARD=0, so it does not get to be silent.
  if (raw !== undefined && raw.trim() === "") {
    console.warn(
      `[odds-api] ODDS_KICKOFF_GUARD_LEAGUES is set but empty — kickoff guard OFF for every league. ` +
      `Delete the variable to restore the default (CFB,NFL,NBA), or set ODDS_KICKOFF_GUARD=0 if that was the intent.`,
    );
  }

  const tokens = (raw ?? "CFB,NFL,NBA")
    .split(",")
    .map((part) => part.trim().toUpperCase())
    .filter(Boolean);

  // A token that is not a league name can never match one, so it is inert
  // rather than wrong: "CFB,NHL" guards CFB, and a transposed "CBF" guards
  // NOTHING while still looking like a deliberate narrowing. Name what was
  // dropped, and what survived.
  const unknown = tokens.filter((token) => !KICKOFF_GUARD_KNOWN_LEAGUES.has(token));
  if (unknown.length > 0) {
    const kept = tokens.filter((token) => KICKOFF_GUARD_KNOWN_LEAGUES.has(token));
    console.warn(
      `[odds-api] ODDS_KICKOFF_GUARD_LEAGUES has unrecognised league(s) ${unknown.join(",")} — ignored. ` +
      `Valid values: ${[...KICKOFF_GUARD_KNOWN_LEAGUES].join(", ")}. ` +
      `Guarding: ${kept.join(",") || "(nothing)"}.`,
    );
  }

  return new Set(tokens);
};

/**
 * Is the guard active for this league at all? Resolved ONCE per cycle and
 * passed down, rather than re-read per game: the league set was being rebuilt
 * (env split + new Set) for every game in the slate, ~130 times a cycle on
 * CFB. Still read per CYCLE, not per process, so an env change takes effect on
 * the next fetch.
 */
export function kickoffGuardActiveFor(league: League): boolean {
  return kickoffGuardEnabled() && kickoffGuardLeagues().has(league);
}

/**
 * A trailing UTC designator (`Z`) or a numeric offset (`+hh:mm` / `-hh:mm`).
 *
 * The colon is REQUIRED, matching the ES spec's simplified ISO format rather
 * than the wider ISO 8601 basic form. A `+0000` this feed has never sent takes
 * the warn-and-ingest path below, which IS the pre-guard behaviour, so the
 * strictness costs a log line and nothing else. A bare `YYYY-MM-DD` also fails
 * it: that form is parsed as UTC, but a commence_time carrying no clock is not
 * a kickoff worth comparing a cycle clock against.
 */
const HAS_TZ_DESIGNATOR = /(?:Z|[+-]\d{2}:\d{2})$/i;

/**
 * Has this game already started, as of one timestamp for the whole cycle?
 *
 * A commence_time that is unparseable, or that parses but carries no timezone
 * designator, fails OPEN — it ingests exactly as before and warns, with a
 * different message for each. Failing closed would be better for grading
 * integrity but would silently stop all odds ingestion if the feed's date
 * format ever changed, which is the worse failure of the two.
 */
function kickoffPassed(
  league: League,
  commenceTime: string,
  cycleNowMs: number,
  guardActive: boolean,
): boolean {
  if (!guardActive) return false;

  const kickoffMs = Date.parse(commenceTime);
  if (!Number.isFinite(kickoffMs)) {
    console.warn(`[odds-api] ${league} unparseable commence_time "${commenceTime}" — kickoff guard inactive for this game`);
    return false;
  }

  // Checked AFTER the parse, so each warning stays specific: junk reports as
  // unparseable, and this one fires only for a value that DOES parse but whose
  // instant we would be guessing.
  //
  // Date.parse of a date-TIME with no offset is LOCAL time per the ES spec
  // (only date-ONLY forms default to UTC). So "2026-10-08T19:00:00" is read in
  // the host's zone: right by accident on a UTC Render box, and wrong by the
  // host offset anywhere else — west of UTC in the direction that makes a
  // started game look unstarted. The request asks for dateFormat=iso and the
  // feed sends a trailing Z, so a value with no designator means the feed
  // changed shape, and guessing a zone for it would be inventing the answer.
  if (!HAS_TZ_DESIGNATOR.test(commenceTime.trim())) {
    console.warn(`[odds-api] ${league} commence_time "${commenceTime}" has no timezone designator (expected a trailing Z or ±hh:mm) — kickoff guard inactive for this game`);
    return false;
  }

  return cycleNowMs >= kickoffMs;
}

export interface OddsAPIGame {
  id: string;
  sport_key: string;
  sport_title: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  bookmakers: OddsAPIBookmaker[];
}

interface OddsAPIBookmaker {
  key: string;
  title: string;
  markets: OddsAPIMarket[];
}

interface OddsAPIMarket {
  key: "spreads" | "totals" | "h2h";
  outcomes: OddsAPIOutcome[];
}

interface OddsAPIOutcome {
  name: string;
  price: number;  // American odds for h2h; decimal for spreads
  point?: number; // spread/total value
}

/* ─── Fetch odds for a league ─────────────────────────────── */

interface FetchOddsResult {
  games: OddsAPIGame[];
  status: number;             // HTTP status; 0 on a network/transport error
  remaining: number | null;   // x-requests-remaining header, if present
}

export async function fetchOdds(league: League): Promise<FetchOddsResult> {
  if (!API_KEY) {
    throw new Error("THE_ODDS_API_KEY is not set — odds fetch skipped");
  }

  const sportKey = SPORT_KEYS[league];
  const url = `${BASE_URL}/sports/${sportKey}/odds/?apiKey=${API_KEY}&regions=us&markets=spreads,totals,h2h&oddsFormat=american&dateFormat=iso`;

  const parseInt10 = (v: string | null): number | null => {
    if (v === null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  try {
    const resp = await fetch(url);
    const remaining = parseInt10(resp.headers.get("x-requests-remaining"));
    if (!resp.ok) {
      console.error(`[odds-api] HTTP ${resp.status} for ${league}. Remaining quota: ${remaining}`);
      return { games: [], status: resp.status, remaining };
    }
    const used = resp.headers.get("x-requests-used");
    const last = resp.headers.get("x-requests-last");
    console.log(`[odds-api] ${league} fetched. Remaining: ${remaining} · used: ${used} · last: ${last}`);
    return { games: (await resp.json()) as OddsAPIGame[], status: resp.status, remaining };
  } catch (err: any) {
    console.error(`[odds-api] Fetch error for ${league}:`, err.message);
    return { games: [], status: 0, remaining: null };
  }
}

/* ─── Normalize & ingest ──────────────────────────────────── */

export async function ingestOdds(league: League): Promise<{ games: number; events: number }> {
  // Persistent throttle + quota guard — skip the call entirely when we're inside
  // the throttle window or out of credits for the month (see shouldSkipOddsFetch).
  const now = new Date();
  const priorState = getOddsFetchState(league);
  const decision = shouldSkipOddsFetch(priorState, now, oddsMinIntervalMin());
  if (decision.skip) {
    console.log(`[odds-api] ${league} skipped: ${decision.reason}`);
    return { games: 0, events: 0 };
  }

  const result = await fetchOdds(league);

  // Record the attempt outcome so the throttle survives restarts. last_success_at
  // only advances on a 2xx; otherwise we carry the prior value forward.
  const nowIso = now.toISOString();
  const ok = result.status >= 200 && result.status < 300;
  recordOddsFetchState({
    league,
    last_success_at: ok ? nowIso : (priorState?.last_success_at ?? null),
    last_attempt_at: nowIso,
    last_remaining: result.remaining ?? priorState?.last_remaining ?? null,
    last_status: result.status,
  });

  const apiGames = result.games;
  let gamesUpserted = 0;
  let eventsCreated = 0;
  let gamesFrozen = 0;
  let gamesRebaselined = 0;
  let movesSuppressed = 0;

  // ONE clock for the whole cycle, read AFTER the fetch resolved rather than
  // from the pre-fetch `now` the throttle used. The HTTP round trip sits
  // between the two, and a game that kicks off during it would be judged
  // not-started on a pre-fetch clock and get one in-play snapshot written.
  // Reading it here closes that leak: the clock is never earlier than the
  // moment the prices in hand were received.
  //
  // Still ONE value for the whole loop, not Date.now() per game, so no game
  // can flip across the kickoff boundary midway through and tests have one
  // place to control time from.
  const cycleNowMs = Date.now();

  // Resolved once per cycle — see kickoffGuardActiveFor.
  const guardActive = kickoffGuardActiveFor(league);

  // Also once per cycle. Read here rather than per game so one cycle cannot
  // straddle a change made in the dashboard mid-slate, and so the "off" state
  // is announced exactly once per league per cycle instead of per game.
  const rebaselineEnabled = oddsOpenRebaselineEnabled();
  if (!rebaselineEnabled) {
    console.log(
      `[odds-api] ${league}: opener re-baseline OFF (ODDS_OPEN_REBASELINE=0) — ` +
      `openers frozen as stored, no move suppression`,
    );
  }

  for (const ag of apiGames) {
    // Recomputed every cycle, never persisted — see the kickoff guard notes.
    //
    // Computed BEFORE the bookmaker check on purpose. Books commonly pull
    // every market once a game goes in-play, so a post-kickoff game often
    // arrives with an empty `bookmakers` array — exactly the population this
    // counter exists to show. Counting after the `continue` hid it, and made
    // the log read as "the guard did nothing" on precisely the games that had
    // most certainly started.
    const started = kickoffPassed(league, ag.commence_time, cycleNowMs, guardActive);
    if (started) gamesFrozen++;

    // Pick a consensus bookmaker (prefer pinnacle, then first available)
    const bm = ag.bookmakers.find(b => b.key === "pinnacle") ?? ag.bookmakers[0];
    if (!bm) continue;

    const spreadsMarket = bm.markets.find(m => m.key === "spreads");
    const totalsMarket  = bm.markets.find(m => m.key === "totals");
    const h2hMarket     = bm.markets.find(m => m.key === "h2h");

    // Extract spread
    let spreadLine: number | null = null;
    let spreadTeam: string | null = null;
    if (spreadsMarket) {
      const homeOutcome = spreadsMarket.outcomes.find(o => o.name === ag.home_team);
      if (homeOutcome?.point !== undefined) {
        spreadLine = homeOutcome.point;
        spreadTeam = ag.home_team;
      }
    }

    // Extract total
    const totalLine = totalsMarket?.outcomes.find(o => o.name === "Over")?.point ?? null;

    // Extract moneylines
    const mlHome = h2hMarket?.outcomes.find(o => o.name === ag.home_team)?.price ?? null;
    const mlAway = h2hMarket?.outcomes.find(o => o.name === ag.away_team)?.price ?? null;

    // Both team codes, once, for every column below. A CFB school the hand map
    // lacks gets ESPN's abbreviation, unless this fixture is already stored
    // under its pre-fix mascot-slice codes: then it keeps them, so the game is
    // not re-keyed mid-slate (see odds-team-codes.ts).
    const codes = resolveGameTeamCodes(
      league,
      ag.away_team,
      ag.home_team,
      NAME_TO_CODE,
      (away, home) => getGame(canonicalGameId(league, ag.commence_time, away, home)) !== null,
    );
    // Build canonical game id (shared helper — the one id scheme all leagues use)
    const gameId = canonicalGameId(league, ag.commence_time, codes.away, codes.home);
    // GATE 1 — no in-play snapshot. getClosingSnapshot() is "newest row for
    // this game" with no game_time bound, so one of these becomes the closing
    // line for every signal on the game.
    if (!started) {
      insertOddsSnapshot({
        game_id: gameId,
        league,
        sportsbook: bm.key,
        spread_line: spreadLine,
        spread_team: spreadTeam ? codes.home : null,
        total_line: totalLine,
        moneyline_home: mlHome,
        moneyline_away: mlAway,
        source_game_id: ag.id,
        // The CYCLE clock, not the write clock. Every snapshot from one fetch
        // is the same observation of the same slate, so they share one
        // snapshot_at instead of fanning out across however long the loop took
        // to reach each game. It is also the exact value kickoffPassed() just
        // judged this game against, so a snapshot can never carry a
        // snapshot_at past a kickoff the guard called pre-game — which is what
        // every `snapshot_at` vs `game_time` comparison downstream assumes.
        snapshot_at: new Date(cycleNowMs).toISOString(),
      });
    }

    // Check if game already exists for open_line tracking
    const existing = getGame(gameId);

    // GATE 5 — is the stored opener on the same run of observations as the
    // price in hand? See odds-open-rebaseline.ts for why this is a question at
    // all: open_spread is insert-only, and every future NFL game on prod has
    // an opener from 1 August because that is the cycle the futures were
    // posted on. Subtracting that from a November line produces a double-digit
    // "move" that no one could have bet.
    //
    // Resolved BEFORE the writes below so the verdict is about this cycle's
    // arrival, not about what this cycle is in the middle of storing. Only
    // ever asked on the pre-kickoff path: after kickoff there is no snapshot,
    // no market write and no move, so there is nothing for it to decide.
    // GATE 5 is skippable from the dashboard. `ODDS_OPEN_REBASELINE=0` leaves
    // `opener` null, which is the same state a post-kickoff game is in: no
    // re-baseline write, no suppression, and the two move gates below revert
    // to measuring from whatever is stored. That is exactly main's behaviour.
    const opener = (started || !rebaselineEnabled) ? null : resolveObservedOpener({
      gameId,
      league,
      // The EFFECTIVE opener, matching exactly what the two move gates below
      // compare against (`existing.open_spread ?? existing.spread_line`). A
      // row with a null open_spread but a stored spread_line still measures
      // its move from something, and that something is just as capable of
      // being four months old.
      openSpread: existing?.open_spread ?? existing?.spread_line ?? null,
      openTotal: existing?.open_total ?? existing?.total_line ?? null,
      asOfIso: new Date(cycleNowMs).toISOString(),
      // TAIL, not the whole history, and the division of labour is the point.
      // A hole is a tail gap exactly once — on the cycle that closes it — and
      // that is the cycle where something needs doing. Looking further back
      // every cycle would cost 802ms per CFB slate (measured on 160 games x
      // 2,600 snapshots) to re-derive an answer that cannot have changed, and
      // would quietly rewrite openers that predate this deploy with no
      // operator in the loop. Those older holes are the repair script's job:
      // script/rebaseline-stale-openers.ts, which asks with scope "history",
      // prints what it would do, and writes only on --apply.
      scope: "tail",
    });

    // What happens to the opener turns on whether the league kept being
    // ingested through the hole:
    //
    //   active — the hole is this game's alone, so the stored opener is from a
    //            market we stopped watching. Replace it with the price in hand
    //            and start measuring from there.
    //   silent — our ingester was down. The opener may well still be the real
    //            one; we simply cannot say what the market did meanwhile. Keep
    //            it, and say so.
    //
    // Either way no move goes out on the cycle that CROSSES the hole, because
    // the only delta available there is measured across it. `suppressMove` is
    // the crossing, not the hole: a hole stays in the history forever, and
    // suppressing on its mere presence would silence the game until kickoff.
    const suppressMove = opener?.suppressMove === true;

    // GATE 2 — the games row. Before kickoff, unchanged. After kickoff, the
    // conflict updates status and nothing else; the five market columns keep
    // their pre-game values (or stay NULL, if this game was first seen after
    // it started), and source_game_id keeps whatever the insert put there.
    if (started) {
      touchGameSchedule({
        id: gameId,
        league,
        home_team: codes.home,
        away_team: codes.away,
        // The feed's own names, stored beside the codes shortCode() derives
        // from them. For 88 of 136 FBS teams that code is a slice of the
        // MASCOT ("Rice Owls" -> "OWL"), and 16 of those slices are shared by
        // more than one school, so the name cannot be recovered from the code
        // afterwards. Display only; nothing reads it back for grading or
        // matching. Passed on the post-kickoff path too, because a team's name
        // is not market data.
        home_team_name: ag.home_team,
        away_team_name: ag.away_team,
        game_time: ag.commence_time,
        status: "scheduled",
        source_game_id: ag.id,
      });
    } else {
      upsertGame({
        id: gameId,
        league,
        home_team: codes.home,
        away_team: codes.away,
        // See the touchGameSchedule call above. This is the only writer in the
        // pipeline that has a full team name in hand for every league.
        home_team_name: ag.home_team,
        away_team_name: ag.away_team,
        game_time: ag.commence_time,
        status: "scheduled",
        spread_line: spreadLine,
        spread_team: spreadTeam ? codes.home : null,
        total_line: totalLine,
        moneyline_home: mlHome,
        moneyline_away: mlAway,
        // Preserve open lines from first ingest
        open_spread: existing?.open_spread ?? spreadLine,
        open_total:  existing?.open_total  ?? totalLine,
        home_score: null,
        away_score: null,
        source_game_id: ag.id,
      });
    }
    gamesUpserted++;

    // The one audited exception to the insert-only rule on open_spread /
    // open_total. AFTER upsertGame, never instead of it: upsertGame's
    // ON CONFLICT clause still does not name either column, so the two writes
    // do not race for the same cell — the first preserves the old opener, the
    // second replaces it, and the invariant that exactly one function other
    // than the INSERT can move these columns stays checkable by grep.
    if (opener?.shouldRebaseline) {
      const result = rebaselineGameOpen(
        gameId,
        // Always the tail gap on this path (scope: "tail"), so the post-gap
        // line is the price this cycle is holding. The `??` is belt and
        // braces against a future caller widening the scope here.
        opener.postGapSpread ?? spreadLine,
        opener.postGapTotal ?? totalLine,
        `observation gap of ${opener.gapDays}d (threshold ${opener.thresholdDays}d), league still ingesting`,
        { nowIso: new Date(cycleNowMs).toISOString(), league, gapDays: opener.gapDays },
      );
      if (result.written) gamesRebaselined++;
    } else if (suppressMove) {
      logRebaseline({
        event: "move_suppressed_unobserved",
        game_id: gameId,
        league,
        status: opener!.status,
        gap_days: opener!.gapDays,
        threshold_days: opener!.thresholdDays,
        gap_from: opener!.gapFrom,
        stored_open_spread: existing?.open_spread ?? null,
        current_spread: spreadLine,
      });
      movesSuppressed++;
    }

    // Detect line move — spread
    // Trigger: line changed this cycle AND cumulative move from open >= 0.5.
    // Comparing to spread_line (previous cycle) misses gradual moves that never
    // jump 0.5 in a single 15-min window but accumulate to a meaningful shift.
    // GATE 3a — an in-play spread move is not a market signal about the game.
    // GATE 5a — neither is a delta measured across a hole we have only just
    // crossed. On the re-baselining verdict the open was replaced with this
    // cycle's own price a few lines up, so the only move left to emit is zero;
    // on the league-silent one the open is genuinely old and the delta across
    // the hole is genuinely unknowable. Both are one cycle, not forever.
    if (!started && !suppressMove && existing && spreadLine !== null && existing.spread_line !== null && spreadLine !== existing.spread_line) {
      const openSpread = existing.open_spread ?? existing.spread_line;
      const deltaFromOpen = Math.abs(spreadLine - openSpread);
      if (deltaFromOpen >= 0.5) {
        insertRawEvent({
          source_id: "the_odds_api",
          source_type: "api",
          league,
          game_id: gameId,
          team: codes.home,
          player: null,
          event_type: "line_move",
          payload: {
            open_line: openSpread,
            current_line: spreadLine,
            line_delta: deltaFromOpen,
            market: "spread",
            sharp_money: false,
            crossed_key_number: crossesKeyNumber(openSpread, spreadLine),
            matchup: `${codes.away} @ ${codes.home}`,
            game_time: ag.commence_time,
            source_types: ["sportsbook"],
            source_labels: [bm.title],
            source_count: ag.bookmakers.length,
            bookmaker: bm.key,
            // One feed, one source: `key` is what evidence dedupe compares,
            // so a different first bookmaker next poll is not corroboration.
            // The bookmaker stays as the display name. See ODDS_FEED_SOURCE_KEY.
            sources: [oddsFeedSource(bm)],
          },
        });
        eventsCreated++;
        console.log(`[odds-api] Spread move: ${league} ${codes.away}@${codes.home} open ${openSpread} → ${spreadLine} (Δ${deltaFromOpen} from open, prev ${existing.spread_line})`);
      }
    }

    // Detect line move — total
    // GATE 3b — same for totals. An in-play total is not a pre-game move.
    // GATE 5b — and the same observation-gap rule as the spread above.
    if (!started && !suppressMove && existing && totalLine !== null && existing.total_line !== null && totalLine !== existing.total_line) {
      const openTotal = existing.open_total ?? existing.total_line;
      const totalDeltaFromOpen = Math.abs(totalLine - openTotal);
      if (totalDeltaFromOpen >= 0.5) {
        insertRawEvent({
          source_id: "the_odds_api",
          source_type: "api",
          league,
          game_id: gameId,
          team: codes.home,
          player: null,
          event_type: "line_move",
          payload: {
            open_line: openTotal,
            current_line: totalLine,
            line_delta: totalDeltaFromOpen,
            market: "total",
            sharp_money: false,
            crossed_key_number: crossesKeyNumber(openTotal, totalLine),
            matchup: `${codes.away} @ ${codes.home}`,
            game_time: ag.commence_time,
            source_types: ["sportsbook"],
            source_labels: [bm.title],
            source_count: ag.bookmakers.length,
            bookmaker: bm.key,
            // One feed, one source: `key` is what evidence dedupe compares,
            // so a different first bookmaker next poll is not corroboration.
            // The bookmaker stays as the display name. See ODDS_FEED_SOURCE_KEY.
            sources: [oddsFeedSource(bm)],
          },
        });
        eventsCreated++;
        console.log(`[odds-api] Total move: ${league} ${codes.away}@${codes.home} open O/U ${openTotal} → ${totalLine} (Δ${totalDeltaFromOpen} from open)`);
      }
    }

    // GATE 4 — the easy one to miss. Without `!started`, a game first seen
    // after kickoff emits an odds_open event whose open_spread/open_total are
    // in-play prices, and the engine founds on it as if it were the open.
    if (!started && !existing && spreadLine !== null) {
      // First time seeing this game — create odds_open event
      insertRawEvent({
        source_id: "the_odds_api",
        source_type: "api",
        league,
        game_id: gameId,
        team: codes.home,
        player: null,
        event_type: "odds_open",
        payload: {
          open_spread: spreadLine,
          open_total: totalLine,
          matchup: `${codes.away} @ ${codes.home}`,
          game_time: ag.commence_time,
          bookmaker: bm.key,
        },
      });
      eventsCreated++;
    }
  }

  // "past kickoff", not "writes suppressed": this counts every game the feed
  // returned whose commence_time has passed, including those that arrived with
  // no bookmakers at all (which the loop would have skipped regardless). The
  // two populations differ, and the count deliberately covers the wider one so
  // that an in-progress slate is visible here rather than silently absent.
  if (gamesFrozen > 0) {
    console.log(
      `[odds-api] ${league}: ${gamesFrozen} of ${apiGames.length} game(s) past kickoff — ` +
      `no snapshot, no market-column overwrite, no line_move (ODDS_KICKOFF_GUARD)`,
    );
  }

  // Same shape as the kickoff-guard line above, and silent when it did
  // nothing: in steady state both of these are zero every cycle, and a cycle
  // that prints them is one where a game came back from a hole or the whole
  // league did. Per-game detail is in the [odds-open] lines.
  if (gamesRebaselined > 0 || movesSuppressed > 0) {
    console.log(
      `[odds-api] ${league}: ${gamesRebaselined} opener(s) re-baselined, ` +
      `${movesSuppressed} move(s) suppressed as unobserved ` +
      `(ODDS_OPEN_REBASELINE_DAYS=${oddsOpenRebaselineDays()})`,
    );
  }

  // Return shape deliberately unchanged: all seven call sites in ingestion.ts
  // and routes.ts carry a `.catch(() => ({ games: 0, events: 0 }))`, and
  // widening this would force an edit to each for a number only the log needs.
  return { games: gamesUpserted, events: eventsCreated };
}

/* ─── Team name → short code ──────────────────────────────── */

export const NAME_TO_CODE: Record<string, string> = {
  // NBA
  "Boston Celtics": "BOS", "Miami Heat": "MIA", "New York Knicks": "NYK",
  "Golden State Warriors": "GSW", "Los Angeles Lakers": "LAL",
  "Denver Nuggets": "DEN", "Oklahoma City Thunder": "OKC",
  "Milwaukee Bucks": "MIL", "Philadelphia 76ers": "PHI", "Cleveland Cavaliers": "CLE",
  "Minnesota Timberwolves": "MIN", "Dallas Mavericks": "DAL",
  "Los Angeles Clippers": "LAC", "Sacramento Kings": "SAC",
  "Phoenix Suns": "PHX", "Indiana Pacers": "IND", "Chicago Bulls": "CHI",
  "Atlanta Hawks": "ATL", "Toronto Raptors": "TOR", "Brooklyn Nets": "BKN",
  "Memphis Grizzlies": "MEM", "New Orleans Pelicans": "NOP",
  "Utah Jazz": "UTA", "Portland Trail Blazers": "POR",
  "San Antonio Spurs": "SAS", "Charlotte Hornets": "CHA",
  "Washington Wizards": "WAS", "Detroit Pistons": "DET",
  "Houston Rockets": "HOU", "Orlando Magic": "ORL",
  // MLB
  "Boston Red Sox": "BOS", "New York Yankees": "NYY", "Tampa Bay Rays": "TB",
  "Toronto Blue Jays": "TOR", "Baltimore Orioles": "BAL",
  "Chicago White Sox": "CWS", "Cleveland Guardians": "CLE",
  "Detroit Tigers": "DET", "Kansas City Royals": "KC",
  "Minnesota Twins": "MIN", "Houston Astros": "HOU",
  "Los Angeles Angels": "LAA",
  // Athletics relocated (2025); the live feed now sends a bare "Athletics" and
  // StatsAPI's canonical code is "ATH". Map every historical/current name form
  // to ATH so the odds row can never split from the StatsAPI row on this club.
  "Athletics": "ATH", "Oakland Athletics": "ATH", "Sacramento Athletics": "ATH",
  "Seattle Mariners": "SEA", "Texas Rangers": "TEX",
  "New York Mets": "NYM", "Atlanta Braves": "ATL",
  "Philadelphia Phillies": "PHI", "Miami Marlins": "MIA",
  "Washington Nationals": "WSH", "Chicago Cubs": "CHC",
  "Milwaukee Brewers": "MIL", "St. Louis Cardinals": "STL",
  "Pittsburgh Pirates": "PIT", "Cincinnati Reds": "CIN",
  "Los Angeles Dodgers": "LAD", "San Francisco Giants": "SF",
  "Arizona Diamondbacks": "ARI", "Colorado Rockies": "COL",
  "San Diego Padres": "SD",
  // NFL
  "Kansas City Chiefs": "KC",        "Buffalo Bills": "BUF",
  "San Francisco 49ers": "SF",       "Dallas Cowboys": "DAL",
  "Philadelphia Eagles": "PHI",      "New England Patriots": "NE",
  "Baltimore Ravens": "BAL",         "Cincinnati Bengals": "CIN",
  "Las Vegas Raiders": "LV",         "Denver Broncos": "DEN",
  "Green Bay Packers": "GB",         "Detroit Lions": "DET",
  "Miami Dolphins": "MIA",           "New York Giants": "NYG",
  "New York Jets": "NYJ",            "Los Angeles Rams": "LAR",
  "Los Angeles Chargers": "LAC",     "Seattle Seahawks": "SEA",
  "Arizona Cardinals": "ARI",        "Atlanta Falcons": "ATL",
  "Carolina Panthers": "CAR",        "Chicago Bears": "CHI",
  "Cleveland Browns": "CLE",         "Indianapolis Colts": "IND",
  "Jacksonville Jaguars": "JAX",     "Minnesota Vikings": "MIN",
  "New Orleans Saints": "NO",        "Pittsburgh Steelers": "PIT",
  "Tampa Bay Buccaneers": "TB",      "Tennessee Titans": "TEN",
  "Washington Commanders": "WSH",    "Houston Texans": "HOU",
  // CFB — mapped to ESPN abbreviations for score-matching
  "Alabama Crimson Tide": "ALA",     "Georgia Bulldogs": "UGA",
  "Ohio State Buckeyes": "OSU",      "Michigan Wolverines": "MICH",
  "Notre Dame Fighting Irish": "ND", "Texas Longhorns": "TEX",
  "Oregon Ducks": "ORE",             "Penn State Nittany Lions": "PSU",
  "Florida State Seminoles": "FSU",  "Oklahoma Sooners": "OU",
  "LSU Tigers": "LSU",               "Clemson Tigers": "CLEM",
  "Texas A&M Aggies": "TAMU",        "USC Trojans": "USC",
  "Tennessee Volunteers": "TENN",    "Utah Utes": "UTAH",
  "Iowa Hawkeyes": "IOWA",           "Wisconsin Badgers": "WIS",
  "TCU Horned Frogs": "TCU",         "Arkansas Razorbacks": "ARK",
  "Auburn Tigers": "AUB",            "Missouri Tigers": "MIZ",
  "Michigan State Spartans": "MSU",  "Oklahoma State Cowboys": "OKST",
  "Washington Huskies": "WASH",      "Ole Miss Rebels": "MISS",
  "Mississippi State Bulldogs": "MSST", "Kansas State Wildcats": "KSU",
  "Iowa State Cyclones": "ISU",      "Baylor Bears": "BAY",
  "Colorado Buffaloes": "COLO",      "North Carolina Tar Heels": "UNC",
  "Louisville Cardinals": "LOU",     "Virginia Tech Hokies": "VT",
  "West Virginia Mountaineers": "WVU", "Pittsburgh Panthers": "PITT",
  "NC State Wolfpack": "NCST",       "Duke Blue Devils": "DUKE",
  "UCLA Bruins": "UCLA",             "Stanford Cardinal": "STAN",
  "California Golden Bears": "CAL",  "Arizona Wildcats": "ARIZ",
  "Arizona State Sun Devils": "ASU", "Utah State Aggies": "USU",
  "Boise State Broncos": "BSU",      "Air Force Falcons": "AFA",
  "Army Black Knights": "ARMY",      "Navy Midshipmen": "NAVY",
};

// shortCode() lived here: NAME_TO_CODE, else the first three letters of the
// last word of the name. Team codes now come from odds-team-codes.ts, which
// keeps that rule as legacyTeamCode for fixtures already stored under it.
