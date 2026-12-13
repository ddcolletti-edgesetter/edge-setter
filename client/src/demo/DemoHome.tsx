import { useMemo, useState } from "react";
import { Link } from "wouter";
import { DEMO_SOURCE_TYPE_LABEL, demoChipLabel, type DemoGame } from "@shared/demo-snapshot";
import { useDemoHome, type DemoHomeResponse, type DemoHomeRow } from "./api";
import { clockLabel, dayTime, plural, timeAfter } from "./format";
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
        {data.latest.length > 0 && <LatestChanges rows={data.latest} />}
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

/* ── Latest status changes ──────────────────────────────────────────────── */

function LatestChanges({ rows }: { rows: DemoHomeRow[] }) {
  return (
    <section className="demo-section" aria-labelledby="demo-latest">
      <h2 id="demo-latest">Latest status changes</h2>
      <ul className="demo-rows">
        {rows.map((r) => <StatusRow key={r.id} row={r} />)}
      </ul>
    </section>
  );
}

export function StatusRow({ row }: { row: DemoHomeRow }) {
  const sourceName = row.source.handle ? `@${row.source.handle}` : row.source.name;
  return (
    <li className="demo-row" data-testid="demo-status-row">
      <Link href={`/players/${row.playerId}`} className="demo-row-link" aria-hidden="true" tabIndex={-1} />
      <div className="demo-row-top">
        <Link href={`/players/${row.playerId}`} className="demo-player">{row.player}</Link>
        <Link href={`/teams/${row.team}`} className="demo-teamlink">{row.team}</Link>
        {row.lifecycle && (
          <span className={`demo-chip demo-chip-${row.lifecycle}`} data-testid="demo-lifecycle">{demoChipLabel(row)}</span>
        )}
      </div>
      <div className="demo-status">{row.summary}</div>
      <div className="demo-meta">
        <Link href={`/sources/${row.source.id}`} className="demo-src">{sourceName}</Link>
        <span className="demo-type">{DEMO_SOURCE_TYPE_LABEL[row.source.type]}</span>
        {row.lifecycle !== "Sources" && <span className="demo-type">{plural(row.statusSourceCount, "source")}</span>}
        {row.link && (
          <a className="demo-out" href={row.link} target="_blank" rel="noopener noreferrer nofollow">
            View {row.kind === "x" ? "post" : "article"} ↗
          </a>
        )}
      </div>
      <div className="demo-times" data-testid="demo-times">
        {row.postedAt
          ? <>Posted {dayTime(row.postedAt)} · Spotted {timeAfter(row.spottedAt, row.postedAt)}</>
          : row.kind === "espn"
            ? <>Seen {dayTime(row.spottedAt)}</>
            : <>Spotted {dayTime(row.spottedAt)} · posted time unknown</>}
      </div>
    </li>
  );
}

/* ── The week's games ───────────────────────────────────────────────────── */

function WeekBoard({ week, games }: { week: number; games: DemoGame[] }) {
  return (
    <section className="demo-section" aria-labelledby="demo-board">
      <h2 id="demo-board">Week {week} games</h2>
      <div className="demo-games">
        {games.map((g) => (
          <Link key={g.id} href={`/games/${encodeURIComponent(g.id)}`} className="demo-game" data-testid="demo-game-card">
            <div className="demo-game-teams">{g.away.code} at {g.home.code}</div>
            <div className="demo-game-names">{g.away.name} at {g.home.name}</div>
            <div className="demo-game-meta">
              <span>{dayTime(g.kickoff)}</span>
              <span className="demo-game-count">{g.statusChangeCount === 0 ? "No status changes" : plural(g.statusChangeCount, "status change")}</span>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
