/**
 * Audit one replay week: why X/RSS rows were left out of the demo snapshot,
 * plus the kept RSS items and a sample of ESPN items to check by hand.
 *
 *   node dist/audit-demo-snapshot.cjs /var/data/pipeline.db --week=14 [--examples=10] [--espn-sample=10]
 *   node dist/audit-demo-snapshot.cjs /var/data/pipeline.db \
 *     --week=N --start=ISO --end=ISO --clock=ISO [--examples=10] [--espn-sample=10]
 *
 * A week in DEMO_WEEKS (server/demo/weeks.ts) needs only --week, with the same
 * window and clock the export uses, so the audit sees exactly the exported rows.
 * Starts with a week summary and the "check by hand" lists (audit-summary.ts).
 *
 * Read-only: the same reader as export-demo-snapshot (readonly, query_only)
 * and the same builder, run with an audit hook that only reports. Writes no
 * file. Prints Markdown to stdout.
 *
 * The output quotes third-party headlines and post text so each verdict can be
 * checked. Read it in the terminal; do not commit it or paste it into the
 * public repo.
 */
import {
  buildDemoSnapshot,
  type DemoNewsDrop,
  type DemoNewsDropReason,
  type DemoNewsRow,
} from "../demo/build-snapshot";
import { readDemoInputs } from "../demo/read-inputs";
import { countDemoWeek, findDemoProblems, type DemoProblem } from "../demo/audit-summary";
import { argValue as arg, resolveDemoWeekArgs } from "../demo/weeks";
import { canonicalNflCode, demoChipLabel } from "../../shared/demo-snapshot";

/** The five buckets asked for, then the builder's own reason inside each. */
const BUCKETS: Array<{ name: string; reasons: DemoNewsDropReason[] }> = [
  { name: "No status stated", reasons: ["no_text", "no_status"] },
  { name: "Conflicting statuses", reasons: ["conflicting", "multi_player"] },
  { name: "No team", reasons: ["no_team"] },
  { name: "Before week start", reasons: ["posted_before_start"] },
  {
    name: "Other",
    reasons: ["no_player", "negated", "in_game", "posted_after_clock", "duplicate", "received_outside_window", "not_x_or_rss"],
  },
];

const REASON_NOTE: Record<DemoNewsDropReason, string> = {
  no_text: "no headline/notes text",
  no_status: "text states no status",
  conflicting: "text states 2+ different statuses",
  multi_player: "text names 2+ players and no status phrase sits next to this player's name",
  no_team: "stored team is not an NFL code (junk, e.g. FLA), or none stored and ESPN does not place the name on exactly one team",
  posted_before_start: "published before the week window opened",
  no_player: "no player or player_candidate",
  negated: "a status word with a negation just before it",
  in_game: "in-game wording (e.g. questionable to return)",
  posted_after_clock: "published after the demo clock",
  duplicate: "same source already gave this player this status",
  received_outside_window: "received outside [start, clock] (query margin)",
  not_x_or_rss: "source is not X or RSS",
};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const cell = (v: unknown, max = 160): string => {
  const s = str(v) ?? "";
  const one = s.replace(/\s+/g, " ").replace(/\|/g, "/");
  return one.length > max ? `${one.slice(0, max - 1)}…` : one || "—";
};
const linkOf = (r: DemoNewsRow): string => str(r.payload?.source_url) ?? "(no link stored)";
const kindOf = (sourceId: string) => (sourceId.startsWith("x_") ? "x" : sourceId.startsWith("rss_") ? "rss" : "other");

/** n items spread evenly through the list (first, last and between), in list order. */
function spread<T>(list: T[], n: number): T[] {
  if (list.length <= n) return list;
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(list[Math.round((i * (list.length - 1)) / (n - 1))]);
  return out;
}

const PROBLEM_TITLE: Record<DemoProblem["kind"], string> = {
  multi_player: "Possible wrong status from a multi-player headline (text names another player)",
  junk_name: "Possible junk player names",
  hyphen_cut: "Possible truncated hyphenated names",
};

function writeSummary(
  p: (s?: string) => void,
  c: ReturnType<typeof countDemoWeek>,
  found: ReturnType<typeof findDemoProblems>,
): void {
  p("## Week summary");
  p();
  p("| | Count |");
  p("|---|---:|");
  p(`| Items | ${c.items} |`);
  p(`| &nbsp;&nbsp;ESPN | ${c.bySourceType.espn} |`);
  p(`| &nbsp;&nbsp;RSS | ${c.bySourceType.rss} |`);
  p(`| &nbsp;&nbsp;X | ${c.bySourceType.x} |`);
  p(`| Items with a real posted time | ${c.withPostedTime.total} (X ${c.withPostedTime.x}, RSS ${c.withPostedTime.rss}; ESPN rows never have one) |`);
  p(`| Players | ${c.players} |`);
  p(`| Players with 2+ sources | ${c.playersTwoPlusSources} |`);
  p(`| Players whose earliest row is an X post | ${c.playersXEarliest} |`);
  p();
  p("Earliest = posted time, or spotted time when a row has none (all ESPN rows).");
  p();
  p(`### X sources in the snapshot: ${c.xSources.length}`);
  p();
  if (c.xSources.length) {
    p("| Source name shown | Handle | Items |");
    p("|---|---|---:|");
    for (const s of c.xSources) p(`| ${s.name} | @${s.handle ?? "?"} | ${s.items} |`);
    p();
  }
  if (c.xEarliestPlayers.length) {
    p("### Players whose earliest row is an X post");
    p();
    p("| Player | Team | X source | Posted | Other sources |");
    p("|---|---|---|---|---:|");
    for (const r of c.xEarliestPlayers) p(`| ${r.player} | ${r.team} | ${r.source} | ${r.at} | ${r.otherSources} |`);
    p();
  }
  p("## Check by hand (flags only, nothing fixed)");
  p();
  for (const kind of ["multi_player", "junk_name", "hyphen_cut"] as const) {
    const rows = found.problems.filter((x) => x.kind === kind);
    p(`### ${PROBLEM_TITLE[kind]}: ${rows.length}`);
    p();
    if (!rows.length) continue;
    p("| Source | Player | Team | Our status | Why flagged | Text the status was read from |");
    p("|---|---|---|---|---|---|");
    for (const x of rows) p(`| ${x.item.sourceId} | ${x.item.player} | ${x.item.team} | ${x.item.statusLabel} | ${cell(x.note, 80)} | ${cell(x.text, 200)} |`);
    p();
  }
  const badRows = found.badTeams.reduce((n, b) => n + b.rows, 0);
  p(`### Non-NFL team codes stored on this week's rows: ${found.badTeams.length} codes, ${badRows} rows (all left out of the snapshot)`);
  p();
  if (found.badTeams.length) {
    p("| Code | Rows | X | RSS | ESPN |");
    p("|---|---:|---:|---:|---:|");
    for (const b of found.badTeams) p(`| ${b.code} | ${b.rows} | ${b.x} | ${b.rss} | ${b.espn} |`);
    p();
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const parsed = resolveDemoWeekArgs(args);
  const nExamples = Number(arg(args, "examples") ?? 10);
  const nEspn = Number(arg(args, "espn-sample") ?? 10);
  if (!parsed.ok) {
    console.error(`${parsed.error}\nusage: audit-demo-snapshot <pipeline.db> --week=N [--start=ISO --end=ISO --clock=ISO] [--examples=10] [--espn-sample=10]`);
    process.exit(2);
  }
  const { dbPath, week, start, end, clock } = parsed;

  const { games, espnRows, newsRows, knownPlayerNames } = readDemoInputs(dbPath, start, end, clock);
  const drops: DemoNewsDrop[] = [];
  const snapshot = buildDemoSnapshot({
    week, windowStart: start, windowEnd: end, clock, generatedAt: new Date().toISOString(),
    games, espnRows, newsRows, knownPlayerNames, onNewsDrop: (d) => drops.push(d),
  });
  drops.sort((a, b) => a.row.received_at.localeCompare(b.row.received_at) || a.row.id.localeCompare(b.row.id));

  const out: string[] = [];
  const p = (s = "") => out.push(s);
  const items = snapshot.items;
  const kept = (k: string) => items.filter((i) => i.kind === k).length;
  const newsKept = items.filter((i) => i.kind !== "espn").length;

  p(`# Week ${week} demo audit (clock ${clock}, window ${start} → ${end})`);
  p();
  writeSummary(p, countDemoWeek(snapshot), findDemoProblems(snapshot, newsRows, espnRows, knownPlayerNames));
  p("## Why X/RSS rows were left out");
  p();
  p(`Snapshot: ${items.length} items (ESPN ${kept("espn")}, RSS ${kept("rss")}, X ${kept("x")}).`);
  p(`X/RSS rows read: ${newsRows.length} (X ${newsRows.filter((r) => kindOf(r.source_id) === "x").length}, RSS ${newsRows.filter((r) => kindOf(r.source_id) === "rss").length}). Kept ${newsKept}, left out ${drops.length}.`);
  if (newsKept + drops.length !== newsRows.length) p(`WARNING: kept + left out (${newsKept + drops.length}) != rows read (${newsRows.length}).`);
  p();
  p("Each row is counted once, under the first check it fails, in the builder's order:");
  p("received in window → player → team → status from text → published time → duplicate.");
  p("So a row with no team is counted under No team even if its text also has no status; the `text says` column shows what the status check gives for every row.");
  p();

  p("## Counts");
  p();
  p("| Reason | Rows | X | RSS |");
  p("|---|---:|---:|---:|");
  for (const b of BUCKETS) {
    const rows = drops.filter((d) => b.reasons.includes(d.reason));
    p(`| **${b.name}** | **${rows.length}** | ${rows.filter((d) => kindOf(d.row.source_id) === "x").length} | ${rows.filter((d) => kindOf(d.row.source_id) === "rss").length} |`);
    if (b.reasons.length > 1) {
      for (const r of b.reasons) {
        const sub = rows.filter((d) => d.reason === r);
        if (sub.length) p(`| &nbsp;&nbsp;${r}: ${REASON_NOTE[r]} | ${sub.length} | ${sub.filter((d) => kindOf(d.row.source_id) === "x").length} | ${sub.filter((d) => kindOf(d.row.source_id) === "rss").length} |`);
      }
    }
  }
  p();

  // What the status check says about rows dropped before it ran (no team / no player).
  const early = drops.filter((d) => d.reason === "no_team" || d.reason === "no_player");
  if (early.length) {
    const tally = new Map<string, number>();
    for (const d of early) tally.set(d.textReason, (tally.get(d.textReason) ?? 0) + 1);
    p(`Rows left out for no team / no player, by what their text says: ${[...tally].map(([k, v]) => `${k} ${v}`).join(", ")}.`);
    p();
  }

  for (const b of BUCKETS) {
    const rows = drops.filter((d) => b.reasons.includes(d.reason));
    if (!rows.length) continue;
    p(`## ${b.name}: ${rows.length} rows, ${Math.min(nExamples, rows.length)} examples (spread through the week)`);
    p();
    p("| Received (UTC) | Published | Source | Player | Team | Reason | Text says | Headline / post text | Link |");
    p("|---|---|---|---|---|---|---|---|---|");
    for (const d of spread(rows, nExamples)) {
      const r = d.row;
      const said = d.textStatus ? `${d.textReason}: ${d.textStatus}` : d.textReason;
      p(`| ${r.received_at} | ${cell(r.payload?.published_at, 40)} | ${r.source_id} | ${cell(r.player ?? r.player_candidate, 40)} | ${cell(r.team, 12)} | ${d.reason} | ${said} | ${cell(d.text)} | ${linkOf(r)} |`);
    }
    p();
  }

  // Kept RSS items, with the headline the status was read from.
  const byId = new Map(newsRows.map((r) => [r.id, r]));
  const rss = items.filter((i) => i.kind === "rss");
  p(`## Kept RSS items: ${rss.length}`);
  p();
  p("| # | Player | Team | Status | Our summary | Chip | Posted | Headline | Source link |");
  p("|---|---|---|---|---|---|---|---|---|");
  rss.forEach((i, n) => {
    const r = byId.get(i.id);
    p(`| ${n + 1} | ${i.player} | ${i.team} | ${i.statusLabel} | ${i.summary} | ${demoChipLabel(i) ?? "—"} | ${i.postedAt ?? "unknown"} | ${cell(r?.payload?.headline)} | ${i.link ?? "(no link stored)"} |`);
  });
  p();

  // ESPN sample, with the designation it changed from: the previous row inside the window, as the builder compares.
  const espnSorted = [...espnRows].sort((a, b) => a.received_at.localeCompare(b.received_at) || a.id.localeCompare(b.id));
  const espnItems = items.filter((i) => i.kind === "espn").reverse(); // oldest first
  p(`## ESPN sample: ${Math.min(nEspn, espnItems.length)} of ${espnItems.length} (spread through the week)`);
  p();
  p("| Seen (UTC) | Player | Team | Status | Our summary | Chip | Changed from | Previous row seen |");
  p("|---|---|---|---|---|---|---|---|");
  for (const i of spread(espnItems, nEspn)) {
    const prev = espnSorted
      .filter((r) => r.id !== i.id && r.player.toLowerCase() === i.player.toLowerCase()
        && canonicalNflCode(r.team) === i.team && r.received_at < i.spottedAt && Date.parse(r.received_at) >= Date.parse(start))
      .pop();
    p(`| ${i.spottedAt} | ${i.player} | ${i.team} | ${i.statusLabel} | ${i.summary} | ${demoChipLabel(i) ?? "— (Seen only)"} | ${prev ? cell(prev.designation ?? "none", 20) : "first row on record"} | ${prev?.received_at ?? "—"} |`);
  }
  p();
  p("ESPN rows store no link; the ESPN injury list is one feed, so there is no per-row URL.");

  console.log(out.join("\n"));
}

main();
