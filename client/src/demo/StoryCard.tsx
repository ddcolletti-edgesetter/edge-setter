/**
 * Replay demo story card, top to bottom:
 *   1. team-color panel in place of a photo: player, team, status pill
 *   2. headline and description (template copy from shared/demo-story.ts)
 *   3. divider, then "Who reported it": source, type, posted/spotted times, the
 *      credit line when the stored text credits a handle ("The post credits @x."), link out
 *   4. "Status timeline": every kept row on the player this week, oldest first
 *   5. "Also reported by", when other sources gave the same status
 * No logos, photos or helmets; chips keep their meaning colors.
 */
import type { CSSProperties } from "react";
import { Link } from "wouter";
import { demoChipLabel, demoSourceTypeLabel, type DemoHomeRow } from "@shared/demo-snapshot";
import { demoStatusDisplay, storyCreditLine, storyRowTime, storyTimeKind, type DemoStoryCard } from "@shared/demo-story";
import { demoTrack } from "./analytics";
import { Chip, rowTimesText, sourceLabel } from "./components";
import { dayTime } from "./format";
import { teamPanelColors } from "./teamTheme";

function SourceLink({ row }: { row: DemoHomeRow }) {
  return <Link href={`/sources/${encodeURIComponent(row.source.id)}`} className="demo-src">{sourceLabel(row.source)}</Link>;
}

/** "Read the original at RotoWire ↗", only when the row has a link. */
function OriginalLink({ row }: { row: DemoHomeRow }) {
  if (!row.link) return null;
  return (
    <a className="demo-out" href={row.link} target="_blank" rel="noopener noreferrer nofollow"
       onClick={() => demoTrack("demo_link_out", { kind: row.kind })} data-testid="demo-card-original">
      Read the original at {sourceLabel(row.source)} ↗
    </a>
  );
}

/** "Posted Tue 11:20 AM ET" / "Seen Tue 3:47 PM ET" / "Spotted …": the time the row sorts by. */
export const timelineTimeText = (row: DemoHomeRow): string => `${storyTimeKind(row)} ${dayTime(storyRowTime(row))}`;

function CardChip({ card }: { card: DemoStoryCard }) {
  if (!card.chip || !card.lifecycle) return null;
  return <span className={`demo-chip demo-chip-${card.lifecycle}`} data-testid="demo-card-chip">{card.chip}</span>;
}

export function StoryCard({ card, lead = false, linkPlayer = true }: { card: DemoStoryCard; lead?: boolean; linkPlayer?: boolean }) {
  const panel = teamPanelColors(card.team.code);
  const p = card.primary;
  const credit = storyCreditLine(p);
  const playerHref = `/players/${card.playerId}`;
  const style = { "--card-stripe": panel.stripe } as CSSProperties;
  // The exact team primary, inline: nothing in the stylesheet may tint it.
  const panelStyle: CSSProperties = { background: panel.background, color: panel.ink };
  return (
    <article className={`demo-card${lead ? " demo-card-lead" : ""}`} style={style} data-testid="demo-story-card" data-player={card.playerId}>
      <div className="demo-card-panel" style={panelStyle} data-testid="demo-card-panel">
        <div className="demo-card-team">{card.team.name}</div>
        <div className="demo-card-player">
          {linkPlayer ? <Link href={playerHref}>{card.player}</Link> : card.player}
        </div>
        <span className="demo-card-pill" data-testid="demo-card-status">{demoStatusDisplay(card)}</span>
      </div>

      <div className="demo-card-body">
        <div className="demo-card-top"><CardChip card={card} /></div>
        {lead ? <h2 className="demo-card-headline" data-testid="demo-card-headline">{card.headline}</h2>
              : <h3 className="demo-card-headline" data-testid="demo-card-headline">{card.headline}</h3>}
        <p className="demo-card-desc" data-testid="demo-card-description">{card.description}</p>

        <hr className="demo-card-divider" />

        <section className="demo-card-part" data-testid="demo-card-who">
          <h4>Who reported it</h4>
          <div className="demo-meta">
            <SourceLink row={p} />
            {" · "}<span className="demo-type">{demoSourceTypeLabel(p.source)}</span>
            {" · "}<span className="demo-times" data-testid="demo-times">{rowTimesText(p)}</span>
          </div>
          {credit && <div className="demo-card-note" data-testid="demo-card-credit">{credit}</div>}
          {card.also.length > 0 && <div className="demo-card-note">Earliest report we have of this status.</div>}
          <OriginalLink row={p} />
        </section>

        <section className="demo-card-part" data-testid="demo-card-timeline">
          <h4>Status timeline</h4>
          <ol className="demo-timeline">
            {card.timeline.map((r) => (
              <li key={r.id} data-testid="demo-timeline-row">
                <span className="demo-times">{timelineTimeText(r)}</span>
                <span className="demo-timeline-src">{sourceLabel(r.source)}</span>
                <span className="demo-timeline-status">{demoStatusDisplay(r)}</span>
                {demoChipLabel(r) && <Chip row={r} />}
              </li>
            ))}
          </ol>
        </section>

        {card.also.length > 0 && (
          <section className="demo-card-part" data-testid="demo-card-also">
            <h4>Also reported by</h4>
            <ul className="demo-also">
              {card.also.map((r) => (
                <li key={r.id}>
                  <SourceLink row={r} />
                  {" · "}<span className="demo-type">{demoSourceTypeLabel(r.source)}</span>
                  {" · "}<span className="demo-times">{rowTimesText(r)}</span>
                  {r.link && <>{" · "}<OriginalLink row={r} /></>}
                </li>
              ))}
            </ul>
          </section>
        )}

        {linkPlayer && (
          <Link href={playerHref} className="demo-inline-link demo-card-more">{card.player}'s page</Link>
        )}
      </div>
    </article>
  );
}

/** The home and game-page grid. */
export function StoryGrid({ cards }: { cards: DemoStoryCard[] }) {
  return <div className="demo-cards" data-testid="demo-story-grid">{cards.map((c) => <StoryCard key={c.id} card={c} />)}</div>;
}
