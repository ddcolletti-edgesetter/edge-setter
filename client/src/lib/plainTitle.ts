/**
 * Plain story titles at display time, for titles already stored in the old
 * shapes. The server now titles new situations "<player> <type>" or
 * "<TEAM>: <plain event>" (situations-api buildSituationTitle), but stored
 * signal headlines and older payloads still carry:
 *
 *   "LAC operator note"                 the engine's type as a title
 *   "Player (LAC) — coaching firing"    the processor's placeholder subject
 *   "Team (LAC) — eligibility ruling"
 *
 * Both become "<TEAM>: <plain event>" ("LAC: coaching firing"). The event is
 * read from the story's own detail line when it has the "<subject> — <event>"
 * shape, else "team news". A title with a real name is returned unchanged.
 */

const PLACEHOLDER_SUBJECT = "(?:Player|Team|Unknown)";
const PLACEHOLDER_TITLE = new RegExp(`^\\s*${PLACEHOLDER_SUBJECT}\\s*\\(\\s*([A-Z]{2,4})\\s*\\)\\s*[—–-]\\s*(.+?)\\s*$`);
const BARE_PLACEHOLDER = new RegExp(`^\\s*${PLACEHOLDER_SUBJECT}\\s*\\(\\s*([A-Z]{2,4})\\s*\\)\\s*$`);
const OPERATOR_NOTE_TITLE = /^\s*(.*?)\s*operator note\s*$/i;
const TEAM_DASH_TITLE = /^\s*([A-Z]{2,4})\s+[—–-]\s+(.{3,80}?)\s*$/;
export const TEAM_NEWS = "team news";

/** "coaching firing" out of "LAC — coaching firing" / "Player (LAC) — coaching firing". */
export function plainEventOf(headline?: string | null): string | undefined {
  if (!headline) return undefined;
  const m = headline.match(/^[^—–]{1,80}?\s[—–-]\s(.{3,80})$/);
  const event = m?.[1]?.trim().replace(/[.\s]+$/, "");
  return event || undefined;
}

/** Whether a name is the processor's placeholder rather than a person. */
export function isPlaceholderName(name?: string | null): boolean {
  return new RegExp(`^\\s*${PLACEHOLDER_SUBJECT}\\s*$`, "i").test(name ?? "");
}

/**
 * The plain title, with the event worded the way the story's own detail line
 * words it when that is the more specific of the two. The title and the line
 * under it must not disagree: "DAL: coaching change" over "DAL: coaching
 * firing" read as two stories (the server titles a team story from its
 * founding evidence, the line is the latest). See {@link moreSpecificEvent}.
 */
export function plainStoryTitle(title: string, detail?: string | null): string {
  const base = basePlainTitle(title, detail);
  if (!detail) return base;
  const head = splitEvent(base);
  const line = splitEvent(basePlainTitle(detail));
  if (!head?.subject || !line) return base;
  // A line about another subject is not this title's detail.
  if (line.subject && line.subject.toLowerCase() !== head.subject.toLowerCase()) return base;
  const event = moreSpecificEvent(head.event, line.event);
  return event && event !== head.event ? `${head.subject}: ${event}` : base;
}

/*
 * An event worded generically: "coaching change", "roster move", "lineup
 * update", "team news". A line with the same first word and a specific tail
 * ("coaching firing") is the same event, said more exactly.
 */
const GENERIC_EVENT = /\s(?:change|move|update|news)$/i;

/** "DAL: coaching firing" / "DAL — coaching firing" / "Player (DAL) — x" → subject + event. */
function splitEvent(text: string): { subject?: string; event: string } | undefined {
  const colon = text.match(/^\s*([^:—–]{1,60}?):\s+(.{3,120}?)\s*$/);
  if (colon) return { subject: colon[1].trim(), event: colon[2].replace(/[.\s]+$/, "") };
  const dash = text.match(/^\s*([^—–]{1,80}?)\s[—–-]\s(.{3,120}?)\s*$/);
  if (dash) return { subject: isPlaceholderName(dash[1].replace(/\(.*\)/, "")) ? undefined : dash[1].trim(), event: dash[2].replace(/[.\s]+$/, "") };
  return undefined;
}

const headWord = (event: string) => event.toLowerCase().split(/[\s:]+/)[0];

/**
 * Of two wordings of one event, the more specific one; undefined when they are
 * not the same event (different first word, or two specific wordings that
 * differ: "coaching firing" vs "coaching hire" is a disagreement, not detail).
 */
export function moreSpecificEvent(a: string, b: string): string | undefined {
  if (a.toLowerCase() === b.toLowerCase()) return a;
  if (headWord(a) !== headWord(b)) return undefined;
  const genericA = GENERIC_EVENT.test(a);
  const genericB = GENERIC_EVENT.test(b);
  if (genericA && !genericB) return b;
  if (genericB && !genericA) return a;
  // "injury" / "injury report": one extends the other, same event; keep the first.
  if (b.toLowerCase().startsWith(a.toLowerCase()) || a.toLowerCase().startsWith(b.toLowerCase())) return a;
  return undefined;
}

/**
 * Whether a line under a title only restates the title's event (in the same
 * or a vaguer wording), so printing it says nothing new. Compared on the event
 * only: "Player — injury report" under "NE: injury" is the same event with the
 * processor's placeholder subject.
 */
export function lineRepeatsTitle(title: string, line?: string | null): boolean {
  if (!line) return true;
  const plainLineText = basePlainTitle(line);
  if (plainLineText.toLowerCase() === title.toLowerCase()) return true;
  const head = splitEvent(title);
  const detail = splitEvent(plainLineText);
  if (!head || !detail) return false;
  if (detail.subject && head.subject && detail.subject.toLowerCase() !== head.subject.toLowerCase()) return false;
  const event = moreSpecificEvent(head.event, detail.event);
  return event !== undefined && event.toLowerCase() === head.event.toLowerCase();
}

function basePlainTitle(title: string, detail?: string | null): string {
  const placeholder = title.match(PLACEHOLDER_TITLE);
  if (placeholder) return `${placeholder[1]}: ${placeholder[2]}`;
  const bare = title.match(BARE_PLACEHOLDER);
  if (bare) return `${bare[1]}: ${plainEventOf(detail) ?? TEAM_NEWS}`;
  // "LAC — coaching firing": a team token, a dash, the event.
  const teamDash = title.match(TEAM_DASH_TITLE);
  if (teamDash) return `${teamDash[1]}: ${teamDash[2]}`;
  const note = title.match(OPERATOR_NOTE_TITLE);
  if (note) {
    const subject = note[1].replace(/[:\s]+$/, "").trim();
    const event = plainEventOf(detail) ?? TEAM_NEWS;
    return subject ? `${subject}: ${event}` : event.charAt(0).toUpperCase() + event.slice(1);
  }
  return title;
}
