import { useMemo, useState } from "react";
import { Link } from "wouter";
import { NFL_TEAM_NAMES, type DemoGame, type DemoTeamView } from "@shared/demo-snapshot";
import { useDemoGet, useDemoHome, type DemoHomeResponse, type DemoHomeRow } from "./api";
import { useDemoTeam } from "./team";
import { TEAMS_BY_NAME } from "./teamTheme";
import { clockLabel } from "./format";
import { GameCard, RowList, Section } from "./components";
import { StoryCard, StoryGrid } from "./StoryCard";
import type { DemoStoryCard } from "@shared/demo-story";
import { DemoUnavailable } from "./DemoShell";

export const PURPOSE_LINE = "NFL news with who reported it, when, and what kind of source it is.";

export default function DemoHome() {
  const home = useDemoHome();
  if (home.status === "loading") return <p className="demo-note" aria-busy="true">Loading the replay week…</p>;
  if (home.status === "error") return <DemoUnavailable code={home.code} />;
  return <DemoHomeView data={home.data} />;
}

export function DemoHomeView({ data }: { data: DemoHomeResponse }) {
  const { team } = useDemoTeam();
  return (
    <>
      <TeamPicker teamsWithChanges={Array.isArray(data.teamsWithChanges) ? data.teamsWithChanges : null} />
      <section className="demo-hero" aria-labelledby="demo-purpose">
        <h1 id="demo-purpose">{PURPOSE_LINE}</h1>
        <p>
          Real reports from one past NFL week. Each shows the source, the type of source, when it was posted and
          when we spotted it.
        </p>
        <div className="demo-asof">Showing the week as of {clockLabel(data.clock)}.</div>
      </section>

      {(data.search.players.length > 0 || data.search.teams.length > 0) && <PlayerSearch index={data.search} />}

      {team && <YourTeam code={team} />}

      {(data.lead || (data.cards?.length ?? 0) > 0) && (
        <LatestStories lead={data.lead ?? null} cards={data.cards ?? []} title={team ? "Around the league" : "Latest status changes"} />
      )}

      {((data.espnSeen?.length ?? 0) > 0 || data.games.length > 0) && (
        <div className="demo-grid">
          {(data.espnSeen?.length ?? 0) > 0 ? <EspnSeen rows={data.espnSeen} /> : <div />}
          {data.games.length > 0 && <WeekBoard week={data.week} games={data.games} />}
        </div>
      )}
    </>
  );
}

/* ── Pick your team ─────────────────────────────────────────────────────── */

/**
 * The picker's option text. A team with no rows in the snapshot says so. When
 * the home data does not carry the list, nothing is labelled (never guessed).
 */
export function teamOptionLabel(name: string, code: string, teamsWithChanges: readonly string[] | null): string {
  return teamsWithChanges && !teamsWithChanges.includes(code) ? `${name} (no changes this week)` : name;
}

function TeamSelect({ value, onPick, autoFocus, teamsWithChanges }: {
  value: string; onPick: (code: string | null) => void; autoFocus?: boolean; teamsWithChanges: readonly string[] | null;
}) {
  return (
    <select
      id="demo-team-select"
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => onPick(e.target.value || null)}
      data-testid="demo-team-select"
    >
      <option value="">League view (all teams)</option>
      {TEAMS_BY_NAME.map((t) => <option key={t.code} value={t.code}>{teamOptionLabel(t.name, t.code, teamsWithChanges)}</option>)}
    </select>
  );
}

/** Plain team names only: no logos, helmets or team fonts. */
function TeamPicker({ teamsWithChanges }: { teamsWithChanges: readonly string[] | null }) {
  const { team, setTeam } = useDemoTeam();
  const [changing, setChanging] = useState(false);
  const pick = (code: string | null) => { setTeam(code); setChanging(false); };
  return (
    <section className="demo-picker" aria-label="Pick your team" data-testid="demo-picker">
      {!team || changing
        ? <>
            <label htmlFor="demo-team-select">{team ? "Change team" : "Pick your team"}</label>
            <TeamSelect value={team ?? ""} onPick={pick} autoFocus={changing} teamsWithChanges={teamsWithChanges} />
            {changing && <button type="button" onClick={() => setChanging(false)}>Cancel</button>}
          </>
        : <>
            <span className="demo-picker-current">Your team: <b>{NFL_TEAM_NAMES[team]}</b></span>
            <button type="button" onClick={() => setChanging(true)}>Change team</button>
            <button type="button" onClick={() => pick(null)}>Back to league view</button>
          </>}
    </section>
  );
}

/**
 * The picked team's status changes, from the team endpoint. A team with no
 * rows (or not in the replay at all, 404) says so; nothing is filled in.
 */
function YourTeam({ code }: { code: string }) {
  const state = useDemoGet<DemoTeamView>(`/teams/${code}`);
  const name = NFL_TEAM_NAMES[code] ?? code;
  let body: JSX.Element;
  if (state.status === "loading") body = <p className="demo-note" aria-busy="true">Loading {name}…</p>;
  else if (state.status === "ready" && state.data.rows.length > 0) body = <RowList rows={state.data.rows} />;
  else if (state.status === "ready" || state.code === 404) body = <p className="demo-note" data-testid="demo-team-empty">No status changes this week.</p>;
  else body = <p className="demo-note" role="status">{name}'s status changes could not be loaded. The league feed is below.</p>;
  return (
    <div className="demo-yourteam" data-testid="demo-your-team">
      <Section id="demo-your-team" title={`Your team: ${name}`}>{body}</Section>
    </div>
  );
}

/* ── Search: the first screen's one job ─────────────────────────────────── */

function PlayerSearch({ index }: { index: DemoHomeResponse["search"] }) {
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const results = useMemo(() => {
    if (query.length < 2) return [];
    const teams = index.teams
      .filter((t) => t.name.toLowerCase().includes(query) || t.code.toLowerCase() === query)
      .map((t) => ({ key: `t-${t.code}`, href: `/teams/${t.code}`, label: t.name, kind: "Team" }));
    const players = index.players
      .filter((p) => p.name.toLowerCase().includes(query))
      .map((p) => ({ key: `p-${p.id}`, href: `/players/${p.id}`, label: p.name, kind: `Player · ${p.team}` }));
    return [...teams, ...players].slice(0, 8);
  }, [index, query]);

  return (
    <section className="demo-job">
      <label htmlFor="demo-search-input">Is my player playing Sunday?</label>
      <div className="demo-search">
        <input
          id="demo-search-input"
          type="search"
          autoComplete="off"
          placeholder="Find a player or team"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {results.length > 0 && (
          <ul className="demo-results" data-testid="demo-search-results">
            {results.map((r) => (
              <li key={r.key}>
                <Link href={r.href}><span>{r.label}</span><span className="kind">{r.kind}</span></Link>
              </li>
            ))}
          </ul>
        )}
        {query.length >= 2 && results.length === 0 && (
          <p className="demo-noresult">No player or team in this replay week matches “{q.trim()}”.</p>
        )}
      </div>
    </section>
  );
}

/* ── Latest status changes and the week's games ────────────────────────── */

/** One larger lead card (most distinct organizations, then the longest timeline), then the grid, strongest first. */
function LatestStories({ lead, cards, title }: { lead: DemoStoryCard | null; cards: DemoStoryCard[]; title: string }) {
  return (
    <section className="demo-section demo-stories" aria-labelledby="demo-latest">
      <h2 id="demo-latest">{title}</h2>
      {lead && <StoryCard card={lead} lead />}
      {cards.length > 0 && <StoryGrid cards={cards} />}
    </section>
  );
}

/** Players seen only on ESPN's injury list: compact rows, "Seen" times only. */
function EspnSeen({ rows }: { rows: DemoHomeRow[] }) {
  return (
    <section className="demo-section" aria-labelledby="demo-espn-seen" data-testid="demo-espn-seen">
      <h2 id="demo-espn-seen">Also seen on ESPN's injury list</h2>
      <RowList rows={rows} />
    </section>
  );
}

function WeekBoard({ week, games }: { week: number; games: DemoGame[] }) {
  return (
    <Section id="demo-board" title={`Week ${week} games`}>
      <div className="demo-games">{games.map((g) => <GameCard key={g.id} game={g} />)}</div>
    </Section>
  );
}
