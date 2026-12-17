/**
 * Replay demo pages: player, game, team, source, about, and the Games / Teams /
 * Sources index pages the nav points at. Every module with no rows is left out.
 */
import { Link } from "wouter";
import {
  demoSourceTypeLabel,
  type DemoGameView,
  type DemoGamesIndex,
  type DemoPlayerView,
  type DemoSourceView,
  type DemoSourcesIndex,
  type DemoTeamView,
  type DemoTeamsIndex,
} from "@shared/demo-snapshot";
import { useDemoGet, useDemoHome } from "./api";
import { GameCard, PageHead, RowList, Section, useDemoTitle } from "./components";
import { StoryCard, StoryGrid } from "./StoryCard";
import { teamPanelColors } from "./teamTheme";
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
  return (
    <>
      <PageHead
        title={d.player.name}
        kicker={<>
          <Link href={`/teams/${d.player.team.code}`} className="demo-inline-link">{d.player.team.name}</Link>
          {d.game && <> · <Link href={`/games/${encodeURIComponent(d.game.id)}`} className="demo-inline-link">
            {d.game.away.code} at {d.game.home.code}, {dayTime(d.game.kickoff)}</Link></>}
        </>}
      >
        <p className="demo-sub">As of {clockLabel(d.clock)}. A report is what a source said at that time, not a final game-day status.</p>
      </PageHead>
      <div className="demo-player-card" data-testid="demo-answer">
        <StoryCard card={d.card} lead linkPlayer={false} />
      </div>
      <Section id="demo-timeline" title={`Every report this week (${plural(d.timeline.length, "row")}, ${plural(d.sourceCount, "source")})`}>
        <RowList rows={d.timeline} linkPlayer={false} showPlayer={false} />
      </Section>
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

/** Scorebug header: away at home, each side on its team color, kickoff and change count between. */
function Scorebug({ d }: { d: DemoGameView }) {
  const g = d.game;
  useDemoTitle(`${g.away.name} at ${g.home.name}`);
  const side = (t: DemoGameView["game"]["home"]) => {
    const c = teamPanelColors(t.code);
    return (
      <Link href={`/teams/${t.code}`} className="demo-sb-team" style={{ background: c.background, color: c.ink, borderBottomColor: c.stripe }}>
        <span className="demo-sb-code">{t.code}</span>
        <span className="demo-sb-name">{t.name}</span>
      </Link>
    );
  };
  return (
    <header className="demo-scorebug" data-testid="demo-scorebug">
      <h1 className="demo-visually-hidden">{g.away.name} at {g.home.name}</h1>
      {side(g.away)}
      <div className="demo-sb-mid">
        <span className="demo-sb-at">at</span>
        <span>Kickoff {dayTime(g.kickoff)}</span>
        <span className="demo-sb-count">
          {g.statusChangeCount === 0 ? "No status changes" : plural(g.statusChangeCount, "status change")} by {clockLabel(d.clock)}
        </span>
      </div>
      {side(g.home)}
    </header>
  );
}

function GameView({ d }: { d: DemoGameView }) {
  return (
    <>
      <Scorebug d={d} />
      {d.sides.map((s) => (
        <Section key={s.team.code} id={`demo-side-${s.team.code}`} title={s.team.name}>
          {(s.cards?.length ?? 0) > 0
            ? <StoryGrid cards={s.cards} />
            : <p className="demo-note" data-testid="demo-side-empty">No status changes this week.</p>}
        </Section>
      ))}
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

/** One story card per player (as on the game page), each with its full timeline; the week's game beside them. */
function TeamView({ d }: { d: DemoTeamView }) {
  const cards = d.cards ?? [];
  return (
    <>
      <PageHead title={d.team.name} kicker={`Week ${d.week} · as of ${clockLabel(d.clock)}`} />
      <div className="demo-grid">
        <Section id="demo-team-cards" title={`${d.team.name}: status changes`}>
          {cards.length > 0
            ? <StoryGrid cards={cards} />
            : <p className="demo-note" data-testid="demo-team-page-empty">No status changes this week.</p>}
        </Section>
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
                    <span className="demo-type">{demoSourceTypeLabel(s)}</span>
                    {" · "}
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
      <PageHead title={s.handle ? `@${s.handle}` : s.name} kicker={demoSourceTypeLabel(s)}>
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
          To read a status, look at the chip: <b>Official</b> means a team's own channel said it, <b>N sources</b> means sources from that many
          different organizations reported the same status (a reporter and their own outlet count once), <b>Reported</b> means one
          reporter or one organization, and an ESPN injury-list entry shows only
          the time we saw it. The source count on a player's page uses the same rule.
        </p>
        <p>This is a replay of real stored news from {week}, frozen at {clock}, so nothing here is live and nothing changes.</p>
        <p><Link href="/" className="demo-inline-link">Back to Home</Link></p>
      </div>
    </>
  );
}
