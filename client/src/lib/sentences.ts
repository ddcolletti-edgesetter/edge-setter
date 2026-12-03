/**
 * Split prose into sentences without cutting inside a name.
 *
 * The splitters this replaces used `split(/(?<=[.!?])\s+/)` (or worse,
 * `split(/[.!?]/)`), so "T.J. Bass is a confirmed scratch — direct market impact
 * expected." became "T.J." and "Bass is a confirmed scratch …". The board then
 * dropped the second piece as a template sentence and printed "T.J." as the
 * NFL card's "Why it matters".
 *
 * A boundary is [.!?] followed by whitespace and an uppercase letter (or an
 * opening quote/bracket before one). A PERIOD is not a boundary when the token
 * it ends is a single capital letter (an initial: the "J" of "T.J.", the "A" of
 * "A. Brown") or a known abbreviation ("Jr.", "St.", "vs."). The cost is that a
 * sentence really ending in an initial ("… traded to the U.S. Then …") stays
 * joined to the next one, which only ever makes a piece longer, never cuts a
 * name.
 */

/** Lower-cased, without the period. Titles, suffixes and the common sports ones. */
const ABBREVIATIONS = new Set([
  "jr", "sr", "st", "mr", "mrs", "ms", "dr", "vs", "no", "nos", "lt", "gen", "col",
  "sgt", "capt", "mt", "ft", "inc", "co", "corp", "ltd", "jan", "feb", "mar", "apr",
  "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "approx", "est", "etc",
]);

function isBoundary(text: string, punctIndex: number): boolean {
  if (text[punctIndex] !== ".") return true;
  // The token the period ends: back to the previous whitespace, then the last
  // dot-separated part of it ("T.J" → "J", "U.S" → "S", "Jr" → "Jr").
  let start = punctIndex;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  const token = text.slice(start, punctIndex).replace(/^[("'“‘\[]+/, "");
  const last = token.split(".").pop() ?? "";
  if (/^[A-Z]$/.test(last)) return false;
  if (ABBREVIATIONS.has(token.toLowerCase())) return false;
  return true;
}

export function splitSentences(value?: string | null): string[] {
  const text = String(value ?? "");
  const out: string[] = [];
  const boundary = /[.!?]+["'”’)\]]*(?=\s+["'“‘(\[]*[A-Z])/g;
  let from = 0;
  for (let m = boundary.exec(text); m; m = boundary.exec(text)) {
    // The last punctuation mark of the run decides ("?!" ends; "J." may not).
    const punct = m.index + m[0].replace(/["'”’)\]]+$/, "").length - 1;
    if (!isBoundary(text, punct)) continue;
    const end = m.index + m[0].length;
    const piece = text.slice(from, end).trim();
    if (piece) out.push(piece);
    from = end;
  }
  const rest = text.slice(from).trim();
  if (rest) out.push(rest);
  return out;
}

/** The first sentence, or the whole value when it has only one. */
export function firstSentence(value?: string | null): string {
  return splitSentences(value)[0] ?? "";
}
