// Gives each vitest run its own temp folder and deletes it when the run ends.
//
// About 40 server tests create a temp SQLite folder with fs.mkdtempSync
// (es-boot-lag-*, es-leaderboard-*, ...) and never remove it. On a dev machine
// that grew to ~16 GB in the system temp folder. Instead of adding cleanup to
// every file, this points TEMP/TMP/TMPDIR at a per-run folder before the test
// workers start (forked workers inherit the environment), so every
// os.tmpdir() call in a test lands inside it. Teardown runs after all workers
// have exited, so no test still holds a database file open (Windows refuses to
// delete open files).
//
// Only this run's folder is deleted, so a second test run going at the same
// time (another worktree) is never affected. A run that is killed before
// teardown leaves its folder behind; the next run sweeps such folders once
// they are a day old.
import fs from "fs";
import os from "os";
import path from "path";

const PREFIX = "es-vitest-run-";
const STALE_MS = 24 * 60 * 60 * 1000;

export default function setup() {
  const systemTmp = os.tmpdir();

  for (const name of safeReaddir(systemTmp)) {
    if (!name.startsWith(PREFIX)) continue;
    const full = path.join(systemTmp, name);
    try {
      if (Date.now() - fs.statSync(full).mtimeMs > STALE_MS) {
        fs.rmSync(full, { recursive: true, force: true });
      }
    } catch {
      /* in use or already gone */
    }
  }

  const runDir = fs.mkdtempSync(path.join(systemTmp, PREFIX));
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  process.env.TEMP = runDir;
  process.env.TMP = runDir;
  process.env.TMPDIR = runDir;

  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      fs.rmSync(runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      console.warn(`[vitest] could not remove temp folder ${runDir}: ${(err as Error).message}`);
    }
  };
}

function safeReaddir(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}
