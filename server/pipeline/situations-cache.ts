/**
 * Edge Setter — stale-while-revalidate cache in front of the situations build.
 *
 * The worker thread (situations-worker.ts) is what keeps a slow build off the
 * event loop. This is what keeps a slow build off the REQUEST: a request that
 * waits 22s for a worker is still a request that fails at the client's 12s abort,
 * it just no longer kills the instance. So the payload is cached, every request
 * is answered from the cache, and the rebuild happens behind it.
 *
 * THE FOUR STATES A REQUEST CAN BE IN
 *   fresh    — cached, younger than the TTL. Answered immediately, no rebuild.
 *   stale    — cached, older than the TTL. Answered immediately from the stale
 *              copy, with a rebuild kicked off behind it. Serving data that is 45
 *              seconds old is the whole point; this endpoint describes situations
 *              that move over hours.
 *   cold     — nothing cached (the first request after a deploy). Waits for the
 *              build, bounded by SITUATIONS_COLD_WAIT_MS. See below.
 *   snapshot — nothing cached in memory, but a recent build of the same shape
 *              was saved to disk (a previous process, before a deploy restart).
 *              Answered immediately from it, with a rebuild kicked off behind it,
 *              exactly like `stale`. See "THE DISK SNAPSHOT" below.
 *   timeout  — cold, no usable snapshot, and the build did not finish inside that
 *              bound. The route answers 503 with Retry-After (it used to answer
 *              200 with an empty list, which a client cannot tell apart from "no
 *              situations"). The build is NOT cancelled; it keeps running and
 *              populates the cache for the next request.
 *
 * THE DISK SNAPSHOT
 * The in-memory cache is the last good build, but it dies with the process, and
 * the boot warm-up deliberately waits for the ingestion cycle plus a 120s floor
 * (see awaitWarmupWindow). So for the first minutes after every deploy, every
 * shape was cold: each board's first request waited 9s and got an empty list
 * (prod log signature "200 in ~9002ms sql=0/0.0ms"). Every successful build is
 * now also written to SITUATIONS_SNAPSHOT_DIR (default: the persistent
 * PIPELINE_DATA_DIR/DATA_DIR disk), at most once per SNAPSHOT_WRITE_INTERVAL per
 * shape, and a cold miss reads it back if it is younger than
 * SITUATIONS_SNAPSHOT_MAX_AGE_MS (30 min). Only the WARMUP_SHAPES get a file
 * (the directory holds at most that many), empty builds are not saved, and no
 * write happens before the boot warm-up window opens. The board applies its own age cut to what
 * it prints (withinBoardAge), so a snapshot from before a restart is served on
 * the same terms as a stale in-memory copy. SITUATIONS_SNAPSHOT=0 turns it off.
 *
 * WHY A COLD REQUEST WAITS INSTEAD OF ANSWERING EMPTY IMMEDIATELY
 * Measured against the client, not guessed. `fetchCanonicalSituations` goes
 * through `apiRequest`, which is `fetchWithTimeout(..., 12000)`, and all four
 * league boards plus the homepage pass `poll: false` — one shot per mount. So an
 * empty first answer is not "retried in a moment"; it is what that visitor sees
 * until they reload. On the boards an empty payload degrades to the legacy signal
 * feed (`buildBoardSituations` fallback, "Watching, nothing confirmed"); on
 * FlagshipHome it falls through to /api/v2/signals. Both are real, intended
 * degradations — and both are strictly worse than waiting 3 seconds for the real
 * answer. Waiting is also free here in the way it was not before: the wait happens
 * while the event loop is idle, so /healthz keeps answering and the instance
 * survives. The bound is 9s, under the client's 12s abort, so the client sees our
 * empty payload rather than its own AbortError.
 *
 * (Worth stating plainly: at prod's current 22.9s, EVERY situations request
 * already exceeds the 12s client abort. Nobody is being served this endpoint
 * today. A 9s cold wait that answers with real data most of the time is an
 * improvement on that, not a regression from it.)
 *
 * ONE REBUILD AT A TIME, GLOBALLY
 * There is one worker, and better-sqlite3 inside it is synchronous, so two
 * concurrent builds would serialize anyway — queued explicitly so the queue is
 * bounded instead of being an unbounded pile of pending postMessage calls. A
 * request for a key that is already building joins that build rather than adding
 * one.
 */
import fs from "fs";
import path from "path";
import { Worker } from "worker_threads";
import type { CanonicalSituationApiQuery } from "./situations-api";
import type { SituationsPayload, SituationsWorkerMessage } from "./situations-worker";
import { createInFlightBuffer, formatInFlightStatement, type SqlUsage } from "../sql-accounting";

export type SituationsCacheState = "fresh" | "stale" | "snapshot" | "cold" | "timeout";

export interface SituationsResult {
  readonly payload: SituationsPayload;
  readonly state: SituationsCacheState;
  /** Age of the payload in ms; 0 for a payload built by this request. */
  readonly ageMs: number;
  /** SQL accounting of the build that produced this payload, for the request log. */
  readonly usage?: SqlUsage;
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

/** How long a payload counts as fresh. Matches the build caches in situations-api. */
const ttlMs = () => envInt("SITUATIONS_CACHE_TTL_MS", 45_000, 0, 3_600_000);
/** How long a cold request waits for a build. Must stay under the client's 12s. */
const coldWaitMs = () => envInt("SITUATIONS_COLD_WAIT_MS", 9_000, 0, 60_000);
/** A build over this is abandoned and the worker recycled. */
const buildTimeoutMs = () => envInt("SITUATIONS_BUILD_TIMEOUT_MS", 30_000, 1_000, 600_000);
/**
 * The same, for a boot warm-up build. Four times the request budget, because a
 * warm-up build is not answering anyone.
 *
 * PROD, 2026-10-08 05:20 UTC: two warm-up builds were terminated at
 * SITUATIONS_BUILD_TIMEOUT_MS with over 25s and over 29s in flight on
 * getCleanFoundingSituationConfidences, and the third build of the same run
 * finished in 3.9s. Nothing was wrong with the worker. The first two attempts
 * were simply reading a cold 5GB file, and they were killed just short of
 * finishing — after which the work they had already done survived only as
 * warmed OS page cache for the attempt that did complete. Paying for a cold read
 * three times and keeping the result once is the worst available outcome.
 *
 * WHY THE REQUEST BUDGET CANNOT JUST BE RAISED INSTEAD: 30s is already far past
 * what a request can use. A cold request waits SITUATIONS_COLD_WAIT_MS (9s),
 * then answers from the stale copy or `timeout` and leaves the build running. So
 * the request budget's job is to recycle a wedged worker before it blocks later
 * builds, and 30s is a reasonable answer to that. The warm-up's job is the
 * opposite: finish the cold build, however long the disk takes, while nothing is
 * waiting on it.
 *
 * WHY 120s IS SAFE HERE, specifically:
 *   - it runs in the worker, so the main thread's event loop is untouched
 *     whatever it costs (that is #81's offload);
 *   - it runs after the boot ingestion cycle has settled plus a floor after
 *     listen (#82's gate), so the instance is already serving health checks;
 *   - no request can be made to wait on it. A request for a shape being warmed
 *     joins the in-flight build, but `getSituationsPayload` races every build
 *     against the 9s cold wait and answers empty when the race is lost — it
 *     never awaits a build to completion;
 *   - a timeout still recycles the worker, so a genuinely wedged thread is still
 *     killed; it just gets four times as long to prove it is wedged.
 *
 * It is only the budget that changes. An earlier draft of this also stopped a
 * warm-up timeout counting towards MAX_WORKER_FAILURES, on the theory that three
 * cold warm-up builds could make the service give up on the worker and move
 * every later build onto the main thread. That theory is wrong: see the note in
 * buildInWorker — a successful respawn resets the counter, so no number of build
 * timeouts reaches the guard. The accounting needed no change, so it did not get
 * one.
 */
const warmupBuildTimeoutMs = () =>
  envInt("SITUATIONS_WARMUP_BUILD_TIMEOUT_MS", 120_000, 1_000, 900_000);
/**
 * Distinct query shapes kept. league x sport x type x state x limit x order is
 * unbounded in the free-text fields, so without a cap a caller varying `?league=`
 * is a memory leak that ends in the OOM-kill this endpoint already caused once
 * (#51). 32 covers every shape the client actually sends: 4 boards + homepage +
 * the detail page.
 */
const MAX_CACHE_ENTRIES = 32;
/** Builds that may be queued at once before a cold request is answered empty. */
const MAX_QUEUED_BUILDS = 4;
/** Consecutive worker failures after which the worker is given up on. */
const MAX_WORKER_FAILURES = 3;

/**
 * How old a disk snapshot may be and still be served on a cold miss.
 *
 * 30 minutes. Writes are throttled to one per shape per 5 minutes, and a Render
 * deploy keeps the old instance serving (and writing) until the new one is
 * healthy, so a deploy restart finds a snapshot a few minutes old. The boards
 * that read this pass `poll: false`: whatever the first answer is stays on
 * screen until a reload. 30 minutes is plenty for a deploy and bounds how old
 * that answer can be. An instance that was down for longer gets a cold build
 * (and a 503 + retry if the build misses the wait), not an hours-old board.
 */
const snapshotMaxAgeMs = () => envInt("SITUATIONS_SNAPSHOT_MAX_AGE_MS", 30 * 60_000, 0, 7 * 24 * 3_600_000);
/**
 * At most one snapshot write per shape per interval. A build lands every ~45s
 * per shape under traffic; the snapshot only has to survive a restart, so
 * rewriting a multi-MB file that often is pure disk churn.
 */
const SNAPSHOT_WRITE_INTERVAL_MS = 5 * 60_000;
const SNAPSHOT_VERSION = 1;

const EMPTY_PAYLOAD: SituationsPayload = { count: 0, situations: [] };
/** Error.name for a build the worker did not finish in time. */
const BUILD_TIMEOUT = "SituationsBuildTimeout";

interface CacheEntry {
  payload: SituationsPayload;
  builtAt: number;
  usage: SqlUsage;
  source: "worker" | "in-thread" | "snapshot";
}

/** Insertion-ordered, and re-inserted on read, so the first key is the LRU. */
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<CacheEntry | null>>();
let queuedBuilds = 0;
/** Serializes builds. Resolved-or-rejected either way; a failure must not wedge it. */
let buildChain: Promise<unknown> = Promise.resolve();

/**
 * Stable key for a query. Field order is fixed by this function, not by the
 * object's insertion order, so two equivalent queries cannot land on two entries.
 */
export function situationsCacheKey(query: CanonicalSituationApiQuery): string {
  const fields: unknown[] = [
    query.league ?? "", query.sport ?? "", query.situationType ?? "",
    query.lifecycleState ?? "", query.activeOnly ? 1 : 0,
    query.orderBy ?? "", query.limit ?? "",
  ];
  // Appended only when set, so every list key (and the snapshot file named
  // after it) is unchanged.
  if (query.situationId !== undefined) fields.push(query.situationId);
  return JSON.stringify(fields);
}

function readCache(key: string): CacheEntry | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  cache.delete(key);
  cache.set(key, entry); // most-recently-used last
  return entry;
}

function writeCache(key: string, entry: CacheEntry): void {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

/* ─── Disk snapshot ────────────────────────────────────────────────────────── */

/**
 * Where snapshots live, or null when they are off.
 *
 * Only a persistent disk: an explicit SITUATIONS_SNAPSHOT_DIR, else the same
 * PIPELINE_DATA_DIR / DATA_DIR the pipeline DB uses. Never /tmp or the working
 * directory (the store's last-resort fallbacks): a snapshot on an ephemeral disk
 * cannot survive the restart it exists for, and /tmp filling up is how the
 * September incident started. Under vitest, only an explicit
 * SITUATIONS_SNAPSHOT_DIR enables it, for the same reason as the worker path
 * (resolveSituationsWorkerPath): suites that point PIPELINE_DATA_DIR at a temp
 * dir and expect a cold build must not find another test's snapshot.
 */
export function resolveSituationsSnapshotDir(): string | null {
  if (process.env.SITUATIONS_SNAPSHOT === "0") return null;
  const explicit = process.env.SITUATIONS_SNAPSHOT_DIR;
  if (explicit) return explicit;
  if (process.env.VITEST) return null;
  const base = process.env.PIPELINE_DATA_DIR || process.env.DATA_DIR;
  return base ? path.join(base, "situations-snapshots") : null;
}

/**
 * The only shapes that get a snapshot: WARMUP_SHAPES, the shapes the client
 * actually sends (four boards, homepage, story page).
 *
 * The cache key is built from the request's free-text fields (league, sport,
 * situationType, lifecycle_state) and its numeric `limit` (any value 0–250,
 * fractions included), so the set of keys a caller can produce is unbounded.
 * Memory is capped by MAX_CACHE_ENTRIES; disk was not, and a disk filling up is
 * how the September incident started. An allowlist caps the directory at
 * WARMUP_SHAPES.length files whatever the query string says. Any other shape is
 * still built and cached in memory as before; it just has no snapshot, so after
 * a restart it is a cold build like it always was.
 *
 * Lazy because WARMUP_SHAPES is declared further down the module.
 */
let snapshotKeys: Set<string> | null = null;
function isSnapshotShape(key: string): boolean {
  snapshotKeys ??= new Set(WARMUP_SHAPES.map(situationsCacheKey));
  return snapshotKeys.has(key);
}

function snapshotFile(dir: string, key: string): string {
  // The key is JSON of short query fields; hex keeps it a safe file name.
  return path.join(dir, `${Buffer.from(key).toString("hex").slice(0, 200)}.json`);
}

/**
 * Writes are held until the boot warm-up window opens (scheduleSituationsWarmup):
 * the boot ingestion cycle has settled and the floor after listen has passed.
 * A build before that is served normally, but it does not replace the snapshot
 * the previous process left: boot is when the DB is most likely to be mid-cycle
 * or, as on 2026-06-26, freshly reseeded, and an empty or partial build saved
 * then would be what the NEXT restart serves. Until the window opens, the
 * previous process's snapshot is the better copy.
 */
let snapshotWritesOpen = false;

/** Snapshot writes and sweeps in flight; no caller awaits one (see situationsSnapshotWritesIdle). */
const snapshotWrites = new Set<Promise<void>>();

/** Open snapshot writes. Called by the warm-up scheduler; exported for tests. */
export function openSituationsSnapshotWrites(): void {
  if (snapshotWritesOpen) return;
  snapshotWritesOpen = true;
  const dir = resolveSituationsSnapshotDir();
  if (dir) {
    const sweep = sweepSnapshotDir(dir);
    snapshotWrites.add(sweep);
    void sweep.finally(() => snapshotWrites.delete(sweep));
  }
}

/**
 * Names this module writes, and so the only names the sweep may delete: a
 * snapshot (`<hex key>.json`) or its temp file (`<hex key>.json.<pid>.tmp`).
 * SITUATIONS_SNAPSHOT_DIR is an env var; pointed at a shared directory (the
 * data dir that holds the pipeline DB, say), a sweep that deleted "anything not
 * ours" would delete the DB. Anything else in the directory is left alone.
 */
const SNAPSHOT_FILE_NAME = /^[0-9a-f]+\.json(?:\.\d+\.tmp)?$/;

/**
 * Delete this module's files in the snapshot dir that are not a current
 * shape's: snapshots of shapes since dropped from WARMUP_SHAPES, and `.tmp`
 * files a crash left between write and rename. Only .json/.tmp files named by
 * snapshotFile are touched (SNAPSHOT_FILE_NAME). Keeps the directory at its
 * fixed size across releases, not just within one process.
 */
async function sweepSnapshotDir(dir: string): Promise<void> {
  try {
    const keep = new Set(WARMUP_SHAPES.map((s) => path.basename(snapshotFile(dir, situationsCacheKey(s)))));
    for (const name of await fs.promises.readdir(dir)) {
      if (keep.has(name) || !SNAPSHOT_FILE_NAME.test(name)) continue;
      await fs.promises.unlink(path.join(dir, name)).catch(() => undefined);
    }
  } catch (e: any) {
    if (e?.code !== "ENOENT") console.warn(`[situations-cache] snapshot sweep failed: ${e?.message ?? e}`);
  }
}

/** When each shape was last written, so writes are throttled per shape. */
const snapshotWrittenAt = new Map<string, number>();
/** Shapes whose snapshot this process has read (hit or miss), or is reading. */
const snapshotRead = new Map<string, Promise<CacheEntry | null>>();

/**
 * Save a build so the next process can serve it on a cold miss. Fire and forget:
 * written to a temp file and renamed, so a crash mid-write leaves the previous
 * snapshot intact rather than a truncated one, and every error is logged and
 * dropped. A snapshot is an optimisation; failing to write one must never fail
 * the build that produced it.
 */
function writeSnapshot(key: string, entry: CacheEntry): void {
  if (!snapshotWritesOpen || !isSnapshotShape(key)) return;
  // An empty build is not saved. Serving [] from disk adds nothing over a cold
  // build, and an empty build is exactly what a reseeded or half-migrated DB
  // produces; saving it would overwrite the last good copy. If the league
  // really has gone quiet, the older non-empty snapshot simply ages out
  // (SITUATIONS_SNAPSHOT_MAX_AGE_MS) because nothing rewrites it.
  if (entry.payload.situations.length === 0) return;
  const dir = resolveSituationsSnapshotDir();
  if (!dir) return;
  const last = snapshotWrittenAt.get(key) ?? 0;
  if (entry.builtAt - last < SNAPSHOT_WRITE_INTERVAL_MS) return;
  snapshotWrittenAt.set(key, entry.builtAt);
  const file = snapshotFile(dir, key);
  const tmp = `${file}.${process.pid}.tmp`;
  const body = JSON.stringify({ v: SNAPSHOT_VERSION, key, builtAt: entry.builtAt, payload: entry.payload });
  const write = (async () => {
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(tmp, body);
      await fs.promises.rename(tmp, file);
    } catch (e: any) {
      snapshotWrittenAt.delete(key); // try again on the next build
      console.warn(`[situations-cache] snapshot write failed: ${e?.message ?? e}`);
      await fs.promises.unlink(tmp).catch(() => undefined);
    }
  })();
  snapshotWrites.add(write);
  void write.finally(() => snapshotWrites.delete(write));
}


/**
 * Settles once every snapshot write started so far has finished. For tests and
 * shutdown: a write is fire-and-forget, so without this a caller that clears
 * the directory can race a write still between writeFile and rename.
 */
export async function situationsSnapshotWritesIdle(): Promise<void> {
  while (snapshotWrites.size) await Promise.all([...snapshotWrites]);
}

/**
 * A saved build for `key`, if there is one young enough to serve. Read at most
 * once per shape per process: concurrent cold requests share the one read, and
 * later ones get null, because by then the in-memory cache is the source of
 * truth and a miss should not cost a disk read per request.
 */
function readSnapshot(key: string, now: number): Promise<CacheEntry | null> {
  if (!isSnapshotShape(key)) return Promise.resolve(null);
  const dir = resolveSituationsSnapshotDir();
  if (!dir) return Promise.resolve(null);
  const reading = snapshotRead.get(key);
  if (reading) return reading;
  const read = readSnapshotFile(dir, key, now);
  snapshotRead.set(key, read);
  // Once settled, later callers get null rather than the same old snapshot.
  void read.then(() => snapshotRead.set(key, Promise.resolve(null)));
  return read;
}

async function readSnapshotFile(dir: string, key: string, now: number): Promise<CacheEntry | null> {
  try {
    const raw = JSON.parse(await fs.promises.readFile(snapshotFile(dir, key), "utf8"));
    if (raw?.v !== SNAPSHOT_VERSION || raw.key !== key) return null;
    if (typeof raw.builtAt !== "number" || !Array.isArray(raw.payload?.situations)) return null;
    if (now - raw.builtAt > snapshotMaxAgeMs()) return null;
    return {
      payload: raw.payload as SituationsPayload,
      builtAt: raw.builtAt,
      usage: { statements: 0, ms: 0, origin: "snapshot" },
      source: "snapshot",
    };
  } catch (e: any) {
    if (e?.code !== "ENOENT") console.warn(`[situations-cache] snapshot read failed: ${e?.message ?? e}`);
    return null;
  }
}

/* ─── The worker ───────────────────────────────────────────────────────────── */

type Pending = {
  resolve: (value: { payload: SituationsPayload; usage: SqlUsage; buildMs: number }) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

let worker: Worker | null = null;
let workerBoot: Promise<Worker | null> | null = null;
/**
 * Shared memory the worker writes its in-flight statement into, so the SQL that
 * was running can be named when the worker is killed rather than lost.
 *
 * On the Oct 7 deploy two warm-up builds hit the 30s timeout and the worker was
 * terminated mid-statement. Nothing said which statement: the accounting hook
 * logs on completion, and those never completed. One buffer per worker, since a
 * recycled worker writing into the previous one's buffer would attribute its
 * statement to a thread that is already dead.
 */
let workerInFlight: SharedArrayBuffer | null = null;
let workerFailures = 0;
let workerGaveUp = false;
let warnedNoWorker = false;
const pending = new Map<number, Pending>();
let nextRequestId = 1;

/**
 * Where the built worker is. There is deliberately no TypeScript candidate:
 * `tsx` does not carry its loader into a worker thread ("Unknown file extension
 * .ts") and Node ignores a Worker execArgv that would add one — both measured —
 * so a `.ts` path would be a spawn failure on every dev boot rather than a
 * fallback. SITUATIONS_WORKER_PATH overrides, which is how the tests point at a
 * worker they built themselves.
 */
export function resolveSituationsWorkerPath(): string | null {
  const override = process.env.SITUATIONS_WORKER_PATH;
  if (override) return fs.existsSync(override) ? override : null;
  // Under vitest, only an explicit override spawns a worker. Otherwise whether a
  // test runs in-thread or in a worker would depend on whether someone had run
  // `npm run build` on that machine — and a worker does not see the test's
  // `vi.mock("../../storage")`, so the two paths are not interchangeable. The
  // offload suite sets the override and exercises the real artifact; everything
  // else stays in-thread, the same way in CI as on a laptop with a stale dist/.
  if (process.env.VITEST) return null;
  const built = path.resolve(process.cwd(), "dist", "situations-worker.cjs");
  return fs.existsSync(built) ? built : null;
}

/** True when a situations build will run off the main thread. */
export function situationsWorkerAvailable(): boolean {
  if (process.env.SITUATIONS_WORKER === "0" || workerGaveUp) return false;
  return resolveSituationsWorkerPath() !== null;
}

function failPending(error: Error): void {
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    p.reject(error);
  }
  pending.clear();
}

/**
 * Name the statement the worker was inside when it died, if it was inside one.
 *
 * Read BEFORE terminate(): the buffer outlives the thread (it belongs to this
 * process), but reading first keeps the log line adjacent to the reason. "No
 * statement in flight" is reported too — it is the answer to a different
 * question, namely that the thread died outside SQLite.
 */
function logInFlightStatement(reason: string): void {
  const buffer = workerInFlight;
  workerInFlight = null; // one line per death, not one per later drop
  if (!buffer) return;
  const line = formatInFlightStatement(buffer, `situations worker ${reason}`);
  if (line) console.warn(line);
  else console.warn(`[situations-worker] ${reason} with no statement in flight`);
}

function dropWorker(reason: string): void {
  const dying = worker;
  worker = null;
  workerBoot = null;
  logInFlightStatement(reason);
  failPending(new Error(`situations worker unavailable: ${reason}`));
  if (dying) void dying.terminate().catch(() => {});
}

function spawnWorker(): Promise<Worker | null> {
  const entry = resolveSituationsWorkerPath();
  if (!entry) return Promise.resolve(null);

  return new Promise<Worker | null>((resolve) => {
    let settled = false;
    const settle = (value: Worker | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let next: Worker;
    const inFlightBuffer = createInFlightBuffer();
    try {
      next = new Worker(entry, { workerData: { inFlightBuffer } });
    } catch (e: any) {
      console.warn(`[situations-worker] spawn failed: ${e?.message ?? e}`);
      workerFailures++;
      settle(null);
      return;
    }
    next.unref(); // a pending build must never hold the process open
    workerInFlight = inFlightBuffer;

    // Booting opens a cold DB handle and runs the schema check. If that never
    // reports ready, treat the worker as unusable rather than waiting forever.
    const bootTimer = setTimeout(() => {
      console.warn(`[situations-worker] boot timed out after ${buildTimeoutMs()}ms`);
      workerFailures++;
      dropWorker("boot timeout");
      settle(null);
    }, buildTimeoutMs());
    bootTimer.unref();

    next.on("message", (message: SituationsWorkerMessage) => {
      if (message.kind === "ready") {
        clearTimeout(bootTimer);
        workerFailures = 0;
        console.log(`[situations-worker] ready in ${message.bootMs}ms (${entry})`);
        settle(next);
        return;
      }
      const p = pending.get(message.id);
      if (!p) return; // timed out already, or a reply to a recycled worker
      pending.delete(message.id);
      clearTimeout(p.timer);
      if (message.ok) p.resolve({ payload: message.payload, usage: message.usage, buildMs: message.buildMs });
      else p.reject(new Error(message.error));
    });

    next.on("error", (e) => {
      console.warn(`[situations-worker] error: ${e.message}`);
      clearTimeout(bootTimer);
      workerFailures++;
      dropWorker(e.message);
      settle(null);
    });

    next.on("exit", (code) => {
      clearTimeout(bootTimer);
      if (worker === next) {
        if (code !== 0) workerFailures++;
        dropWorker(`exited with code ${code}`);
      }
      settle(null);
    });

    worker = next;
  });
}

async function ensureWorker(): Promise<Worker | null> {
  if (process.env.SITUATIONS_WORKER === "0" || workerGaveUp) return null;
  if (worker && workerBoot) return workerBoot;
  if (!resolveSituationsWorkerPath()) {
    if (!warnedNoWorker) {
      warnedNoWorker = true;
      const expected = process.env.SITUATIONS_WORKER_PATH
        ? `SITUATIONS_WORKER_PATH=${process.env.SITUATIONS_WORKER_PATH}`
        : "dist/situations-worker.cjs";
      console.log(
        `[situations-worker] no worker at ${expected} — building situations ` +
        "in-thread (expected under npm run dev and vitest)",
      );
    }
    return null;
  }
  if (workerFailures >= MAX_WORKER_FAILURES) {
    workerGaveUp = true;
    console.warn(
      `[situations-worker] giving up after ${workerFailures} failures — ` +
      "serving situations in-thread, which can block the event loop",
    );
    return null;
  }
  workerBoot = spawnWorker();
  return workerBoot;
}

function buildInWorker(w: Worker, query: CanonicalSituationApiQuery, budgetMs: number) {
  return new Promise<{ payload: SituationsPayload; usage: SqlUsage; buildMs: number }>((resolve, reject) => {
    const id = nextRequestId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      // A synchronous better-sqlite3 call cannot be interrupted; terminating the
      // thread is the only way to stop it, and leaving it running would block
      // every later build behind it.
      //
      // NOTE ON workerFailures, because it is easy to misread: incrementing it
      // here cannot lead to MAX_WORKER_FAILURES on its own. dropWorker kills the
      // thread, the next build spawns a replacement, and the "ready" handler
      // below resets this counter to 0. So the give-up path — which falls back
      // to building on the MAIN THREAD — is reachable from repeated spawn/boot
      // failures, not from repeated build timeouts, however many of those there
      // are. That is the right behaviour for this file (a timeout loop that
      // kept the loop free beats one that moved the work onto it), and it is
      // asserted both ways in situations-warmup-timeout.test.ts so a future
      // change to the reset does not quietly turn a slow disk into in-thread
      // builds.
      workerFailures++;
      dropWorker(`build exceeded ${budgetMs}ms`);
      const error = new Error(`situations build exceeded ${budgetMs}ms`);
      error.name = BUILD_TIMEOUT; // never retried in-thread — see startBuild
      reject(error);
    }, budgetMs);
    timer.unref();
    pending.set(id, { resolve, reject, timer });
    try {
      w.postMessage({ id, query });
    } catch (e: any) {
      pending.delete(id);
      clearTimeout(timer);
      reject(new Error(String(e?.message ?? e)));
    }
  });
}

/**
 * The in-thread fallback: today's behaviour exactly, including its ability to
 * block the loop. Loaded lazily so requiring this module does not pull the whole
 * situations build graph into a process that only wants the cache.
 */
async function buildInThread(query: CanonicalSituationApiQuery) {
  const { buildSituationsPayload } = await import("./situations-worker");
  return buildSituationsPayload(query);
}

/* ─── Build scheduling ─────────────────────────────────────────────────────── */

function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = buildChain.then(fn, fn);
  buildChain = run.then(() => undefined, () => undefined);
  return run;
}

/**
 * Build one payload for `key`.
 *
 * `blocking` says whether a request is waiting on this build with nothing to
 * serve, and it decides the one dangerous question here: may this fall back to an
 * in-thread build if the worker fails?
 *
 *   blocking (a cold request)  — yes. The alternative is answering empty to a
 *     visitor who gets one shot, and an in-thread build is exactly what shipped
 *     before this change, so it is no worse than the status quo.
 *   background (a stale revalidate) — NO. There is already a good payload to
 *     serve, so nothing is gained, and the cost is a 20s+ synchronous block
 *     arriving out of nowhere on a request that was answered instantly. An
 *     earlier version of this file did fall back here, and the stale-rebuild test
 *     caught it: killing the worker mid-rebuild put the whole build back on the
 *     main thread, which is the failure this entire PR exists to prevent.
 *
 * A build that failed by TIMEOUT never falls back, blocking or not. A build that
 * just took longer than 30s in the worker is the last thing to re-run on the
 * thread answering health checks.
 */
async function startBuild(
  key: string,
  query: CanonicalSituationApiQuery,
  blocking: boolean,
  /**
   * store: false builds without writing the cache or a snapshot. The by-id
   * lookup uses it: one key per situation id would push the board shapes out
   * of this 32-entry LRU, and a board shape evicted is a board answering 503.
   */
  opts: { readonly warmup?: boolean; readonly store?: boolean } = {},
): Promise<CacheEntry | null> {
  const existing = inFlight.get(key);
  if (existing) return existing;
  if (queuedBuilds >= MAX_QUEUED_BUILDS) return null;

  queuedBuilds++;
  const run = (async (): Promise<CacheEntry | null> => {
    try {
      return await exclusive(async () => {
        const w = await ensureWorker();
        let built: { payload: SituationsPayload; usage: SqlUsage; buildMs: number };
        let source: CacheEntry["source"] = "worker";
        if (w) {
          try {
            built = await buildInWorker(
              w,
              query,
              opts.warmup ? warmupBuildTimeoutMs() : buildTimeoutMs(),
            );
          } catch (e: any) {
            const timedOut = e?.name === BUILD_TIMEOUT;
            if (timedOut || !blocking) {
              // Nothing to fall back to that is better than what the caller
              // already has. Let it through; getSituationsPayload answers from
              // the stale copy, or `timeout` if there is none.
              throw e;
            }
            console.warn(`[situations-worker] build failed, falling back in-thread: ${e?.message ?? e}`);
            built = await buildInThread(query);
            source = "in-thread";
          }
        } else {
          // No worker at all — the dev and vitest path. In-thread is not a
          // fallback here, it is the only implementation, so a background
          // revalidate uses it too or the cache would never refresh.
          built = await buildInThread(query);
          source = "in-thread";
        }
        const entry: CacheEntry = {
          payload: built.payload,
          builtAt: Date.now(),
          usage: { ...built.usage, origin: source },
          source,
        };
        if (opts.store !== false) {
          writeCache(key, entry);
          writeSnapshot(key, entry);
        }
        return entry;
      });
    } catch (e: any) {
      console.warn(`[situations-cache] build failed: ${e?.message ?? e}`);
      return null;
    } finally {
      queuedBuilds--;
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, run);
  return run;
}

function resultFor(entry: CacheEntry, state: SituationsCacheState, now: number): SituationsResult {
  const ageMs = Math.max(0, now - entry.builtAt);
  return {
    payload: entry.payload,
    state,
    ageMs,
    usage: { ...entry.usage, origin: `${entry.source},${state},age=${(ageMs / 1000).toFixed(1)}s` },
  };
}

/**
 * The route's entry point. Never throws, never blocks the loop for longer than
 * the in-thread fallback would, and always answers with a valid payload shape.
 */
export async function getSituationsPayload(query: CanonicalSituationApiQuery): Promise<SituationsResult> {
  const key = situationsCacheKey(query);
  const cached = readCache(key);
  const now = Date.now();

  if (cached) {
    const ageMs = now - cached.builtAt;
    if (ageMs < ttlMs()) return resultFor(cached, "fresh", now);
    // Stale: answer from the stale copy and rebuild behind it. Deliberately not
    // awaited — and the rejection is swallowed, because a failed background
    // rebuild must not become an unhandled rejection on a request that succeeded.
    void startBuild(key, query, false).catch(() => undefined);
    return resultFor(cached, "stale", now);
  }

  // Not in memory: a previous process may have saved this shape before the
  // restart. Serve that at once and rebuild behind it, as for `stale`.
  const saved = await readSnapshot(key, now);
  // Another request may have filled the cache while this one read the disk
  // (the same snapshot, or a finished build): answer from the cache as usual.
  if (cache.has(key)) return getSituationsPayload(query);
  if (saved) {
    writeCache(key, saved);
    void startBuild(key, query, false).catch(() => undefined);
    return resultFor(saved, "snapshot", Date.now());
  }

  const wait = coldWaitMs();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), wait);
    timer.unref();
  });
  try {
    // The build is not cancelled when the deadline wins: it keeps running and
    // populates the cache, so the next request is a hit rather than another wait.
    const built = await Promise.race([startBuild(key, query, true), deadline]);
    if (built) return resultFor(built, "cold", Date.now());
  } finally {
    if (timer) clearTimeout(timer);
  }
  return { payload: EMPTY_PAYLOAD, state: "timeout", ageMs: 0 };
}

export interface SituationByIdResult {
  /** The situation, or null when none has this id (state "cold"). */
  readonly situation: SituationsPayload["situations"][number] | null;
  /** "cold": the build answered. "timeout": it missed the wait, so null means "unknown", not "absent". */
  readonly state: "cold" | "timeout";
  readonly usage?: SqlUsage;
}

/**
 * GET /api/v2/situations/:id: one situation, read by id in the worker.
 *
 * Not cached: a build for one id is one record plus its own rows (the corpus
 * and baselines it maps against are cached inside the build), and caching per
 * id would evict the board shapes (see startBuild's `store`). A second request
 * for the same id while one is building joins it. Same queue, same timeouts and
 * the same in-thread fallback rules as a cold list request.
 */
export async function getSituationById(situationId: string): Promise<SituationByIdResult> {
  const query: CanonicalSituationApiQuery = { situationId };
  const key = situationsCacheKey(query);
  const wait = coldWaitMs();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), wait);
    timer.unref();
  });
  try {
    const built = await Promise.race([startBuild(key, query, true, { store: false }), deadline]);
    if (built) {
      const situation = built.payload.situations.find((s) => s.id === situationId) ?? null;
      return { situation, state: "cold", usage: built.usage };
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
  return { situation: null, state: "timeout" };
}

/* ─── Boot warm-up ─────────────────────────────────────────────────────────── */

/**
 * Exactly the query shapes the client asks for, so a warm-up actually lands on
 * the keys real requests will read.
 *
 * Taken from client/src/lib/situationsApi.ts and the pages that call it: the four
 * league boards send `limit=100&orderBy=operational_visibility_score` with their
 * league and no activeOnly (all four pass `poll: false`), FlagshipHome sends
 * `limit=15`. The story page's /:id route reads its one situation by id
 * (getSituationById) and has no shape to warm. A shape that
 * differs in any field is a different cache key and the warm-up would be wasted
 * work, which is why these are written out rather than guessed at.
 */
export const WARMUP_SHAPES: readonly CanonicalSituationApiQuery[] = [
  { limit: 15, activeOnly: false, orderBy: "operational_visibility_score" },
  { league: "NFL", limit: 100, activeOnly: false, orderBy: "operational_visibility_score" },
  { league: "NBA", limit: 100, activeOnly: false, orderBy: "operational_visibility_score" },
  { league: "MLB", limit: 100, activeOnly: false, orderBy: "operational_visibility_score" },
  { league: "CFB", limit: 100, activeOnly: false, orderBy: "operational_visibility_score" },
];

/**
 * Build each shape once, in sequence, so the first visitor after a deploy gets a
 * cache hit instead of a cold build.
 *
 * SEQUENTIALLY, and this is the whole design of it. Firing all five at once would
 * put five builds in a queue bounded at MAX_QUEUED_BUILDS, and a real request
 * arriving during the warm-up would find the queue full and be answered EMPTY —
 * the warm-up would have caused the thing it exists to prevent. One at a time
 * leaves room in the queue, and a real request for a shape already being warmed
 * joins that build rather than adding one.
 *
 * Returns the number of shapes that ended up cached, for the boot log.
 */
export async function warmSituationsCache(
  shapes: readonly CanonicalSituationApiQuery[] = WARMUP_SHAPES,
): Promise<number> {
  let warmed = 0;
  for (const shape of shapes) {
    const key = situationsCacheKey(shape);
    if (cache.has(key)) { warmed++; continue; }
    const entry = await startBuild(key, shape, false, { warmup: true }).catch(() => null);
    if (entry) warmed++;
  }
  return warmed;
}

/**
 * A timer that cannot hold the process open, as a promise.
 *
 * `unref` matters here: the warm-up now waits minutes, and a boot that is
 * shutting down must not be kept alive by a pending warm-up.
 */
function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

/** Floor on how long after listen the warm-up may start. */
const warmupFloorMs = () => envInt("SITUATIONS_WARMUP_DELAY_MS", 120_000, 0, 1_800_000);
/** Cap on how long it will wait for the boot ingestion cycle to finish. */
const warmupMaxWaitMs = () => envInt("SITUATIONS_WARMUP_MAX_WAIT_MS", 600_000, 0, 1_800_000);

export type WarmupGate = "settled" | "timeout" | "none";

/**
 * Wait until it is safe to warm: the boot ingestion cycle has finished AND at
 * least the floor has elapsed since listen.
 *
 * WHY, measured on the #81 deploy (Oct 7 03:20 UTC). The warm-up fired 12s after
 * listen, which landed it on top of the first ingestion cycle. The main thread
 * then blocked 6.8s in `ingest:settlement` — 6.66s of it in
 * `settlement:read-nullgame` — while the worker was doing its own cold reads of
 * the same 5GB file. That step did not block in the #80 boot, which had no
 * warm-up. The worker keeps the BUILD off the event loop; it does not give the
 * process a second disk, and 6.8s is over Render's 5s health-check budget.
 *
 * BOTH CONDITIONS, not either. The floor alone would still race a slow cycle;
 * the gate alone would fire the instant a fast cycle finished, possibly while
 * roster-refresh (20s) or site-watch (150s) is still on the ladder.
 *
 * THE CAP IS NOT OPTIONAL. `whenInitialIngestionSettled()` never resolves if the
 * scheduler was never started (vitest, INGESTION off), and a warm-up that waited
 * forever would silently stop existing. After the cap it warms anyway and says
 * so — a warm-up overlapping ingestion is a worse boot, not a dead one.
 *
 * Tunable without a deploy, like the rest of the boot ladder:
 * SITUATIONS_WARMUP_DELAY_MS (floor, 120s) and SITUATIONS_WARMUP_MAX_WAIT_MS
 * (cap, 600s).
 */
export async function awaitWarmupWindow(
  after: Promise<unknown> | undefined,
  since: number = Date.now(),
): Promise<{ waitedMs: number; gate: WarmupGate }> {
  const floor = warmupFloorMs();
  let gate: WarmupGate = "none";
  if (after) {
    const cap = warmupMaxWaitMs();
    gate = await Promise.race([
      after.then(() => "settled" as const, () => "settled" as const),
      sleep(cap).then(() => "timeout" as const),
    ]);
  }
  const remaining = floor - (Date.now() - since);
  if (remaining > 0) await sleep(remaining);
  return { waitedMs: Date.now() - since, gate };
}

/**
 * Schedule the warm-up for after listen. SITUATIONS_WARMUP=0 disables it.
 *
 * `after` is the boot ingestion cycle (index.ts passes
 * `whenInitialIngestionSettled()`); the warm-up does not start until it has
 * finished. Passed in rather than imported so this module does not pull the
 * ingestion graph in behind it.
 *
 * Without a worker (dev, vitest) the warm-up would build in-thread and block, so
 * it is skipped there: a warm-up is an optimisation, and an optimisation that
 * blocks the loop for a minute at boot is not one.
 *
 * Returns a promise that settles when the warm-up has finished, for tests and
 * for anything that wants to know. Callers at boot ignore it.
 */
export function scheduleSituationsWarmup(
  after?: Promise<unknown>,
): Promise<void> {
  // One line at boot saying where snapshots live, so "did the restart serve a
  // snapshot?" can be answered from the log (X-Situations-Cache: snapshot).
  const snapshotDir = resolveSituationsSnapshotDir();
  console.log(`[situations-cache] disk snapshot: ${snapshotDir ?? "off (set PIPELINE_DATA_DIR, DATA_DIR or SITUATIONS_SNAPSHOT_DIR)"}`);
  const listenedAt = Date.now();
  // Snapshot writes open with the warm-up window, whether or not a warm-up runs
  // (see snapshotWritesOpen). Opened before the warm-up builds, so they save.
  const windowOpen = awaitWarmupWindow(after, listenedAt).then((w) => {
    openSituationsSnapshotWrites();
    return w;
  });
  if (process.env.SITUATIONS_WARMUP === "0") return Promise.resolve();
  if (!situationsWorkerAvailable()) {
    console.log("[situations-cache] warm-up skipped: no worker, and warming in-thread would block the loop");
    return Promise.resolve();
  }
  return (async () => {
    const window = await windowOpen;
    console.log(
      `[situations-cache] warm-up starting ${window.waitedMs}ms after listen ` +
      `(ingestion-initial: ${window.gate}, floor ${warmupFloorMs()}ms, cap ${warmupMaxWaitMs()}ms, ` +
      `build budget ${warmupBuildTimeoutMs()}ms)`,
    );
    const started = Date.now();
    try {
      const warmed = await warmSituationsCache();
      console.log(
        `[situations-cache] warm-up cached ${warmed}/${WARMUP_SHAPES.length} shapes in ${Date.now() - started}ms`,
      );
    } catch (e: any) {
      console.warn(`[situations-cache] warm-up failed: ${e?.message ?? e}`);
    }
  })();
}

/* ─── Test and ops surface ─────────────────────────────────────────────────── */

/** Drop every cached payload. Does not touch the worker. */
export function resetSituationsCache(): void {
  cache.clear();
  inFlight.clear();
  snapshotWrittenAt.clear();
  snapshotRead.clear();
  snapshotWritesOpen = false; // a new process starts with writes held
}

/** Stop the worker and forget it. Safe to call when there is none. */
export async function shutdownSituationsWorker(): Promise<void> {
  const dying = worker;
  worker = null;
  workerBoot = null;
  workerInFlight = null; // a deliberate shutdown is not a death to report

  workerFailures = 0;
  workerGaveUp = false;
  warnedNoWorker = false;
  failPending(new Error("situations worker shut down"));
  if (dying) await dying.terminate().catch(() => {});
}

/** For tests and the admin surface: what the cache currently holds. */
export function situationsCacheStats(): {
  entries: number;
  queuedBuilds: number;
  workerAvailable: boolean;
  workerPath: string | null;
} {
  return {
    entries: cache.size,
    queuedBuilds,
    workerAvailable: situationsWorkerAvailable(),
    workerPath: resolveSituationsWorkerPath(),
  };
}
