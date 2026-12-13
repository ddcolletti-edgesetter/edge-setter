import { useEffect, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { DEMO_SOURCE_TYPE_LABEL, demoChipLabel, type DemoGame, type DemoHomeRow } from "@shared/demo-snapshot";
import { demoTrack } from "./analytics";
import { dayTime, plural, timeAfter } from "./format";

/** The source as printed: "@handle" for X, else its name. */
export const sourceLabel = (s: DemoHomeRow["source"]) => (s.handle ? `@${s.handle}` : s.name);

export function Chip({ row }: { row: DemoHomeRow }) {
  const label = demoChipLabel(row);
  if (!label) return null;
  return <span className={`demo-chip demo-chip-${row.lifecycle}`} data-testid="demo-lifecycle">{label}</span>;
}

/** Posted + Spotted for X/RSS; Seen only for ESPN. Stored instants, shown in ET. */
export function RowTimes({ row }: { row: DemoHomeRow }) {
  return (
    <div className="demo-times" data-testid="demo-times">
      {row.postedAt
        ? <>Posted {dayTime(row.postedAt)} · Spotted {timeAfter(row.spottedAt, row.postedAt)}</>
        : row.kind === "espn"
          ? <>Seen {dayTime(row.spottedAt)}</>
          : <>Spotted {dayTime(row.spottedAt)} · posted time unknown</>}
    </div>
  );
}

/**
 * One status row. With linkPlayer (default) the whole row opens the player
 * page; on the player's own page it does not link to itself.
 */
export function StatusRow({ row, linkPlayer = true, showPlayer = true }: { row: DemoHomeRow; linkPlayer?: boolean; showPlayer?: boolean }) {
  return (
    <li className="demo-row" data-testid="demo-status-row">
      {linkPlayer && <Link href={`/players/${row.playerId}`} className="demo-row-link" aria-hidden="true" tabIndex={-1} />}
      <div className="demo-row-top">
        {showPlayer && (linkPlayer
          ? <Link href={`/players/${row.playerId}`} className="demo-player">{row.player}</Link>
          : <span className="demo-player">{row.player}</span>)}
        {showPlayer && <Link href={`/teams/${row.team}`} className="demo-teamlink">{row.team}</Link>}
        {!showPlayer && <span className="demo-status demo-status-inline">{row.summary}</span>}
        <Chip row={row} />
      </div>
      {showPlayer && <div className="demo-status">{row.summary}</div>}
      <div className="demo-meta">
        <Link href={`/sources/${encodeURIComponent(row.source.id)}`} className="demo-src">{sourceLabel(row.source)}</Link>
        <span className="demo-type">{DEMO_SOURCE_TYPE_LABEL[row.source.type]}</span>
        {row.lifecycle !== "Sources" && <span className="demo-type">{plural(row.statusSourceCount, "source")}</span>}
        {row.link && (
          <a className="demo-out" href={row.link} target="_blank" rel="noopener noreferrer nofollow"
             onClick={() => demoTrack("demo_link_out", { kind: row.kind })}>
            View {row.kind === "x" ? "post" : "article"} ↗
          </a>
        )}
      </div>
      <RowTimes row={row} />
    </li>
  );
}

export function RowList({ rows, linkPlayer = true, showPlayer = true }: { rows: DemoHomeRow[]; linkPlayer?: boolean; showPlayer?: boolean }) {
  return <ul className="demo-rows">{rows.map((r) => <StatusRow key={r.id} row={r} linkPlayer={linkPlayer} showPlayer={showPlayer} />)}</ul>;
}

export function GameCard({ game }: { game: DemoGame }) {
  return (
    <Link href={`/games/${encodeURIComponent(game.id)}`} className="demo-game" data-testid="demo-game-card">
      <div className="demo-game-teams">{game.away.code} at {game.home.code}</div>
      <div className="demo-game-names">{game.away.name} at {game.home.name}</div>
      <div className="demo-game-meta">
        <span>{dayTime(game.kickoff)}</span>
        <span className="demo-game-count">
          {game.statusChangeCount === 0 ? "No status changes" : plural(game.statusChangeCount, "status change")}
        </span>
      </div>
    </Link>
  );
}

export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="demo-section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

/** Page heading block. Sets the tab title too. */
export function PageHead({ title, kicker, children }: { title: string; kicker?: ReactNode; children?: ReactNode }) {
  useEffect(() => {
    const prev = document.title;
    document.title = `${title} · EdgeSetter replay`;
    return () => { document.title = prev; };
  }, [title]);
  return (
    <header className="demo-pagehead">
      {kicker && <div className="demo-kicker">{kicker}</div>}
      <h1>{title}</h1>
      {children}
    </header>
  );
}

/** "Was this clear? Yes / No" — a Plausible event only; nothing is stored by us. */
export function WasThisClear({ page }: { page: string }) {
  const [answered, setAnswered] = useState<"yes" | "no" | null>(null);
  useEffect(() => { setAnswered(null); }, [page]);
  const answer = (a: "yes" | "no") => {
    demoTrack("demo_clear", { answer: a, page });
    setAnswered(a);
  };
  return (
    <aside className="demo-clear" data-testid="demo-clear" aria-label="Feedback">
      {answered
        ? <span role="status">Thanks. That helps.</span>
        : <>
            <span>Was this clear?</span>
            <button type="button" onClick={() => answer("yes")}>Yes</button>
            <button type="button" onClick={() => answer("no")}>No</button>
          </>}
    </aside>
  );
}
