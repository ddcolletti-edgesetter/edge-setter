/**
 * Edge Setter — move CFB games still on legacy (mascot-slice) ids to the codes
 * #152 writes now. The rules, and what is moved, skipped and left, are in
 * server/pipeline/cfb-id-backfill.ts.
 *
 * Safety:
 *   - Dry run by default: pipeline.db (and edge_setter.db, counted only) are
 *     opened read-only. store / getPipelineDb are NOT imported (store opens
 *     edge_setter.db read-write on import).
 *   - Collisions, duplicates and situation-pinned games are SKIPPED and listed,
 *     never merged.
 *   - --apply first runs VACUUM INTO --backup (default
 *     /var/data/backups/pre-cfb-backfill-<UTC stamp>.db) and refuses to go on
 *     if the backup fails, already exists, fails quick_check, or holds a row
 *     count outside the live counts taken just before and just after the copy
 *     for any table apply updates, games included (sizes are printed, not
 *     compared). A refused backup file is deleted; a file that was already
 *     there is never touched. The per-table
 *     counts run next, outside the lock. Then ONE immediate transaction
 *     re-plans under the write lock (refusing if the plan changed since the
 *     count) and applies every change; any error rolls all of it back. The
 *     restore command is printed at the end.
 *
 * Usage (on the box that holds pipeline.db, from the repo root):
 *   npx tsx script/backfill-cfb-ids.ts                       # dry run
 *   node dist/backfill-cfb-ids.cjs                           # same, on Render (no tsx)
 *   options: --db <pipeline.db>  --storage-db <edge_setter.db>  --backup <path>
 *            --hand-map-source <the-odds-api.ts>  --json  --apply
 */

import fs from "fs";
import path from "path";
import {
  defaultBackupPath,
  formatCfbIdReport,
  handMapFromSource,
  runCfbIdBackfill,
} from "../server/pipeline/cfb-id-backfill";

const args = process.argv.slice(2);
const WITH_VALUE = new Set(["--db", "--storage-db", "--backup", "--hand-map-source"]);
const FLAGS = new Set(["--apply", "--dry-run", "--json"]);
for (let i = 0; i < args.length; i++) {
  if (WITH_VALUE.has(args[i])) { if (args[i + 1] === undefined) { console.error(`${args[i]} needs a value`); process.exit(2); } i++; continue; }
  if (!FLAGS.has(args[i])) { console.error(`unknown argument: ${args[i]}`); process.exit(2); }
}
const valueOf = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const apply = args.includes("--apply");
if (apply && args.includes("--dry-run")) { console.error("--apply and --dry-run together"); process.exit(2); }

const dirs = [process.env.PIPELINE_DATA_DIR, process.env.DATA_DIR].filter((dir): dir is string => Boolean(dir));
const dbPath = valueOf("--db") ?? dirs.map((dir) => path.join(dir, "pipeline.db")).find((file) => fs.existsSync(file));
if (!dbPath || !fs.existsSync(dbPath)) { console.error("pipeline.db not found. Pass --db <path>, or set PIPELINE_DATA_DIR."); process.exit(2); }
const storageDbPath = valueOf("--storage-db")
  ?? [process.env.DATA_DIR, path.dirname(path.resolve(dbPath))].filter((dir): dir is string => Boolean(dir))
    .map((dir) => path.join(dir, "edge_setter.db")).find((file) => fs.existsSync(file)) ?? null;
const handMapSource = valueOf("--hand-map-source") ?? path.resolve("server/pipeline/adapters/the-odds-api.ts");
if (!fs.existsSync(handMapSource)) { console.error(`${handMapSource} not found: run from the repo root or pass --hand-map-source`); process.exit(2); }

try {
  const result = runCfbIdBackfill({
    dbPath,
    storageDbPath,
    handMap: handMapFromSource(fs.readFileSync(handMapSource, "utf8")),
    apply,
    backupPath: valueOf("--backup") ?? defaultBackupPath(),
  });
  console.log(args.includes("--json") ? JSON.stringify(result, null, 2) : formatCfbIdReport(result));
  if (!apply) console.log("\n(dry run: nothing written)");
} catch (err) {
  console.error(`[cfb-id-backfill] ${apply ? "NOT APPLIED (rolled back or refused)" : "failed"}: ${(err as Error).message}`);
  process.exit(1);
}
