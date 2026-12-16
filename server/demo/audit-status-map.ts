/**
 * Status map for the demo audit (`--status-map`): for each of our statuses,
 * the distinct words in the stored text that gave it, with player names
 * replaced by [P], a count, and one example source each. Then every row the
 * rule before the review fixes kept as Activated, with its stored text and what
 * it is now.
 *
 * Terminal only: the Activated list quotes stored third-party text. Do not
 * commit the output or paste it into the public repo.
 */
import type { DemoSnapshot } from "../../shared/demo-snapshot";
import type { DemoEspnRow, DemoNewsDrop, DemoNewsKeep } from "./build-snapshot";
import { STATUS } from "./status-from-text";

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const cell = (v: unknown, max = 200): string => {
  const one = (str(v) ?? "").replace(/\s+/g, " ").replace(/\|/g, "/");
  return one.length > max ? `${one.slice(0, max - 1)}…` : one || "—";
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SUFFIX = /^(?:jr|sr|ii|iii|iv|v)\.?$/i;

/** Every name to mask in a phrase: the row's player (full and surname), its stored names, and every known full name. */
function namesFor(keep: DemoNewsKeep, known: string[]): string[] {
  const own = [keep.player, str(keep.row.player), str(keep.row.player_candidate)].filter((n): n is string => !!n);
  const out = new Set<string>(own);
  for (const n of own) {
    const parts = n.trim().split(/\s+/).filter((w) => !SUFFIX.test(w));
    if (parts.length >= 2) out.add(parts.slice(1).join(" "));
    if (parts.length >= 2 && parts[parts.length - 1].length >= 3) out.add(parts[parts.length - 1]);
  }
  for (const n of known) out.add(n);
  return [...out].filter((n) => n.replace(/[^a-z]/gi, "").length >= 3).sort((a, b) => b.length - a.length);
}

/** "activated WR Mike Evans from IR" → "activated WR [P] from IR". Whitespace collapsed. */
export function maskPlayerNames(phrase: string, names: string[]): string {
  let out = phrase.replace(/\s+/g, " ").trim();
  for (const n of names) {
    if (!out.toLowerCase().includes(n.toLowerCase())) continue;
    const re = new RegExp(`(?<![\\w'])${n.trim().split(/\s+/).map(esc).join("\\s+")}(?![\\w])`, "gi");
    out = out.replace(re, "[P]");
  }
  return out;
}

type Hit = { phrase: string; kind: "x" | "rss" | "espn"; example: string };

export interface StatusMapInput {
  snapshot: DemoSnapshot;
  /** Kept X/RSS rows, from the builder's onNewsKeep. */
  keeps: DemoNewsKeep[];
  espnRows: DemoEspnRow[];
  knownPlayerNames: Iterable<string>;
  /** The same week under the rule before the review fixes (designatedReturn off). */
  before: { snapshot: DemoSnapshot; keeps: DemoNewsKeep[] };
  /** Drops of the current run, to say why a row the old rule kept is now left out. */
  drops: DemoNewsDrop[];
}

export function writeStatusMap(input: StatusMapInput): string[] {
  const out: string[] = [];
  const p = (s = "") => out.push(s);
  const known = [...new Set([...input.knownPlayerNames].map((n) => n.trim()).filter((n) => /\s/.test(n)))];
  const sourceName = new Map(input.snapshot.sources.map((s) => [s.id, s.handle ? `${s.name} (@${s.handle})` : s.name]));
  const espnById = new Map(input.espnRows.map((r) => [r.id, r]));

  const hits = new Map<string, Hit[]>();
  const add = (status: string, h: Hit) => {
    if (!hits.has(status)) hits.set(status, []);
    hits.get(status)!.push(h);
  };
  for (const k of input.keeps) {
    const kind = k.row.source_id.startsWith("x_") ? "x" : "rss";
    const phrase = k.phrase ? maskPlayerNames(k.phrase, namesFor(k, known)) : "(no phrase recorded)";
    add(k.status.key, { phrase, kind, example: `${sourceName.get(k.row.source_id) ?? k.row.source_id} [${k.row.source_id}, row ${k.row.id}]` });
  }
  for (const i of input.snapshot.items) {
    if (i.kind !== "espn") continue;
    const d = espnById.get(i.id)?.designation ?? "?";
    add(i.status, { phrase: `ESPN designation "${d}"`, kind: "espn", example: `ESPN injury list [row ${i.id}]` });
  }

  p("## Status map: the words that gave each status");
  p();
  p("Kept rows only (the snapshot as exported). Player names replaced by [P]. Phrases grouped ignoring case; the most common casing is shown.");
  p("ESPN rows have no text: their structured designation is shown instead.");
  p();
  for (const s of Object.values(STATUS)) {
    const list = hits.get(s.key) ?? [];
    p(`### ${s.label} (${s.key}): ${list.length} rows`);
    p();
    if (!list.length) continue;
    const groups = new Map<string, { forms: Map<string, number>; n: number; x: number; rss: number; espn: number; example: string }>();
    for (const h of list) {
      const key = h.phrase.toLowerCase();
      const g = groups.get(key) ?? { forms: new Map(), n: 0, x: 0, rss: 0, espn: 0, example: h.example };
      g.forms.set(h.phrase, (g.forms.get(h.phrase) ?? 0) + 1);
      g.n++;
      g[h.kind]++;
      groups.set(key, g);
    }
    p("| Phrase | Rows | X | RSS | ESPN | Example source |");
    p("|---|---:|---:|---:|---:|---|");
    for (const g of [...groups.values()].sort((a, b) => b.n - a.n)) {
      const form = [...g.forms].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      p(`| ${cell(form, 120)} | ${g.n} | ${g.x} | ${g.rss} | ${g.espn} | ${cell(g.example, 120)} |`);
    }
    p();
  }

  // Every row the old rule kept as Activated, with its text and what it is now.
  const nowById = new Map(input.snapshot.items.map((i) => [i.id, i]));
  const dropById = new Map(input.drops.map((d) => [d.row.id, d]));
  const oldActivated = input.before.keeps.filter((k) => k.status.key === STATUS.activated.key);
  p(`## Rows kept as Activated before the review fixes: ${oldActivated.length}`);
  p();
  p("Rule before: \"activate(d/s) … from/off IR/PUP\" and \"designated … for/to return\" were both Activated.");
  p("Now: \"designated … for/to return\" is Designated to return; Activated is \"activate(d/s) … from/off IR/PUP\" or \"activated/promoted … to the active roster\".");
  p();
  if (oldActivated.length) {
    p("| Received (UTC) | Source | Player | Team | Phrase | Now | Stored text | Link |");
    p("|---|---|---|---|---|---|---|---|");
    for (const k of [...oldActivated].sort((a, b) => a.row.received_at.localeCompare(b.row.received_at))) {
      const now = nowById.get(k.row.id);
      const drop = dropById.get(k.row.id);
      const nowText = now ? now.statusLabel : drop ? `left out: ${drop.reason}` : "?";
      p(`| ${k.row.received_at} | ${sourceName.get(k.row.source_id) ?? k.row.source_id} | ${k.player} | ${k.team} | ${cell(k.phrase, 60)} | ${nowText} | ${cell(k.text, 300)} | ${str(k.row.payload?.source_url) ?? "(no link stored)"} |`);
    }
    p();
  }
  const newActivated = input.keeps.filter((k) => k.status.key === STATUS.activated.key && !oldActivated.some((o) => o.row.id === k.row.id));
  if (newActivated.length) {
    p(`### Activated now and not before (active-roster phrase): ${newActivated.length}`);
    p();
    p("| Received (UTC) | Source | Player | Team | Phrase | Stored text |");
    p("|---|---|---|---|---|---|");
    for (const k of newActivated) p(`| ${k.row.received_at} | ${k.row.source_id} | ${k.player} | ${k.team} | ${cell(k.phrase, 60)} | ${cell(k.text, 300)} |`);
    p();
  }
  return out;
}
