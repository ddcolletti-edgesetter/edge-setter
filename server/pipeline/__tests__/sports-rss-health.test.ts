import { describe, expect, it } from "vitest";
import {
  FeedHealthTracker,
  feedFailureReason,
  formatFeedHealthLine,
  isXmlFeedResponse,
  type FeedPollResult,
} from "../adapters/sports-rss-health";

const RSS = '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><item><title>x</title></item></channel></rss>';

const ok: FeedPollResult = { status: 200, contentType: "application/rss+xml;charset=UTF-8", body: RSS, items: 1 };
const notFound: FeedPollResult = { status: 404, contentType: "text/html; charset=utf-8", body: null, items: 0 };
const html: FeedPollResult = { status: 200, contentType: "text/html;charset=UTF-8", body: '<!DOCTYPE html>\n<html class="SectionPage">', items: 0 };
const emptyFeed: FeedPollResult = { status: 200, contentType: "application/xml; charset=utf-8", body: '<?xml version="1.0"?><rss><channel></channel></rss>', items: 0 };
const timeout: FeedPollResult = { status: null, contentType: null, body: null, items: 0, error: "timeout" };

describe("isXmlFeedResponse (non-XML detection)", () => {
  it("accepts XML content-types", () => {
    for (const ct of ["application/rss+xml;charset=UTF-8", "application/xml; charset=utf-8", "text/xml", "application/atom+xml;charset=utf-8"]) {
      expect(isXmlFeedResponse(ct, RSS)).toBe(true);
    }
  });

  it("rejects an HTML page served as text/html (profootballtalk.com/feed/ → section page)", () => {
    expect(isXmlFeedResponse("text/html;charset=UTF-8", '<!DOCTYPE html> <html class="SectionPage" lang="en-US">')).toBe(false);
  });

  it("rejects an HTML body even when the content-type claims XML (feedburner JS redirect)", () => {
    const body = '<!DOCTYPE html><html><head><script>window.onload=function(){window.location.href="/lander"}</script></head></html>';
    expect(isXmlFeedResponse("text/xml; charset=utf-8", body)).toBe(false);
    expect(isXmlFeedResponse("text/xml", "﻿  <!-- cdn --> <html><body></body></html>")).toBe(false);
  });

  it("accepts an XML body with no or a wrong content-type", () => {
    expect(isXmlFeedResponse(null, RSS)).toBe(true);
    expect(isXmlFeedResponse("text/plain", "<rss version=\"2.0\"><channel/></rss>")).toBe(true);
    expect(isXmlFeedResponse("text/html", "<?xml version=\"1.0\"?><rss/>")).toBe(true);
    expect(isXmlFeedResponse(null, '<feed xmlns="http://www.w3.org/2005/Atom">')).toBe(true);
  });

  it("rejects plain text and empty bodies (429 'Too Many Requests', ESPN 202 empty)", () => {
    expect(isXmlFeedResponse("text/plain", "Too Many Requests client_ip: 1.2.3.4")).toBe(false);
    expect(isXmlFeedResponse("text/html; charset=UTF-8", "")).toBe(false);
    expect(isXmlFeedResponse(null, null)).toBe(false);
  });
});

describe("feedFailureReason", () => {
  it("classifies each failure shape", () => {
    expect(feedFailureReason(ok)).toBeNull();
    expect(feedFailureReason(notFound)).toBe("http_status");
    expect(feedFailureReason({ ...notFound, status: 429, contentType: "text/plain" })).toBe("http_status");
    expect(feedFailureReason(html)).toBe("not_xml");
    expect(feedFailureReason(emptyFeed)).toBe("zero_items");
    expect(feedFailureReason(timeout)).toBe("timeout");
    expect(feedFailureReason({ ...timeout, error: "getaddrinfo ENOTFOUND x" })).toBe("fetch_error");
  });

  it("treats a 2xx other than 200 with an empty body as failed", () => {
    expect(feedFailureReason({ status: 202, contentType: "text/html; charset=UTF-8", body: "", items: 0 })).toBe("not_xml");
  });
});

describe("FeedHealthTracker (consecutive-failure counter)", () => {
  it("errors on the 3rd consecutive failure and every failure after", () => {
    const t = new FeedHealthTracker();
    const v1 = t.record("kc_star_nfl", timeout);
    const v2 = t.record("kc_star_nfl", notFound);
    const v3 = t.record("kc_star_nfl", html);
    const v4 = t.record("kc_star_nfl", emptyFeed);
    expect([v1, v2, v3, v4].map(v => v.consecutiveFailures)).toEqual([1, 2, 3, 4]);
    expect([v1, v2, v3, v4].map(v => v.isError)).toEqual([false, false, true, true]);
  });

  it("a healthy poll resets the count, and reports recovery only after an ERROR run", () => {
    const t = new FeedHealthTracker();
    t.record("a", notFound);
    t.record("a", notFound);
    const early = t.record("a", ok);
    expect(early).toMatchObject({ consecutiveFailures: 0, isError: false, recovered: false });
    expect(t.record("a", notFound)).toMatchObject({ consecutiveFailures: 1, isError: false });

    t.record("a", notFound);
    t.record("a", notFound);
    expect(t.consecutiveFailures("a")).toBe(3);
    expect(t.record("a", ok)).toMatchObject({ consecutiveFailures: 0, isError: false, recovered: true });
    expect(t.consecutiveFailures("a")).toBe(0);
  });

  it("counts each feed separately", () => {
    const t = new FeedHealthTracker();
    for (let i = 0; i < 3; i++) { t.record("dead", notFound); t.record("live", ok); }
    expect(t.consecutiveFailures("dead")).toBe(3);
    expect(t.consecutiveFailures("live")).toBe(0);
    expect(t.record("live", notFound).isError).toBe(false);
  });
});

describe("formatFeedHealthLine", () => {
  it("prints status, content-type and item count on one line", () => {
    const t = new FeedHealthTracker();
    expect(formatFeedHealthLine("profootballtalk", ok, t.record("profootballtalk", ok)))
      .toBe('[sports-rss] feed=profootballtalk status=200 content-type="application/rss+xml;charset=UTF-8" items=1 ok');
  });

  it("prefixes ERROR and names the reason and count from the 3rd failure", () => {
    const t = new FeedHealthTracker();
    t.record("nfl_official", html);
    t.record("nfl_official", html);
    expect(formatFeedHealthLine("nfl_official", html, t.record("nfl_official", html)))
      .toBe('[sports-rss] ERROR feed=nfl_official status=200 content-type="text/html;charset=UTF-8" items=0 fail=not_xml consecutive_failures=3');
  });

  it("prints timeout and fetch errors without a status code", () => {
    const t = new FeedHealthTracker();
    expect(formatFeedHealthLine("kc", timeout, t.record("kc", timeout)))
      .toBe('[sports-rss] feed=kc status=timeout content-type="" items=0 fail=timeout consecutive_failures=1');
    const dns: FeedPollResult = { ...timeout, error: "getaddrinfo ENOTFOUND x" };
    expect(formatFeedHealthLine("kc", dns, t.record("kc", dns)))
      .toBe('[sports-rss] feed=kc status=error content-type="" items=0 fail=fetch_error consecutive_failures=2 error="getaddrinfo ENOTFOUND x"');
  });
});
