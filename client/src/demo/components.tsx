import { useEffect, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { demoChipLabel, demoSourceTypeLabel, type DemoGame, type DemoHomeRow } from "@shared/demo-snapshot";
import { demoTrack } from "./analytics";
import { dayTime, plural, timeAfter } from "./format";
import { demoSummaryDisplay } from "@shared/demo-story";

/** The source as printed: "@handle" for X, else its name. */
export const sourceLabel = (s: DemoHomeRow["source"]) => (s.handle ? `@${s.handle}` : s.name);

export function Chip({ row }: { row: DemoHomeRow }) {
  const label = demoChipLabel(row);
  if (!label) return null;
  return <span className={`demo-chip demo-chip-${row.lifecycle}`} data-testid="demo-lifecycle">{label}</span>;
}

/**
 * The row's times, only the real ones. Stored instants, shown in ET.
 * X/RSS with a publish time: Posted + Spotted. ESPN: Seen (never Posted).
 * X/RSS without one: Spotted.
 */
export function rowTimesText(row: DemoHomeRow): string {
  if (row.postedAt) return `Posted ${dayTime(row.postedAt)} · Spotted ${timeAfter(row.spottedAt, row.postedAt)}`;
  return `${row.kind === "espn" ? "Seen" : "Spotted"} ${dayTime(row.spottedAt)}`;
}

/**
 * One metadata line: source name once, its type (not for ESPN, whose name
 * already says it), the real times, "N sources" only when N >= 2 and the chip
 * does not already say it, and the link out.
 *   "ESPN injury list · Seen Thu 3:47 PM ET"
 *   "@sample · National reporter · Posted Sat 10:02 AM ET · Spotted 10:05 AM ET · View post ↗"
 */
export function RowMeta({ row, from = false }: { row: DemoHomeRow; from?: boolean }) {
  const parts: ReactNode[] = [];
  parts.push(<Link key="src" href={`/sources/${encodeURIComponent(row.source.id)}`} className="demo-src">{sourceLabel(row.source)}</Link>);
  if (row.source.type !== "espn_structured") parts.push(<span key="type" className="demo-type">{demoSourceTypeLabel(row.source)}</span>);
  parts.push(<span key="times" className="demo-times" data-testid="demo-times">{rowTimesText(row)}</span>);
  if (row.statusSourceCount >= 2 && row.lifecycle !== "Sources") parts.push(<span key="n" className="demo-type">{plural(row.statusSourceCount, "source")}</span>);
  if (row.link) {
    parts.push(
      <a key="out" className="demo-out" href={row.link} target="_blank" rel="noopener noreferrer nofollow"
         onClick={() => demoTrack("demo_link_out", { kind: row.kind })}>
        View {row.kind === "x" ? "post" : "article"} ↗
      </a>,
    );
  }
  return (
    <div className="demo-meta" data-testid="demo-meta">
      {from && <>From </>}
      {parts.map((p, i) => <span key={i}>{i > 0 && " · "}{p}</span>)}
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
        {!showPlayer && <span className="demo-status demo-status-inline">{demoSummaryDisplay(row)}</span>}
        <Chip row={row} />
      </div>
      {showPlayer && <div className="demo-status">{demoSummaryDisplay(row)}</div>}
      <RowMeta row={row} />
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

/** Sets the tab title while the page is mounted. */
export function useDemoTitle(title: string): void {
  useEffect(() => {
    const prev = document.title;
    document.title = `${title} · EdgeSetter replay`;
    return () => { document.title = prev; };
  }, [title]);
}

/** Page heading block. Sets the tab title too. */
export function PageHead({ title, kicker, children }: { title: string; kicker?: ReactNode; children?: ReactNode }) {
  useDemoTitle(title);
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
