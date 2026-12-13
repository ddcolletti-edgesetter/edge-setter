/** Display helpers for the replay demo. Eastern time, because it is the NFL's clock. */

const TZ = "America/New_York";

const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" });
const timeFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
const dateFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric" });
const ymdFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const yearFmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric" });

const parse = (iso: string): Date | null => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t) : null;
};

/** "Sat 10:02 AM ET". The stored instant, shown in Eastern time; never shifted. */
export function dayTime(iso: string): string {
  const d = parse(iso);
  return d ? `${dayFmt.format(d)} ${timeFmt.format(d)} ET` : "time unknown";
}

/** "10:05 AM ET" when on the same ET day as `sameDayAs`, else dayTime. */
export function timeAfter(iso: string, sameDayAs: string | null): string {
  const d = parse(iso);
  const other = sameDayAs ? parse(sameDayAs) : null;
  if (!d) return "time unknown";
  if (other && ymdFmt.format(d) === ymdFmt.format(other)) return `${timeFmt.format(d)} ET`;
  return dayTime(iso);
}

/**
 * "Oct 20–26, 2026" for a replay week [start, end). The window ends Tuesday
 * 06:00 ET, so the last day shown is the Monday before it (end − 7h).
 */
export function weekRange(startIso: string, endIso: string): string {
  const s = parse(startIso);
  const e = parse(endIso);
  if (!s || !e) return "";
  const last = new Date(e.getTime() - 7 * 60 * 60 * 1000);
  const sd = dateFmt.format(s);
  const ld = dateFmt.format(last);
  const sameMonth = sd.split(" ")[0] === ld.split(" ")[0];
  return `${sd}–${sameMonth ? ld.split(" ")[1] : ld}, ${yearFmt.format(last)}`;
}

/** "Sun, Oct 25, 11:00 AM ET" */
export function clockLabel(iso: string): string {
  const d = parse(iso);
  return d ? `${dayFmt.format(d)}, ${dateFmt.format(d)}, ${timeFmt.format(d)} ET` : "";
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
