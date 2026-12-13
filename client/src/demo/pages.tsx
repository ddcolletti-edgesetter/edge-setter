/**
 * Replay demo pages: player, game, team, source, about, and the Games / Teams /
 * Sources index pages the nav points at. Every module with no rows is left out.
 */
import { Link } from "wouter";
import {
  DEMO_SOURCE_TYPE_LABEL,
  type DemoGameView,
  type DemoGamesIndex,
  type DemoPlayerView,
  type DemoSourceView,
  type DemoSourcesIndex,
  type DemoTeamView,
  type DemoTeamsIndex,
} from "@shared/demo-snapshot";
import { useDemoGet, useDemoHome } from "./api";
import { Chip, GameCard, PageHead, RowList, RowTimes, Section, sourceLabel } from "./components";
import { DemoUnavailable } from "./DemoShell";
import { clockLabel, dayTime, plural, weekRange } from "./format";

/** Fetch + loading/error/404 handling shared by every page. */
function Load<T>({ path, children }: { path: string; children: (data: T) => JSX.Element }) {
  const state = useDemoGet<T>(path);
  if (state.status === "loading") return <p className="demo-note" aria-busy="true">Loading…</p>;
  if (state.status === "error") return state.code === 404 ? <NotInReplay /> : <DemoUnavailable code={state.code} />;
  return children(state.data);
}

function NotInReplay() {
  return (
    <p className="demo-note" role="status">
      That is not part of this replay week. <Link href="/" className="demo-inline-link">Back to Home</Link>
    </p>
  );
}

/* ── Player: "is he playing?" ───────────────────────────────────────────── */

export function DemoPlayerPage({ params }: { params: { id: string } }) {
  return <Load<DemoPlayerView> path={`/players/${encodeURIComponent(params.id)}`}>{(d) => <PlayerView d={d} />}</Load>;
}

function PlayerView({ d }: { d: DemoPlayerView }) {
  const l = d.latest;
  return (
    <>
      <PageHead
        title={d.player.name}
        kicker={<>
          <Link href={`/teams/${d.player.team.code}`} className="demo-inline-link">{d.player.team.name}</Link>
          {d.game && <> · <Link href={`/games/${encodeURIComponent(d.game.id)}`} className="demo-inline-link">
            {d.game.away.code} at {d.game.home.code}, {dayTime(d.game.kickoff)}</Link></>}
        </>}
      />
      <section className="demo-answer" aria-labelledby="demo-answer-h" data-testid="demo-answer">
        <h2 id="demo-answer-h">Latest report as of {clockLabel(d.clock)}</h2>
        <div className="demo-answer-status">
          <span>{l.summary}</span>
          <Chip row={l} />
        </div>
        <div className="demo-meta">
          <span>From</span>
          <Link href={`/sources/${encodeURIComponent(l.source.id)}`} className="demo-src">{sourceLabel(l.source)}</Link>
          <span className="demo-type">{DEMO_SOURCE_TYPE_LABEL[l.source.type]}</span>
        </div>
        <RowTimes row={l} />
        <p className="demo-answer-note">
          {plural(d.sourceCount, "source")} reported on {d.player.name} this week.
          {" "}A report is what a source said at that time, not a final game-day status.
        </p>
      </section>
      {d.timeline.length > 1 && (
        <Section id="demo-timeline" title="Status timeline">
          <RowList rows={d.timeline} linkPlayer={false} showPlayer={false} />
        </Section>
      )}
    </>
  );
}

/* ── Games ──────────────────────────────────────────────────────────────── */

export function DemoGamesPage() {
  return (
    <Load<DemoGamesIndex> path="/games">
      {(d) => (
        <>
          <PageHead title={`Week ${d.week} games`} kicker={weekRange(d.windowStart, d.windowEnd)} />
          {d.games.length > 0 && <div className="demo-games demo-games-grid">{d.games.map((g) => <GameCard key={g.id} game={g} />)}</div>}
        </>
      )}
    </Load>
  );
}

export function DemoGamePage({ params }: { params: { id: string } }) {
  return <Load<DemoGameView> path={`/games/${encodeURIComponent(params.id)}`}>{(d) => <GameView d={d} />}</Load>;
}

function GameView({ d }: { d: DemoGameView }) {
  const g = d.game;
  const sides = d.sides.filter((s) => s.rows.length > 0);
  return (
    <>
      <PageHead title={`${g.away.name} at ${g.home.name}`} kicker={<>Kickoff {dayTime(g.kickoff)}</>}>
        <p className="demo-sub">
          <Link href={`/teams/${g.away.code}`} className="demo-inline-link">{g.away.name}</Link>
          {" · "}
          <Link href={`/teams/${g.home.code}`} className="demo-inline-link">{g.home.name}</Link>
          {" · "}{g.statusChangeCount === 0 ? "No status changes" : plural(g.statusChangeCount, "status change")} by {clockLabel(d.clock)}
        </p>
      </PageHead>
      {sides.length > 0 && (
        <div className="demo-grid demo-grid-even">
          {sides.map((s) => (
            <Section key={s.team.code} id={`demo-side-${s.team.code}`} title={`${s.team.name}: what changed`}>
              <RowList rows={s.players.map((p) => p.latest)} />
              {s.rows.length > s.players.length && (
                <p className="demo-more">
                  {plural(s.rows.length, "report")} in all. <Link href={`/teams/${s.team.code}`} className="demo-inline-link">See every {s.team.code} change</Link>
                </p>
              )}
            </Section>
          ))}
        </div>
      )}
    </>
  );
}

/* ── Teams ──────────────────────────────────────────────────────────────── */

export function DemoTeamsPage() {
  return (
    <Load<DemoTeamsIndex> path="/teams">
      {(d) => (
        <>
          <PageHead title="Teams" kicker={`Week ${d.week} · ${weekRange(d.windowStart, d.windowEnd)}`} />
          {d.teams.length > 0 && (
            <ul className="demo-tiles">
              {d.teams.map((t) => (
                <li key={t.code}>
                  <Link href={`/teams/${t.code}`} className="demo-tile" data-testid="demo-team-tile">
                    <span className="demo-tile-name">{t.name}</span>
                    <span className="demo-tile-meta">{t.changeCount === 0 ? "No status changes" : plural(t.changeCount, "status change")}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Load>
  );
}

export function DemoTeamPage({ params }: { params: { code: string } }) {
  return <Load<DemoTeamView> path={`/teams/${encodeURIComponent(params.code)}`}>{(d) => <TeamView d={d} />}</Load>;
}

function TeamView({ d }: { d: DemoTeamView }) {
  return (
    <>
      <PageHead title={d.team.name} kicker={`Week ${d.week} · as of ${clockLabel(d.clock)}`} />
      <div className="demo-grid">
        <div className="demo-stack">
          {d.players.length > 0 && (
            <Section id="demo-current" title="Current statuses">
              <RowList rows={d.players.map((p) => p.latest)} />
            </Section>
          )}
          {d.rows.length > d.players.length && (
            <Section id="demo-recent" title="Recent changes">
              <RowList rows={d.rows} />
            </Section>
          )}
        </div>
        {d.game && (
          <Section id="demo-team-game" title="This week's game">
            <GameCard game={d.game} />
          </Section>
        )}
      </div>
    </>
  );
}

/* ── Sources ────────────────────────────────────────────────────────────── */

export function DemoSourcesPage() {
  return (
    <Load<DemoSourcesIndex> path="/sources">
      {(d) => (
        <>
          <PageHead title="Sources" kicker={`Who reported status changes in Week ${d.week}`}>
            <p className="demo-sub">Source type only. There is no reliability score yet.</p>
          </PageHead>
          {d.sources.length > 0 && (
            <ul className="demo-rows">
              {d.sources.map((s) => (
                <li key={s.id} className="demo-row">
                  <Link href={`/sources/${encodeURIComponent(s.id)}`} className="demo-row-link" aria-hidden="true" tabIndex={-1} />
                  <div className="demo-row-top">
                    <Link href={`/sources/${encodeURIComponent(s.id)}`} className="demo-player">{s.handle ? `@${s.handle}` : s.name}</Link>
                    {s.handle && <span className="demo-type">{s.name}</span>}
                  </div>
                  <div className="demo-meta">
                    <span className="demo-type">{DEMO_SOURCE_TYPE_LABEL[s.type]}</span>
                    <span className="demo-type">{plural(s.storyCount, "status change")}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Load>
  );
}

export function DemoSourcePage({ params }: { params: { id: string } }) {
  return <Load<DemoSourceView> path={`/sources/${encodeURIComponent(params.id)}`}>{(d) => <SourceView d={d} />}</Load>;
}

function SourceView({ d }: { d: DemoSourceView }) {
  const s = d.source;
  return (
    <>
      <PageHead title={s.handle ? `@${s.handle}` : s.name} kicker={DEMO_SOURCE_TYPE_LABEL[s.type]}>
        <p className="demo-sub">
          {s.handle && <>{s.name} · </>}
          {plural(s.storyCount, "status change")} in Week {d.week}
          {s.type === "espn_structured" && <> · ESPN's injury list is a structured feed, not a team announcement.</>}
        </p>
      </PageHead>
      <Section id="demo-source-rows" title="Status changes from this source">
        <RowList rows={d.rows} />
      </Section>
    </>
  );
}

/* ── About ──────────────────────────────────────────────────────────────── */

export function DemoAboutPage() {
  const home = useDemoHome();
  const week = home.status === "ready" ? `Week ${home.data.week} (${weekRange(home.data.windowStart, home.data.windowEnd)})` : "one past week";
  const clock = home.status === "ready" ? clockLabel(home.data.clock) : "Sunday morning";
  return (
    <>
      <PageHead title="About this replay" />
      <div className="demo-prose">
        <p>EdgeSetter shows NFL injury and availability news with who reported it, when it was posted, and what kind of source it came from.</p>
        <p>
          To read a status, look at the chip: <b>Official</b> means a team's own channel said it, <b>N sources</b> means that many
          different sources reported the same status, <b>Reported</b> means one reporter, and an ESPN injury-list entry shows only
          the time we saw it.
        </p>
        <p>This is a replay of real stored news from {week}, frozen at {clock}, so nothing here is live and nothing changes.</p>
        <p><Link href="/" className="demo-inline-link">Back to Home</Link></p>
      </div>
    </>
  );
}
