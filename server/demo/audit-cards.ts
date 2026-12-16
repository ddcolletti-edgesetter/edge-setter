/**
 * Story-card review for the demo audit (`--cards`): for every card the demo
 * would show, the stored reports behind it (source, times, raw status as
 * stored) next to our headline and description, so each sentence can be
 * checked against the data it came from.
 *
 * The output quotes stored third-party text (the headline or post text a
 * status was read from). Read it in the terminal or redirect it to a file
 * outside the repo; never commit it.
 */
import type { DemoHomeRow, DemoSnapshot } from "../../shared/demo-snapshot";
import { buildStoryCards, pickLeadCard, type DemoStoryCard } from "../../shared/demo-story";
import type { DemoEspnRow, DemoNewsRow } from "./build-snapshot";
import { demoRows } from "./views";

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const cell = (v: unknown, max = 200): string => {
  const one = (str(v) ?? "").replace(/\s+/g, " ").replace(/\|/g, "/");
  return one.length > max ? `${one.slice(0, max - 1)}…` : one || "—";
};

/** The text an X/RSS row's status was read from, as the builder reads it. */
const newsText = (r: DemoNewsRow): string | null =>
  str(r.source_id.startsWith("x_") ? r.payload?.notes ?? r.payload?.headline : r.payload?.headline);

export interface CardReviewInput {
  snapshot: DemoSnapshot;
  newsRows: DemoNewsRow[];
  espnRows: DemoEspnRow[];
}

/** Where a card shows on Home: lead, grid, or the ESPN-only list. */
function placeOf(card: DemoStoryCard, lead: DemoStoryCard | null): string {
  if (card === lead) return "Home lead";
  return card.tier === 3 ? "Home: ESPN-only list (compact row, card on player/game pages)" : `Home grid (tier ${card.tier})`;
}

function roleOf(card: DemoStoryCard, row: DemoHomeRow): string {
  if (row.id === card.primary.id) return "Who reported it";
  if (card.also.some((r) => r.id === row.id)) return "Also reported by";
  if (card.prior?.id === row.id) return "Prior status";
  return "timeline";
}

/** Markdown, one section per card, in Home order (lead, grid, ESPN-only). */
export function writeCardReview(input: CardReviewInput): string[] {
  const { snapshot } = input;
  const news = new Map(input.newsRows.map((r) => [r.id, r]));
  const espn = new Map(input.espnRows.map((r) => [r.id, r]));
  const cards = buildStoryCards(demoRows(snapshot), snapshot);
  const lead = pickLeadCard(cards);
  const ordered = lead ? [lead, ...cards.filter((c) => c !== lead)] : cards;

  const out: string[] = [];
  const p = (s = "") => out.push(s);
  p(`## Story cards: ${ordered.length}`);
  p();
  p("Per card: our headline and description, then every stored row on the player this week, oldest first.");
  p("Raw status = ESPN's stored designation and body part, or for X/RSS the stored text the status was read from.");
  p("Times: Posted = payload.published_at as stored; Seen/Spotted = received_at (when our ingest stored the row).");
  p();
  ordered.forEach((c, i) => {
    p(`### ${i + 1}. ${c.player} (${c.team.code}): ${c.statusLabel}`);
    p();
    p(`- Place: ${placeOf(c, lead)}; chip: ${c.chip ?? "none (ESPN injury list only)"}; sources for this status: ${c.sourceCount}`);
    p(`- Headline: ${c.headline}`);
    p(`- Description: ${c.description}`);
    p();
    p("| Role | Source | Kind | Posted (stored) | Seen / spotted (received_at) | Raw status | Our status | Link |");
    p("|---|---|---|---|---|---|---|---|");
    for (const r of c.timeline) {
      let raw = "(stored row not found)";
      let posted = "—";
      const e = espn.get(r.id);
      const n = news.get(r.id);
      if (r.kind === "espn" && e) raw = `${e.designation ?? "—"}${e.body_part ? ` / ${e.body_part}` : ""}`;
      if (r.kind !== "espn" && n) {
        raw = cell(newsText(n));
        posted = cell(n.payload?.published_at, 40);
      }
      p(`| ${roleOf(c, r)} | ${r.source.name} (${r.sourceId}) | ${r.kind} | ${posted} | ${r.kind === "espn" ? "Seen" : "Spotted"}: ${r.spottedAt} | ${raw} | ${r.statusLabel} | ${r.link ?? "—"} |`);
    }
    p();
  });
  return out;
}
