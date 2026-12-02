/**
 * Per-feed health for the sports-rss poller.
 *
 * A Dec 1 2026 probe from Render's IP found 8 of 21 NFL feeds producing nothing
 * (HTML section pages, a JS redirect, 404s, a 429, a timeout) while the poll
 * cycle's only output was the aggregate "N RawEvents created" line. Every feed
 * now gets one line per poll with its HTTP status, content-type and parsed item
 * count, and that line is logged at ERROR once the feed has failed 3 polls in a
 * row. Failure = fetch error/timeout, non-2xx, non-XML body, or 0 parsed items.
 *
 * The counter lives in memory: it resets on deploy, so a dead feed goes back to
 * ERROR after its third poll on the new process.
 */

export const CONSECUTIVE_FAILURE_ERROR_THRESHOLD = 3;

export type FeedFailureReason = "fetch_error" | "timeout" | "http_status" | "not_xml" | "zero_items";

export interface FeedPollResult {
  /** HTTP status, or null when no response arrived (fetch error / timeout). */
  status: number | null;
  contentType: string | null;
  body: string | null;
  /** Items parsed by parseRSS; 0 when there was no usable body. */
  items: number;
  /** "timeout" or the fetch error message, when status is null. */
  error?: string;
}

const XML_CONTENT_TYPE = /\b(?:xml|rss|atom)\b|\+xml\b/i;
const HTML_BODY = /^(?:﻿)?\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s+html|html)\b/i;
const XML_BODY = /^(?:﻿)?\s*<(?:\?xml|rss\b|feed\b|rdf:RDF\b)/i;

/**
 * True when the response is an XML feed. An HTML body is never XML, whatever the
 * content-type says: feeds.feedburner.com/nfl/news serves a `<!DOCTYPE html>` JS
 * redirect as `text/xml`. Otherwise an XML content-type or an XML-looking body
 * (`<?xml`, `<rss`, `<feed`, `<rdf:RDF`) is enough, so a feed served as
 * text/plain or with no content-type still counts.
 */
export function isXmlFeedResponse(contentType: string | null, body: string | null): boolean {
  const head = (body ?? "").slice(0, 2048);
  if (HTML_BODY.test(head)) return false;
  if (contentType && /\bhtml\b/i.test(contentType) && !XML_BODY.test(head)) return false;
  return (!!contentType && XML_CONTENT_TYPE.test(contentType)) || XML_BODY.test(head);
}

/** Null when the poll was healthy, else why it failed. Checked in fetch → status → XML → items order. */
export function feedFailureReason(r: FeedPollResult): FeedFailureReason | null {
  if (r.status === null) return r.error === "timeout" ? "timeout" : "fetch_error";
  if (r.status < 200 || r.status > 299) return "http_status";
  if (!isXmlFeedResponse(r.contentType, r.body)) return "not_xml";
  if (r.items === 0) return "zero_items";
  return null;
}

export interface FeedHealthVerdict {
  reason: FeedFailureReason | null;
  /** Consecutive failed polls including this one; 0 after a healthy poll. */
  consecutiveFailures: number;
  /** True when this poll's line should be logged at ERROR. */
  isError: boolean;
  /** True when a healthy poll ended a run that had reached ERROR. */
  recovered: boolean;
}

export class FeedHealthTracker {
  private readonly failures = new Map<string, number>();

  constructor(private readonly threshold = CONSECUTIVE_FAILURE_ERROR_THRESHOLD) {}

  record(label: string, result: FeedPollResult): FeedHealthVerdict {
    const reason = feedFailureReason(result);
    const prior = this.failures.get(label) ?? 0;
    if (reason === null) {
      this.failures.delete(label);
      return { reason, consecutiveFailures: 0, isError: false, recovered: prior >= this.threshold };
    }
    const consecutiveFailures = prior + 1;
    this.failures.set(label, consecutiveFailures);
    return { reason, consecutiveFailures, isError: consecutiveFailures >= this.threshold, recovered: false };
  }

  consecutiveFailures(label: string): number {
    return this.failures.get(label) ?? 0;
  }
}

/** The one line per feed per poll. */
export function formatFeedHealthLine(label: string, result: FeedPollResult, verdict: FeedHealthVerdict): string {
  const status = result.status ?? (result.error === "timeout" ? "timeout" : "error");
  const parts = [
    verdict.isError ? "[sports-rss] ERROR" : "[sports-rss]",
    `feed=${label}`,
    `status=${status}`,
    `content-type=${JSON.stringify(result.contentType ?? "")}`,
    `items=${result.items}`,
  ];
  if (verdict.reason) {
    parts.push(`fail=${verdict.reason}`, `consecutive_failures=${verdict.consecutiveFailures}`);
    if (result.status === null && result.error && result.error !== "timeout") parts.push(`error=${JSON.stringify(result.error.slice(0, 160))}`);
  } else {
    parts.push(verdict.recovered ? "ok recovered" : "ok");
  }
  return parts.join(" ");
}
