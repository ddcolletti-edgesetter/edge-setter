/**
 * The two timing lines a situation card prints: when the source posted it, and
 * when Edge Setter spotted it. They sit side by side so the reader can compare.
 * Nothing here subtracts one from the other, and "ES" only ever labels our own
 * sighting, never the original report.
 *
 *   posted + spotted   "Posted 2:00 PM · @source"  /  "Spotted by ES 2:03 PM"
 *   ESPN-only          "Spotted by ES 2:03 PM"     (no publish time exists)
 *   time unknown       "@source · time unknown"    /  "Spotted by ES 2:03 PM"
 *   older post         "Posted Dec 5, 2:00 PM · @source · older post"  /  "Spotted by ES 2:03 PM"
 *
 * Times render in the viewer's local time zone. Any time that is not today
 * there prints its date too ("Posted Dec 5, 2:00 PM"), because a bare time
 * from another day would read as today.
 *
 * A stale post (published more than 48h before now) is also handled here:
 * isStalePost / postedAgeLabel give the card its age from the publish time
 * ("Posted 112d ago") instead of our ingest time.
 *
 * Fields come from the situations API (server/pipeline/source-timing.ts). A
 * payload from an older server has none of them and gets no lines at all.
 */

export interface SourceTimingFields {
  source_published_at?: string | null;
  source_published_by?: string | null;
  source_published_name?: string | null;
  spotted_at?: string | null;
  /** Newest valid publish time. The stale-post rule reads this, never source_published_at. */
  latest_published_at?: string | null;
  older_post?: boolean;
}

export interface SourceTimingFormatOptions {
  /** Defaults to the viewer's locale. Tests pin "en-US". */
  locale?: string;
  /** Defaults to the viewer's time zone. Tests pin "UTC". */
  timeZone?: string;
  /** "Today" is judged against this instant. Defaults to Date.now(). */
  now?: number;
}

/** A post published more than this long before now is stale (see isStalePost). */
export const STALE_POST_MS = 48 * 60 * 60 * 1000;

export const SPOTTED_PREFIX = "Spotted by ES";
export const POSTED_PREFIX = "Posted";
export const TIME_UNKNOWN = "time unknown";
export const OLDER_POST = "older post";

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatTime(d: Date, opts: SourceTimingFormatOptions): string {
  return d.toLocaleTimeString(opts.locale, { hour: "numeric", minute: "2-digit", timeZone: opts.timeZone });
}

function formatDateTime(d: Date, opts: SourceTimingFormatOptions): string {
  const date = d.toLocaleDateString(opts.locale, { month: "short", day: "numeric", timeZone: opts.timeZone });
  return `${date}, ${formatTime(d, opts)}`;
}

/** The calendar day of `d` in the viewer's zone, as a comparable key. */
function dayKey(d: Date, opts: SourceTimingFormatOptions): string {
  return d.toLocaleDateString("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: opts.timeZone });
}

/** "2:03 PM" when `d` is today in the viewer's zone, else "Dec 5, 2:03 PM". */
export function formatSourceTime(d: Date, opts: SourceTimingFormatOptions = {}): string {
  const today = dayKey(new Date(opts.now ?? Date.now()), opts);
  return dayKey(d, opts) === today ? formatTime(d, opts) : formatDateTime(d, opts);
}

/**
 * The NEWEST valid post (latest_published_at) is more than 48h before now, so
 * every post on the story is old. An old article picked up beside a fresh
 * report is not stale. No publish time at all is never stale. A stale card
 * takes its age from that newest post and leaves the lead lanes
 * (lib/situationAdapters, lib/leadEligibility).
 */
export function isStalePost(fields: Pick<SourceTimingFields, "latest_published_at"> | null | undefined, now: number = Date.now()): boolean {
  const newest = parse(fields?.latest_published_at);
  return newest != null && now - newest.getTime() > STALE_POST_MS;
}

/** "Posted 112d ago" / "Posted 50h ago" from the newest post, or undefined. */
export function postedAgeLabel(fields: Pick<SourceTimingFields, "latest_published_at"> | null | undefined, now: number = Date.now()): string | undefined {
  const published = parse(fields?.latest_published_at);
  if (!published) return undefined;
  const minutes = Math.max(0, Math.round((now - published.getTime()) / 60_000));
  if (minutes < 60) return `${POSTED_PREFIX} ${minutes < 1 ? "just now" : `${minutes}m ago`}`;
  const hours = Math.round(minutes / 60);
  if (hours < 72) return `${POSTED_PREFIX} ${hours}h ago`;
  return `${POSTED_PREFIX} ${Math.round(hours / 24)}d ago`;
}

/**
 * Who posted it, for display: the server's name when it sent one, else the
 * source id read as a handle ("x_adamschefter" -> "@adamschefter") or outlet.
 */
export function sourceDisplayName(fields: Pick<SourceTimingFields, "source_published_by" | "source_published_name">): string | null {
  const name = fields.source_published_name?.trim();
  if (name) return name;
  const id = fields.source_published_by?.trim();
  if (!id) return null;
  if (id.startsWith("x_")) return `@${id.slice(2)}`;
  return id.replace(/^(rss|sid|on3|247sports)_/, "").replace(/_/g, " ") || id;
}

export function sourceTimingLines(fields: SourceTimingFields | null | undefined, opts: SourceTimingFormatOptions = {}): string[] {
  if (!fields) return [];
  const spotted = parse(fields.spotted_at);
  if (!spotted) return [];
  const lines: string[] = [];
  const who = sourceDisplayName(fields);
  const published = parse(fields.source_published_at);
  if (published) {
    const when = formatSourceTime(published, opts);
    lines.push([`${POSTED_PREFIX} ${when}`, who, fields.older_post ? OLDER_POST : null].filter(Boolean).join(" · "));
  } else if (who) {
    // A reporter row with no valid publish time. There is no "Posted" line,
    // because there is no publish time to put on one.
    lines.push(`${who} · ${TIME_UNKNOWN}`);
  }
  lines.push(`${SPOTTED_PREFIX} ${formatSourceTime(spotted, opts)}`);
  return lines;
}
