import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * ingestSportsRSSFeeds logs one health line per feed per poll, and logs it at
 * ERROR from a feed's 3rd consecutive failed poll. Fetch is stubbed per URL.
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "es-rss-health-"));
process.env.PIPELINE_DATA_DIR = TMP_DIR;

vi.mock("../../storage", () => ({
  markBackfillPhase: vi.fn(),
  getBackfillPhase: vi.fn(),
  getAllBackfillProgress: vi.fn(() => []),
  resetBackfillPhases: vi.fn(),
  storage: { recordSignalStateTransition: vi.fn() },
}));

const PFT = "https://www.nbcsports.com/nfl/profootballtalk.rss";
const KC = "https://feeds.mcclatchy.com/kansascity/sections/sports/nfl/kansas-city-chiefs/stories";

// Per-URL response shape for the current poll; anything unlisted is a healthy feed.
let behaviour: Record<string, "html" | "404" | "throw"> = {};

const FEED = '<?xml version="1.0"?><rss version="2.0"><channel><item><title>Weekly team notes</title><guid>g1</guid><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>';

global.fetch = vi.fn(async (url: any) => {
  const b = behaviour[String(url)];
  if (b === "throw") throw new Error("getaddrinfo ENOTFOUND");
  const res = (status: number, ct: string, body: string) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
    headers: { get: (h: string) => (h.toLowerCase() === "content-type" ? ct : null) },
  });
  if (b === "html") return res(200, "text/html;charset=UTF-8", "<!DOCTYPE html><html></html>");
  if (b === "404") return res(404, "text/html", "not found");
  return res(200, "application/rss+xml", FEED);
}) as any;

let adapter: typeof import("../adapters/sports-rss");
let store: typeof import("../store");
const logs: string[] = [];
const errors: string[] = [];

beforeAll(async () => {
  store = await import("../store");
  adapter = await import("../adapters/sports-rss");
  vi.spyOn(console, "log").mockImplementation((...a: any[]) => { logs.push(a.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...a: any[]) => { errors.push(a.join(" ")); });
});

afterAll(() => {
  vi.restoreAllMocks();
  try { store.getPipelineDb().close(); } catch { /* already closed */ }
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* best effort */ }
});

async function poll(): Promise<{ logs: string[]; errors: string[] }> {
  logs.length = 0; errors.length = 0;
  await adapter.ingestSportsRSSFeeds();
  return { logs: [...logs], errors: [...errors] };
}

const healthLines = (lines: string[]) => lines.filter(l => /^\[sports-rss\] (?:ERROR )?feed=/.test(l));

describe("sports-rss per-feed health logging", () => {
  it("logs one line per feed per poll, keeps the summary line, and errors on the 3rd consecutive failure", async () => {
    behaviour = { [PFT]: "html", [KC]: "404" };

    const p1 = await poll();
    const all1 = [...healthLines(p1.logs), ...healthLines(p1.errors)];
    const feeds = all1.map(l => /feed=(\S+)/.exec(l)![1]);
    expect(new Set(feeds).size).toBe(feeds.length); // one line per feed
    expect(feeds).toContain("profootballtalk");
    expect(feeds).toContain("rotowire_nfl");
    expect(p1.errors).toEqual([]);
    expect(p1.logs.find(l => l.includes("feed=profootballtalk"))).toContain("status=200 content-type=\"text/html;charset=UTF-8\" items=0 fail=not_xml consecutive_failures=1");
    expect(p1.logs.find(l => l.includes("feed=kc_star_nfl"))).toContain("status=404");
    expect(p1.logs.find(l => l.includes("feed=rotowire_nfl"))).toContain("items=1 ok");
    expect(p1.logs.some(l => /^\[sports-rss\] \d+ RawEvents created, \d+ skipped$/.test(l))).toBe(true);

    expect((await poll()).errors).toEqual([]);

    const p3 = await poll();
    expect(p3.errors.map(l => /feed=(\S+)/.exec(l)![1]).sort()).toEqual(["kc_star_nfl", "profootballtalk"]);
    expect(p3.errors.find(l => l.includes("feed=profootballtalk"))).toMatch(/^\[sports-rss\] ERROR feed=profootballtalk .* consecutive_failures=3$/);
    // The ERROR line replaces the feed's normal line rather than adding one.
    expect(p3.logs.some(l => l.includes("feed=profootballtalk"))).toBe(false);
  });

  it("a fetch error counts as a failure, and a healthy poll resets and reports recovery", async () => {
    behaviour = { [PFT]: "throw", [KC]: "404" };
    const p4 = await poll();
    expect(p4.errors.find(l => l.includes("feed=profootballtalk"))).toContain("status=error content-type=\"\" items=0 fail=fetch_error consecutive_failures=4");

    behaviour = { [KC]: "404" };
    const p5 = await poll();
    expect(p5.logs.find(l => l.includes("feed=profootballtalk"))).toContain("items=1 ok recovered");
    expect(p5.errors.map(l => /feed=(\S+)/.exec(l)![1])).toEqual(["kc_star_nfl"]);
  });
});
