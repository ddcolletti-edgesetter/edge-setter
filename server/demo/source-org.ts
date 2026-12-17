/**
 * Which organization a demo source belongs to, and which X handles a stored
 * text credits. Both are read at export time; only the organization name and
 * the handles go into the snapshot, never the text.
 *
 * Organization: only what our own source lists state. An X account's outlet
 * comes from the stored payload (x-twitter.ts writes source.outlet) or our X
 * source list; a feed's publisher from the fixed table below. Nothing is
 * guessed from a person's name. Unknown → null, and an unknown organization
 * never matches anything (the card keeps "Same status from").
 */
import { NFL_TEAM_NAMES } from "../../shared/demo-snapshot";

/** Outlet strings in the X source list that name a part of a known organization. */
const OUTLET_ALIASES: Record<string, string> = {
  "pro football talk / nbc": "Pro Football Talk",
};

/** "UCLA beat", "Auburn beat": a beat, not an organization. */
const NOT_AN_ORG = /\bbeat$/i;

/** "Vikings Official" → "Minnesota Vikings"; any other outlet as written (aliases above). */
export function demoOrgOfOutlet(outlet: unknown): string | null {
  if (typeof outlet !== "string") return null;
  const o = outlet.trim().replace(/\s+/g, " ");
  if (!o || NOT_AN_ORG.test(o)) return null;
  const alias = OUTLET_ALIASES[o.toLowerCase()];
  if (alias) return alias;
  const official = /^(.+?) Official$/i.exec(o);
  if (official) {
    const nick = official[1].toLowerCase();
    const full = Object.values(NFL_TEAM_NAMES).find((n) => n.toLowerCase() === nick || n.split(" ").pop()!.toLowerCase() === nick);
    return full ?? null;
  }
  return o;
}

/** NFL feeds in sports-rss.ts (label without "rss_") → publisher. */
const RSS_ORG: Record<string, string> = {
  profootballtalk: "Pro Football Talk",
  rotowire_nfl: "RotoWire",
  espn_nfl_rss: "ESPN",
  kc_star_nfl: "Kansas City Star",
  inquirer_eagles: "Philadelphia Inquirer",
};

/** A feed's publisher: the table above, or the team for a team's official feed ("Kansas City Chiefs Official"). */
export function demoOrgOfRssFeed(label: string, sourceName: string | null): string | null {
  if (RSS_ORG[label]) return RSS_ORG[label];
  if (/_official$/.test(label) && sourceName) return demoOrgOfOutlet(sourceName);
  return null;
}

/**
 * ESPN's injury list: no organization. Its designations are the teams' reports
 * as ESPN lists them, not ESPN's reporting, and its rows are "Seen", never
 * "reported", so it is never put under "Also reported by". It keeps "Same
 * status from" (the wording for an unknown organization).
 */
export const ESPN_INJURY_LIST_ORG: string | null = null;

/* ── credit line ─────────────────────────────────────────────────────────── */

/** An X handle: 1–15 letters, digits or "_", not followed by another such character. */
const H = "@([A-Za-z0-9_]{1,15})(?![A-Za-z0-9_])";
/** The five credit forms, exactly: "as @x reported", "per @x", "via @x", "h/t @x", "according to @x". */
const CREDIT = new RegExp(`(?<![\\w/])(?:as\\s+${H}\\s+reported\\b|per\\s+${H}|via\\s+${H}|h/t\\s+${H}|according\\s+to\\s+${H})`, "gi");

/** Handles a text credits, verbatim (no "@"), first appearance first, each once (case ignored). */
export function creditedHandles(...texts: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const m of text.matchAll(CREDIT)) {
      const handle = m.slice(1).find((g) => g !== undefined);
      if (!handle || seen.has(handle.toLowerCase())) continue;
      seen.add(handle.toLowerCase());
      out.push(handle);
    }
  }
  return out;
}
