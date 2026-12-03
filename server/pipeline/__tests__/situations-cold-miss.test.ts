// @vitest-environment node
import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import type { AddressInfo } from "net";
import type { Server } from "http";

/**
 * /api/v2/situations after a restart.
 *
 * It used to answer a cold-cache miss with 200 and an EMPTY list once its 9s
 * build wait ran out (prod log signature "200 in ~9002ms sql=0/0.0ms"), which a
 * client cannot tell apart from "this league has no situations". Two changes:
 *
 *   1. Every successful build is saved to a disk snapshot, and a cold miss in a
 *      new process serves that snapshot at once (state "snapshot") while it
 *      rebuilds behind it.
 *   2. With no usable snapshot, a build that misses the wait answers 503 with
 *      Retry-After, not 200 [].
 *
 * The build itself is stubbed (the real one is covered by the offload and parity
 * suites); this suite is about what the cache and the route do around it. The
 * route is the real one, mounted on a real Express app.
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "es-sit-cold-"));
const SNAPSHOT_DIR = path.join(TMP_DIR, "situations-snapshots");
process.env.DATA_DIR = TMP_DIR;
process.env.PIPELINE_DATA_DIR = TMP_DIR;

const build = vi.hoisted(() => ({
  delayMs: 0,
  calls: 0,
  next: 1,
}));

vi.mock("../situations-worker", async (importOriginal) => {
  const real = await importOriginal<typeof import("../situations-worker")>();
  return {
    ...real,
    // Async on purpose: buildInThread awaits it, so a delay here is a slow build
    // that leaves the event loop free, like the worker.
    buildSituationsPayload: (query: { league?: string }) => {
      build.calls += 1;
      const generation = build.next++;
      const payload = {
        count: 1,
        situations: [{ id: `sit-${query.league ?? "all"}-${generation}`, league: query.league ?? null }],
      };
      return new Promise((resolve) =>
        setTimeout(() => resolve({ payload, usage: { statements: 3, ms: 1 }, buildMs: build.delayMs }), build.delayMs),
      );
    },
  };
});

type Cache = typeof import("../situations-cache");
let cache: Cache;
let server: Server;
let base: string;

const NFL = { league: "NFL", limit: 100, activeOnly: false, orderBy: "operational_visibility_score" as const };
const NFL_URL = "/api/v2/situations?league=NFL&limit=100&orderBy=operational_visibility_score";

beforeAll(async () => {
  cache = await import("../situations-cache");
  const express = (await import("express")).default;
  const { registerPipelineRoutes } = await import("../routes");
  const app = express();
  app.use(express.json());
  registerPipelineRoutes(app);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  delete process.env.SITUATIONS_SNAPSHOT_DIR;
  delete process.env.SITUATIONS_COLD_WAIT_MS;
});

/**
 * Let every queued build finish. A background rebuild from one test otherwise
 * lands in the next test's cache and snapshot dir (resetSituationsCache forgets
 * in-flight builds, it cannot stop them).
 */
async function drainBuilds() {
  const giveUpAt = Date.now() + 10_000;
  while (cache.situationsCacheStats().queuedBuilds > 0 && Date.now() < giveUpAt) {
    await new Promise((r) => setTimeout(r, 20));
  }
  await cache.situationsSnapshotWritesIdle(); // the fire-and-forget snapshot writes after them
}

async function until(check: () => boolean) {
  const giveUpAt = Date.now() + 5_000;
  while (!check() && Date.now() < giveUpAt) await new Promise((r) => setTimeout(r, 10));
}

beforeEach(async () => {
  build.delayMs = 0;
  await drainBuilds();
  await cache.shutdownSituationsWorker();
  cache.resetSituationsCache();
  fs.rmSync(SNAPSHOT_DIR, { recursive: true, force: true });
  process.env.SITUATIONS_SNAPSHOT_DIR = SNAPSHOT_DIR;
  // In prod the warm-up window opens writes; most tests here are about what
  // happens after that. The gate itself has its own describe block below.
  cache.openSituationsSnapshotWrites();
  delete process.env.SITUATIONS_COLD_WAIT_MS;
  delete process.env.SITUATIONS_SNAPSHOT_MAX_AGE_MS;
  build.delayMs = 0;
  build.calls = 0;
});

/** Wait until the fire-and-forget snapshot write has landed. */
async function snapshotFiles(min = 1): Promise<string[]> {
  const giveUpAt = Date.now() + 5_000;
  for (;;) {
    const files = fs.existsSync(SNAPSHOT_DIR) ? fs.readdirSync(SNAPSHOT_DIR).filter((f) => f.endsWith(".json")) : [];
    if (files.length >= min || Date.now() > giveUpAt) return files;
    await new Promise((r) => setTimeout(r, 20));
  }
}

/**
 * What a deploy restart does to this module: memory gone, disk kept. Writes are
 * reopened, as the warm-up window would, unless the test is about the gate.
 */
function simulateRestart({ openWrites = true } = {}) {
  cache.resetSituationsCache();
  if (openWrites) cache.openSituationsSnapshotWrites();
}

describe("cold miss after a restart, with a snapshot on disk", () => {
  it("serves the previous process's build immediately and rebuilds behind it", async () => {
    const first = await cache.getSituationsPayload(NFL);
    expect(first.state).toBe("cold");
    expect(await snapshotFiles()).toHaveLength(1);

    simulateRestart();
    build.delayMs = 2_000; // the rebuild is slow; the answer must not wait for it
    const started = Date.now();
    const after = await cache.getSituationsPayload(NFL);
    const waitedMs = Date.now() - started;

    expect(after.state).toBe("snapshot");
    expect(after.payload).toEqual(first.payload);
    expect(waitedMs).toBeLessThan(500);
    // The rebuild was started behind the answer.
    await until(() => build.calls === 2);
    expect(build.calls).toBe(2);

    // Until it lands, later requests are answered from the same copy, never by
    // waiting ("fresh" here only because this snapshot is milliseconds old;
    // one from before a real restart is past the TTL and reads "stale").
    const again = await cache.getSituationsPayload(NFL);
    expect(["fresh", "stale"]).toContain(again.state);
    expect(again.payload).toEqual(first.payload);
  });

  it("over HTTP: 200 with the saved situations, X-Situations-Cache: snapshot", async () => {
    const warm = await fetch(base + NFL_URL);
    expect(warm.status).toBe(200);
    const saved = await warm.json();
    await snapshotFiles();

    simulateRestart();
    build.delayMs = 2_000;
    const started = Date.now();
    const res = await fetch(base + NFL_URL);
    expect(Date.now() - started).toBeLessThan(500);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-situations-cache")).toBe("snapshot");
    expect(await res.json()).toEqual(saved);
  });

  it("ignores a snapshot older than SITUATIONS_SNAPSHOT_MAX_AGE_MS", async () => {
    await cache.getSituationsPayload(NFL);
    await snapshotFiles();
    simulateRestart();
    process.env.SITUATIONS_SNAPSHOT_MAX_AGE_MS = "0";
    await new Promise((r) => setTimeout(r, 5));
    const after = await cache.getSituationsPayload(NFL);
    expect(after.state).toBe("cold"); // rebuilt, not served from disk
  });

  it("ignores a corrupt snapshot", async () => {
    await cache.getSituationsPayload(NFL);
    const [file] = await snapshotFiles();
    fs.writeFileSync(path.join(SNAPSHOT_DIR, file), "{not json");
    simulateRestart();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const after = await cache.getSituationsPayload(NFL);
    warn.mockRestore();
    expect(after.state).toBe("cold");
  });

  it("does not write snapshots when SITUATIONS_SNAPSHOT=0", async () => {
    process.env.SITUATIONS_SNAPSHOT = "0";
    try {
      await cache.getSituationsPayload(NFL);
      await new Promise((r) => setTimeout(r, 100));
      expect(fs.existsSync(SNAPSHOT_DIR) ? fs.readdirSync(SNAPSHOT_DIR) : []).toHaveLength(0);
    } finally {
      delete process.env.SITUATIONS_SNAPSHOT;
    }
  });
});

describe("cold miss with no snapshot", () => {
  it("answers 503 with Retry-After, not 200 [], when the build misses the wait; the retry gets the build", async () => {
    process.env.SITUATIONS_COLD_WAIT_MS = "100";
    build.delayMs = 400;

    const res = await fetch(base + NFL_URL);
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect(res.headers.get("x-situations-cache")).toBe("timeout");
    expect(await res.json()).toMatchObject({ retryable: true });

    // The build was not cancelled: once it lands, the retry is a cache hit.
    await new Promise((r) => setTimeout(r, 600));
    const retry = await fetch(base + NFL_URL);
    expect(retry.status).toBe(200);
    expect(retry.headers.get("x-situations-cache")).toBe("fresh");
    const body = await retry.json();
    expect(body.count).toBe(1);
    expect(build.calls).toBe(1);
  });

  it("still answers 200 with the build when it finishes inside the wait", async () => {
    build.delayMs = 20;
    const res = await fetch(base + NFL_URL);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-situations-cache")).toBe("cold");
    expect((await res.json()).count).toBe(1);
  });

  it("a genuinely empty build is still 200 []", async () => {
    // Settled empty and "not built yet" must stay distinguishable: only the
    // second is a 503.
    const real = await import("../situations-worker");
    const spy = vi.spyOn(real, "buildSituationsPayload").mockImplementation(
      () => ({ payload: { count: 0, situations: [] }, usage: { statements: 1, ms: 0 }, buildMs: 0 }) as any,
    );
    try {
      const res = await fetch(base + NFL_URL);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ count: 0, situations: [] });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("the snapshot directory cannot grow with the query string", () => {
  // The route copies league, sport, situation_type/situationType and
  // state/lifecycle_state straight from the query string, and limit is any
  // number 0-250 (fractions, and NaN for limit=abc). Only orderBy is normalised.
  // So the key space is unbounded; the directory must not be.
  function junkUrls(): string[] {
    const urls: string[] = [];
    const leagues = ["NFL", "nfl", "Nfl", "NBA", "XFL", "../../etc", "%00", "a".repeat(300)];
    for (let i = 0; i < 60; i++) urls.push(`/api/v2/situations?league=NFL&limit=${i}&orderBy=operational_visibility_score`);
    for (const l of [0.5, 99.9, 100.0001, 250, 251, 1e9, -3, "abc", "", "Infinity"]) urls.push(`/api/v2/situations?league=NFL&limit=${l}`);
    for (const league of leagues) urls.push(`/api/v2/situations?league=${encodeURIComponent(league)}&limit=100&orderBy=operational_visibility_score`);
    for (const order of ["confidence", "escalation_score", "updated_at", "DROP TABLE", "random"]) urls.push(`/api/v2/situations?league=NFL&limit=100&orderBy=${order}`);
    for (let i = 0; i < 20; i++) urls.push(`/api/v2/situations?league=NFL&limit=100&orderBy=operational_visibility_score&sport=s${i}`);
    for (let i = 0; i < 20; i++) urls.push(`/api/v2/situations?situationType=t${i}&state=x${i}&activeOnly=${i % 2 ? "true" : "1"}`);
    for (let i = 0; i < 20; i++) urls.push(`/api/v2/situations?league=NFL&limit=100&orderBy=operational_visibility_score&junk${i}=${i}&_=${Date.now() + i}`);
    urls.push("/api/v2/situations?league=NFL&league=NBA&limit=100"); // array-valued param
    urls.push("/api/v2/situations");
    return urls;
  }

  it(`a few hundred distinct query strings leave at most WARMUP_SHAPES.length files`, async () => {
    const urls = junkUrls();
    for (const url of urls) {
      const res = await fetch(base + url);
      expect([200, 503]).toContain(res.status);
      await res.arrayBuffer();
    }
    await drainBuilds();
    // The cache did see a key per variant (one build each, no sharing)...
    expect(build.calls).toBeGreaterThan(100);
    // ...but only the two exact board URLs in the list got a file (NFL and NBA,
    // league=X&limit=100&orderBy=operational_visibility_score). limit=100 with
    // any other order, a lower-case league, an extra param that changes a key
    // field: none of them is a snapshot shape.
    const files = fs.existsSync(SNAPSHOT_DIR) ? fs.readdirSync(SNAPSHOT_DIR) : [];
    expect(files.length).toBeLessThanOrEqual(cache.WARMUP_SHAPES.length);
    const savedKeys = files.map((f) => Buffer.from(f.replace(/\.json$/, ""), "hex").toString()).sort();
    expect(savedKeys).toEqual([
      cache.situationsCacheKey({ ...NFL, league: "NBA" }),
      cache.situationsCacheKey(NFL),
    ].sort());
  });

  it("every client shape gets a file, and the total is exactly WARMUP_SHAPES.length", async () => {
    const shapes = [
      "/api/v2/situations?limit=15&orderBy=operational_visibility_score", // FlagshipHome
      ...["NFL", "NBA", "MLB", "CFB"].map((l) => `/api/v2/situations?league=${l}&limit=100&orderBy=operational_visibility_score`),
      ...junkUrls(),
    ];
    for (const url of shapes) await (await fetch(base + url)).arrayBuffer();
    // The story page's index ({ limit: 500 }) is built by /:id, not the list route.
    await (await fetch(base + "/api/v2/situations/sit-nope")).arrayBuffer();
    await drainBuilds();
    const files = fs.readdirSync(SNAPSHOT_DIR);
    expect(files.filter((f) => f.endsWith(".tmp"))).toHaveLength(0);
    expect(files).toHaveLength(cache.WARMUP_SHAPES.length);
  });

  it("a non-allowlisted shape still builds and caches in memory, it just has no snapshot", async () => {
    const odd = { league: "NFL", limit: 37, activeOnly: false, orderBy: "confidence" as const };
    expect((await cache.getSituationsPayload(odd)).state).toBe("cold");
    expect((await cache.getSituationsPayload(odd)).state).toBe("fresh");
    await drainBuilds();
    expect(fs.existsSync(SNAPSHOT_DIR) ? fs.readdirSync(SNAPSHOT_DIR) : []).toHaveLength(0);
  });

  it("opening writes sweeps files that are not a current shape's (old shapes, crash leftovers)", async () => {
    await cache.getSituationsPayload(NFL);
    const [kept] = await snapshotFiles();
    fs.writeFileSync(path.join(SNAPSHOT_DIR, "deadbeef.json"), "{}");
    fs.writeFileSync(path.join(SNAPSHOT_DIR, `${kept}.123.tmp`), "partial");
    simulateRestart();
    await new Promise((r) => setTimeout(r, 100));
    expect(fs.readdirSync(SNAPSHOT_DIR)).toEqual([kept]);
  });

  it("the sweep deletes only its own .json/.tmp files, never anything else in the directory", async () => {
    await cache.getSituationsPayload(NFL);
    const [kept] = await snapshotFiles();
    // What a shared directory might hold if SITUATIONS_SNAPSHOT_DIR pointed at it.
    const foreign = ["edge_setter.db", "edge_setter.db-wal", "config.json", "notes.txt", "README", "backup.tmp"];
    for (const name of foreign) fs.writeFileSync(path.join(SNAPSHOT_DIR, name), "keep me");
    fs.mkdirSync(path.join(SNAPSHOT_DIR, "subdir"));
    fs.writeFileSync(path.join(SNAPSHOT_DIR, "abc123.json"), "{}"); // ours, stale shape
    simulateRestart();
    await new Promise((r) => setTimeout(r, 100));
    expect(fs.readdirSync(SNAPSHOT_DIR).sort()).toEqual([kept, ...foreign, "subdir"].sort());
  });
});

describe("snapshot writes wait for the boot warm-up window", () => {
  it("a build before the window opens is served but does not replace the previous snapshot", async () => {
    const first = await cache.getSituationsPayload(NFL);
    const [file] = await snapshotFiles();
    const before = fs.readFileSync(path.join(SNAPSHOT_DIR, file), "utf8");

    simulateRestart({ openWrites: false });
    process.env.SITUATIONS_SNAPSHOT_MAX_AGE_MS = "0"; // force a real build, not the snapshot
    await new Promise((r) => setTimeout(r, 5));
    const boot = await cache.getSituationsPayload(NFL);
    expect(boot.state).toBe("cold");
    expect(boot.payload).not.toEqual(first.payload);
    await drainBuilds();
    expect(fs.readFileSync(path.join(SNAPSHOT_DIR, file), "utf8")).toBe(before);
  });

  it("scheduleSituationsWarmup opens writes once the window has passed, even with the warm-up off", async () => {
    simulateRestart({ openWrites: false });
    process.env.SITUATIONS_WARMUP = "0";
    process.env.SITUATIONS_WARMUP_DELAY_MS = "150";
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await cache.scheduleSituationsWarmup(Promise.resolve());
      await cache.getSituationsPayload(NFL); // inside the window
      await drainBuilds();
      expect(fs.existsSync(SNAPSHOT_DIR) ? fs.readdirSync(SNAPSHOT_DIR) : []).toHaveLength(0);

      await new Promise((r) => setTimeout(r, 250)); // window open
      await cache.getSituationsPayload({ ...NFL, league: "NBA" });
      expect(await snapshotFiles()).toHaveLength(1);
    } finally {
      log.mockRestore();
      delete process.env.SITUATIONS_WARMUP;
      delete process.env.SITUATIONS_WARMUP_DELAY_MS;
    }
  });

  it("an empty build never overwrites a saved non-empty one", async () => {
    await cache.getSituationsPayload(NFL);
    const [file] = await snapshotFiles();
    const before = fs.readFileSync(path.join(SNAPSHOT_DIR, file), "utf8");

    simulateRestart();
    process.env.SITUATIONS_SNAPSHOT_MAX_AGE_MS = "0";
    await new Promise((r) => setTimeout(r, 5));
    const real = await import("../situations-worker");
    const spy = vi.spyOn(real, "buildSituationsPayload").mockImplementation(
      () => ({ payload: { count: 0, situations: [] }, usage: { statements: 1, ms: 0 }, buildMs: 0 }) as any,
    );
    try {
      expect((await cache.getSituationsPayload(NFL)).payload.count).toBe(0);
      await drainBuilds();
    } finally {
      spy.mockRestore();
    }
    expect(fs.readFileSync(path.join(SNAPSHOT_DIR, file), "utf8")).toBe(before);
  });

  it("defaults SITUATIONS_SNAPSHOT_MAX_AGE_MS to 30 minutes", async () => {
    await cache.getSituationsPayload(NFL);
    const [file] = await snapshotFiles();
    const p = path.join(SNAPSHOT_DIR, file);
    const raw = JSON.parse(fs.readFileSync(p, "utf8"));
    fs.writeFileSync(p, JSON.stringify({ ...raw, builtAt: Date.now() - 29 * 60_000 }));
    simulateRestart();
    expect((await cache.getSituationsPayload(NFL)).state).toBe("snapshot");
    await drainBuilds();

    fs.writeFileSync(p, JSON.stringify({ ...raw, builtAt: Date.now() - 31 * 60_000 }));
    simulateRestart();
    expect((await cache.getSituationsPayload(NFL)).state).toBe("cold");
  });
});
