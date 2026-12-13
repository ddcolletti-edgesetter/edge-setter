import { useMemo, useState } from "react";
import { Link } from "wouter";
import type { DemoGame } from "@shared/demo-snapshot";
import { useDemoHome, type DemoHomeResponse, type DemoHomeRow } from "./api";
import { clockLabel } from "./format";
import { GameCard, RowList, Section } from "./components";
import { DemoUnavailable } from "./DemoShell";

export const PURPOSE_LINE = "NFL news with who reported it, when, and how reliable they are.";

export default function DemoHome() {
  const home = useDemoHome();
  if (home.status === "loading") return <p className="demo-note" aria-busy="true">Loading the replay week…</p>;
  if (home.status === "error") return <DemoUnavailable code={home.code} />;
  return <DemoHomeView data={home.data} />;
}

export function DemoHomeView({ data }: { data: DemoHomeResponse }) {
  return (
    <>
      <section className="demo-hero" aria-labelledby="demo-purpose">
        <h1 id="demo-purpose">{PURPOSE_LINE}</h1>
        <p>
          Real reports from one past NFL week. Each shows the source, the type of source, when it was posted and
          when we spotted it.
        </p>
        <div className="demo-asof">Showing the week as of {clockLabel(data.clock)}.</div>
      </section>

      {(data.search.players.length > 0 || data.search.teams.length > 0) && <PlayerSearch index={data.search} />}

      <div className="demo-grid">
        {(data.latest.length > 0 || (data.espnSeen?.length ?? 0) > 0) && <LatestChanges rows={data.latest} espnSeen={data.espnSeen ?? []} />}
        {data.games.length > 0 && <WeekBoard week={data.week} games={data.games} />}
      </div>
    </>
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

/** Strongest first (reported with a posted time, or 2+ sources; then Official), then ESPN-only rows in their own list. */
function LatestChanges({ rows, espnSeen }: { rows: DemoHomeRow[]; espnSeen: DemoHomeRow[] }) {
  return (
    <Section id="demo-latest" title="Latest status changes">
      {rows.length > 0 && <RowList rows={rows} />}
      {espnSeen.length > 0 && (
        <div className="demo-subsection" data-testid="demo-espn-seen">
          <h3 id="demo-espn-seen">Also seen on ESPN's injury list</h3>
          <RowList rows={espnSeen} />
        </div>
      )}
    </Section>
  );
}

function WeekBoard({ week, games }: { week: number; games: DemoGame[] }) {
  return (
    <Section id="demo-board" title={`Week ${week} games`}>
      <div className="demo-games">{games.map((g) => <GameCard key={g.id} game={g} />)}</div>
    </Section>
  );
}
