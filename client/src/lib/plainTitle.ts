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

export function plainStoryTitle(title: string, detail?: string | null): string {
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
