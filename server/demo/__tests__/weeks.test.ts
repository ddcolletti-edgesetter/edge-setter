// @vitest-environment node
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_DEMO_SNAPSHOT_PATH } from "../routes";
import { DEMO_WEEKS, demoSnapshotPathForWeek, refuseOtherWeek, resolveDemoWeekArgs } from "../weeks";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "demo-weeks-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("demo weeks", () => {
  it("Week 14: Sun Dec 13 11:00 AM ET clock, Tue 06:00 ET window", () => {
    expect(DEMO_WEEKS[14]).toEqual({ start: "2026-12-08T11:00:00Z", end: "2026-12-15T11:00:00Z", clock: "2026-12-13T16:00:00Z" });
    const et = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    expect(et.format(new Date(DEMO_WEEKS[14].clock))).toBe("Sun, Dec 13, 11:00 AM");
    expect(et.format(new Date(DEMO_WEEKS[14].start))).toBe("Tue, Dec 8, 6:00 AM");
    expect(et.format(new Date(DEMO_WEEKS[14].end))).toBe("Tue, Dec 15, 6:00 AM");
  });

  it("Week 7 keeps its original window and file; other weeks get their own file beside it", () => {
    expect(DEMO_WEEKS[7]).toEqual({ start: "2026-10-20T10:00:00Z", end: "2026-10-27T10:00:00Z", clock: "2026-10-25T15:00:00Z" });
    expect(DEFAULT_DEMO_SNAPSHOT_PATH).toBe("/var/data/demo/nfl-demo-snapshot.json");
    expect(demoSnapshotPathForWeek(7)).toBe(DEFAULT_DEMO_SNAPSHOT_PATH);
    expect(demoSnapshotPathForWeek(14)).toBe("/var/data/demo/nfl-demo-snapshot-week14.json");
  });

  it("--week=14 alone fills the window and clock and a Week 14 --out", () => {
    expect(resolveDemoWeekArgs(["/var/data/pipeline.db", "--week=14"])).toEqual({
      ok: true, dbPath: "/var/data/pipeline.db", week: 14, ...DEMO_WEEKS[14], out: "/var/data/demo/nfl-demo-snapshot-week14.json",
    });
  });

  it("flags win over the preset; an unknown week needs all three", () => {
    const r = resolveDemoWeekArgs(["db", "--week=14", "--clock=2026-12-14T01:00:00Z", "--out=/tmp/x.json"]);
    expect(r).toMatchObject({ ok: true, clock: "2026-12-14T01:00:00Z", start: DEMO_WEEKS[14].start, out: "/tmp/x.json" });
    expect(resolveDemoWeekArgs(["db", "--week=9"])).toMatchObject({ ok: false });
    expect(resolveDemoWeekArgs(["db", "--week=9", "--start=2026-11-03T11:00:00Z", "--end=2026-11-10T11:00:00Z", "--clock=2026-11-08T16:00:00Z"]))
      .toMatchObject({ ok: true, out: "/var/data/demo/nfl-demo-snapshot-week9.json" });
  });

  it("refuses missing db, bad week, bad times and a clock outside the window", () => {
    expect(resolveDemoWeekArgs(["--week=14"])).toMatchObject({ ok: false });
    expect(resolveDemoWeekArgs(["db"])).toMatchObject({ ok: false });
    expect(resolveDemoWeekArgs(["db", "--week=14", "--clock=soon"])).toMatchObject({ ok: false });
    expect(resolveDemoWeekArgs(["db", "--week=14", "--clock=2026-12-15T11:00:00Z"])).toMatchObject({ ok: false });
  });

  it("never writes over another week's snapshot; re-exporting the same week is allowed", () => {
    const wk7 = path.join(dir, "nfl-demo-snapshot.json");
    fs.writeFileSync(wk7, JSON.stringify({ version: 1, week: 7 }));
    expect(refuseOtherWeek(wk7, 14)).toMatch(/holds Week 7, not Week 14/);
    expect(refuseOtherWeek(wk7, 7)).toBeNull();
    expect(refuseOtherWeek(path.join(dir, "new.json"), 14)).toBeNull();
    const junk = path.join(dir, "junk.json");
    fs.writeFileSync(junk, "not json");
    expect(refuseOtherWeek(junk, 14)).toMatch(/not a demo snapshot/);
  });
});
