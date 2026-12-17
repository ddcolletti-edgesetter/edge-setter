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
 *   --trace="Van Ginkel,Gibbs,Pitts"   every X/RSS and in-window ESPN row whose
 *                                      player or text contains a term, before and after the fixes
 *   --cards                            story-card review only (audit-cards.ts): per card, the stored
 *                                      reports (source, times, raw status) with our headline and
 *                                      description. Redirect to a file OUTSIDE the repo:
 *     node dist/audit-demo-snapshot.cjs /var/data/pipeline.db --week=14 --cards > /tmp/demo-week14-cards.md
 *   --status-map                       status map only (audit-status-map.ts): per status, the distinct
 *                                      words that gave it (player names → [P]), counts, one example
 *                                      source each; then every row the rule before the review fixes
 *                                      kept as Activated, with its stored text. Terminal only:
 *     node dist/audit-demo-snapshot.cjs /var/data/pipeline.db --week=14 --status-map
 *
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
  DEMO_FIXES_ALL,
  DEMO_FIXES_NONE,
  buildDemoSnapshot,
  type DemoNewsKeep,
  type DemoParserFixes,
  type DemoTeamLookup,
  type DemoNewsDrop,
  type DemoNewsDropReason,
  type DemoNewsRow,
  type DemoEspnRow,
} from "../demo/build-snapshot";
import { readDemoInputs } from "../demo/read-inputs";
import { countDemoWeek, findDemoProblems, type DemoProblem } from "../demo/audit-summary";
import { writeCardReview } from "../demo/audit-cards";
import { writeStatusMap } from "../demo/audit-status-map";
import { argValue as arg, resolveDemoWeekArgs } from "../demo/weeks";
import { canonicalNflCode, demoChipLabel, type DemoSnapshot } from "../../shared/demo-snapshot";

/** The five buckets asked for, then the builder's own reason inside each. */
const BUCKETS: Array<{ name: string; reasons: DemoNewsDropReason[] }> = [
  { name: "No status stated", reasons: ["no_text", "no_status"] },
  { name: "Conflicting statuses", reasons: ["conflicting", "multi_player"] },
  { name: "No team", reasons: ["no_team", "ambiguous_team"] },
  { name: "Before week start", reasons: ["posted_before_start"] },
  {
    name: "Other",
    reasons: ["no_player", "negated", "hedged", "in_game", "posted_after_clock", "duplicate", "received_outside_window", "not_x_or_rss"],
  },
];

const REASON_NOTE: Record<DemoNewsDropReason, string> = {
  no_text: "no headline/notes text",
  no_status: "text states no status",
  conflicting: "text states 2+ different statuses",
  multi_player: "text names 2+ players and no status phrase sits next to this player's name",
  no_team: "no NFL team stored (blank or junk, e.g. FLA) and no ESPN row places the name on a team",
  posted_before_start: "published before the week window opened",
  ambiguous_team: "no NFL team stored, and this week's ESPN rows (or, for a blank team, all ESPN rows) put the name on 2+ teams",
  hedged: "a Week 14 phrase after a hedge (could, feared, avoided, if ...)",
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

type Run = { name: string; snap: DemoSnapshot; drops: Map<string, DemoNewsDrop> };

function writeFixes(
  p: (s?: string) => void,
  runs: Run[],
  alone: Array<{ k: string; snap: DemoSnapshot }>,
  lookups: DemoTeamLookup[],
  newsRows: DemoNewsRow[],
  espnRows: DemoEspnRow[],
  terms: string[],
  start: string,
): void {
  const by = (s: DemoSnapshot, k: string) => s.items.filter((i) => i.kind === k).length;
  const newsIds = (s: DemoSnapshot) => new Set(s.items.filter((i) => i.kind !== "espn").map((i) => i.id));
  const before = runs[0];
  const after = runs[runs.length - 1];
  const textOf = (r: DemoNewsRow | undefined) => (r ? str(r.source_id.startsWith("x_") ? r.payload?.notes ?? r.payload?.headline : r.payload?.headline) : null);
  const rowById = new Map(newsRows.map((r) => [r.id, r]));

  p("## Week 14 parser fixes: before and after");
  p();
  p(`X/RSS rows read: ${newsRows.length}.`);
  p();
  p("| Run | ESPN | RSS | X | X/RSS kept | X/RSS left out | Added by this step |");
  p("|---|---:|---:|---:|---:|---:|---:|");
  let prev: number | null = null;
  for (const r of runs) {
    const kept = by(r.snap, "rss") + by(r.snap, "x");
    p(`| ${r.name} | ${by(r.snap, "espn")} | ${by(r.snap, "rss")} | ${by(r.snap, "x")} | ${kept} | ${newsRows.length - kept} | ${prev == null ? "—" : kept - prev} |`);
    prev = kept;
  }
  p();
  const base = by(before.snap, "rss") + by(before.snap, "x");
  p(`Each fix alone (from "before"): ${alone.map((a) => `${a.k} ${by(a.snap, "rss") + by(a.snap, "x") - base >= 0 ? "+" : ""}${by(a.snap, "rss") + by(a.snap, "x") - base}`).join(", ")}. A row that needs two fixes counts under the later step above and under neither fix alone.`);
  p();

  const beforeIds = newsIds(before.snap);
  const afterIds = newsIds(after.snap);
  const firstKeptAt = (id: string) => runs.find((r) => newsIds(r.snap).has(id))?.name ?? "?";
  const newly = after.snap.items.filter((i) => i.kind !== "espn" && !beforeIds.has(i.id)).reverse();
  p(`### Newly kept rows: ${newly.length}`);
  p();
  p("| Source | Player (stored → shown) | Team (stored → shown) | Old reason | New status | Kept from step | Text |");
  p("|---|---|---|---|---|---|---|");
  for (const i of newly) {
    const r = rowById.get(i.id);
    const stored = r ? str(r.player) ?? str(r.player_candidate) ?? "—" : "?";
    const storedTeam = r ? str(r.team) ?? "(blank)" : "?";
    p(`| ${i.sourceId} | ${stored === i.player ? i.player : `${stored} → ${i.player}`} | ${storedTeam === i.team ? i.team : `${storedTeam} → ${i.team}`} | ${before.drops.get(i.id)?.reason ?? "?"} | ${i.statusLabel} | ${firstKeptAt(i.id)} | ${cell(textOf(r), 200)} |`);
  }
  p();
  const lost = before.snap.items.filter((i) => i.kind !== "espn" && !afterIds.has(i.id)).reverse();
  p(`### Rows kept before and left out now: ${lost.length}`);
  p();
  if (lost.length) {
    p("| Source | Player | Team | Old status | New reason | Text |");
    p("|---|---|---|---|---|---|");
    for (const i of lost) p(`| ${i.sourceId} | ${i.player} | ${i.team} | ${i.statusLabel} | ${after.drops.get(i.id)?.reason ?? "?"} | ${cell(textOf(rowById.get(i.id)), 200)} |`);
    p();
  }

  // Team lookups on this week's ESPN rows, by stored code.
  p("### Team lookup by stored code (this week's ESPN rows; blank also falls back to all ESPN rows)");
  p();
  const groups = new Map<string, Map<string, number>>();
  for (const l of lookups) {
    const code = l.storedTeam ? l.storedTeam.toUpperCase() : "(blank)";
    const outcome = l.team ? `→ ${l.team}` : l.candidates.length > 1 ? `ambiguous (${l.candidates.join("/")})` : "no ESPN row";
    if (!groups.has(code)) groups.set(code, new Map());
    groups.get(code)!.set(outcome, (groups.get(code)!.get(outcome) ?? 0) + 1);
  }
  p("| Stored code | Outcome | Rows |");
  p("|---|---|---:|");
  for (const [code, m] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    for (const [o, n] of [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) p(`| ${code} | ${o} | ${n} |`);
  }
  p();
  p("Each row's player is looked up by name; a code maps to no team by itself. Per-row detail:");
  p();
  p("| Stored code | Player | Outcome | Text |");
  p("|---|---|---|---|");
  for (const l of lookups.filter((x) => x.storedTeam)) {
    p(`| ${l.storedTeam} | ${l.player} | ${l.team ? `→ ${l.team}` : l.candidates.length > 1 ? `ambiguous (${l.candidates.join("/")})` : "no ESPN row"} | ${cell(textOf(l.row), 160)} |`);
  }
  p();

  if (terms.length) {
    const hit = (...vals: Array<string | null | undefined>) => vals.some((v) => v && terms.some((t) => v.toLowerCase().includes(t)));
    const outcome = (run: Run, id: string) => {
      const item = run.snap.items.find((i) => i.id === id);
      if (item) return `kept: ${item.player} (${item.team}) ${item.statusLabel}${demoChipLabel(item) ? `, ${demoChipLabel(item)}` : ""}`;
      const d = run.drops.get(id);
      return d ? `left out: ${d.reason}${d.textReason !== "ok" && d.textReason !== d.reason ? ` (text: ${d.textReason})` : ""}` : "not read";
    };
    p(`### Trace: ${terms.join(", ")}`);
    p();
    p("| Received (UTC) | Source | Stored player | Stored team | Before | After | Text |");
    p("|---|---|---|---|---|---|---|");
    for (const r of [...newsRows].sort((a, b) => a.received_at.localeCompare(b.received_at))) {
      if (!hit(r.player, r.player_candidate, textOf(r))) continue;
      p(`| ${r.received_at} | ${r.source_id} | ${cell(r.player ?? r.player_candidate, 40)} | ${cell(r.team, 10)} | ${outcome(before, r.id)} | ${outcome(after, r.id)} | ${cell(textOf(r), 200)} |`);
    }
    p();
    p("ESPN injury-list rows in the window for those names (ESPN rows are not changed by these fixes):");
    p();
    p("| Seen (UTC) | Player | Team | Designation | In the snapshot |");
    p("|---|---|---|---|---|");
    const startMs = Date.parse(start);
    for (const r of [...espnRows].sort((a, b) => a.received_at.localeCompare(b.received_at))) {
      if (Date.parse(r.received_at) < startMs || !hit(r.player)) continue;
      const item = after.snap.items.find((i) => i.id === r.id);
      p(`| ${r.received_at} | ${r.player} | ${r.team ?? "—"} | ${r.designation ?? "—"} | ${item ? `yes: ${item.statusLabel}` : "no (not a change)"} |`);
    }
    p();
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const parsed = resolveDemoWeekArgs(args);
  const nExamples = Number(arg(args, "examples") ?? 10);
  const nEspn = Number(arg(args, "espn-sample") ?? 10);
  if (!parsed.ok) {
    console.error(`${parsed.error}\nusage: audit-demo-snapshot <pipeline.db> --week=N [--start=ISO --end=ISO --clock=ISO] [--examples=10] [--espn-sample=10] [--trace=terms] [--cards] [--status-map]`);
    process.exit(2);
  }
  const { dbPath, week, start, end, clock } = parsed;

  const { games, espnRows, newsRows, knownPlayerNames } = readDemoInputs(dbPath, start, end, clock);
  const drops: DemoNewsDrop[] = [];
  const lookups: DemoTeamLookup[] = [];
  const base = { week, windowStart: start, windowEnd: end, clock, generatedAt: new Date().toISOString(), games, espnRows, newsRows, knownPlayerNames };
  const keeps: DemoNewsKeep[] = [];
  const snapshot = buildDemoSnapshot({ ...base, onNewsDrop: (d) => drops.push(d), onTeamLookup: (l) => lookups.push(l), onNewsKeep: (k) => keeps.push(k) });
  if (args.includes("--status-map")) {
    const beforeKeeps: DemoNewsKeep[] = [];
    const beforeSnap = buildDemoSnapshot({ ...base, fixes: { ...DEMO_FIXES_ALL, designatedReturn: false }, onNewsKeep: (k) => beforeKeeps.push(k) });
    console.log([
      `# Week ${week} demo status map (clock ${clock}, window ${start} → ${end})`,
      "",
      "Quotes stored third-party text. Read it in the terminal; do not commit it.",
      "",
      ...writeStatusMap({ snapshot, keeps, espnRows, knownPlayerNames, before: { snapshot: beforeSnap, keeps: beforeKeeps }, drops }),
    ].join("\n"));
    return;
  }
  if (args.includes("--cards")) {
    console.log([
      `# Week ${week} demo story-card review (clock ${clock}, window ${start} → ${end})`,
      "",
      "Quotes stored third-party text. Keep this file out of the repo.",
      "",
      ...writeCardReview({ snapshot, newsRows, espnRows }),
    ].join("\n"));
    return;
  }
  // The same week with the parser fixes off, then added one at a time (team, phrases, surname, designated to return).
  const steps: Array<{ name: string; fixes: DemoParserFixes }> = [
    { name: "before (no fixes)", fixes: DEMO_FIXES_NONE },
    { name: "+ team lookup", fixes: { ...DEMO_FIXES_NONE, team: true } },
    { name: "+ phrases", fixes: { ...DEMO_FIXES_NONE, team: true, phrases: true } },
    { name: "+ surname", fixes: { ...DEMO_FIXES_NONE, team: true, phrases: true, surname: true } },
    { name: "+ designated to return (after, all fixes)", fixes: DEMO_FIXES_ALL },
  ];
  const runs = steps.map((st) => {
    const d: DemoNewsDrop[] = [];
    const snap = buildDemoSnapshot({ ...base, fixes: st.fixes, onNewsDrop: (x) => d.push(x) });
    return { ...st, snap, drops: new Map(d.map((x) => [x.row.id, x])) };
  });
  const alone = (["team", "phrases", "surname", "designatedReturn"] as const).map((k) => ({
    k, snap: buildDemoSnapshot({ ...base, fixes: { ...DEMO_FIXES_NONE, [k]: true } }),
  }));
  const terms = (arg(args, "trace") ?? "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  drops.sort((a, b) => a.row.received_at.localeCompare(b.row.received_at) || a.row.id.localeCompare(b.row.id));

  const out: string[] = [];
  const p = (s = "") => out.push(s);
  const items = snapshot.items;
  const kept = (k: string) => items.filter((i) => i.kind === k).length;
  const newsKept = items.filter((i) => i.kind !== "espn").length;

  p(`# Week ${week} demo audit (clock ${clock}, window ${start} → ${end})`);
  p();
  writeFixes(p, runs, alone, lookups, newsRows, espnRows, terms, start);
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
