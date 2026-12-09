/**
 * P0-1 wording ban. No site or API string may claim we had a story first or
 * early, or by how much: "first reported", "before the wire", "scoop", "beat",
 * "N minutes before/ahead", "Early signal". Census 1/2 showed that cannot be
 * proved (most NFL injury situations are ESPN-only, and ESPN's received_at is
 * only an upper bound on ESPN's own publish time). Cards show "Posted <time>"
 * and "Spotted by ES <time>" side by side instead (lib/sourceTiming).
 *
 * Scans code (comments stripped) under client/src and server, tests excluded.
 * Sports usage of the words ("first pitch", "first-team reps", "early-season")
 * is not a timing claim and is not matched by these patterns.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOTS = ["client/src", "server"];
const SKIP_DIR = /(^|[\\/])(__tests__|node_modules|fixtures)([\\/]|$)/;
// The X source manifest's notes describe reporters for operators; the source
// list is out of scope for this change and is never rendered.
const SKIP_FILE = /(\.test\.tsx?$|x-source-manifest\.ts$)/;

const BANNED: RegExp[] = [
  /first[ -]reported/i,
  /reported (it )?first/i,
  /before the (public )?wire/i,
  /\bscoops?\b/i,
  /\bbeat (the wire|everyone|other outlets|the competition)/i,
  /(detected|flagged)[^"'`\n]*\bbefore\b/i,
  /\b\d+\s*(m|min|mins|minutes?|h|hrs?|hours?)\s+(before|ahead)\b/i,
  /minutes?\s*\}?\s*(before|ahead of)\b/i,
  /\bhere first\b/i,
  /\bfirst (seen|detected|detection|to report|signal)\b/i,
  /ahead of (broad|public|national|all others|the wire)/i,
  /\bearly (signal|read|detection|development|timing|evidence|window|watch|market)/i,
  /["'`]Early["'`]/,
];

function files(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIR.test(p)) out.push(...files(p));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !SKIP_FILE.test(entry.name)) {
      out.push(p);
    }
  }
  return out;
}

/** Code only: comments explaining a removal quote the removed copy. */
function codeOf(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^[^\n"'`]*\/\/.*$/gm, " ")
    // SQL comments inside query strings.
    .replace(/^\s*--.*$/gm, " ")
    // Regex literals that recognise old server wording are not copy.
    .replace(/^\s*\/[^\n]*\/[gimsuy]*,?\s*$/gm, " ");
}

describe("no lead / first / early claims in user-facing strings", () => {
  const all = ROOTS.flatMap((root) => files(path.join(process.cwd(), root)));

  it("scans a real tree", () => {
    expect(all.length).toBeGreaterThan(100);
  });

  it("finds none of the banned phrases", () => {
    const hits: string[] = [];
    for (const file of all) {
      const lines = codeOf(fs.readFileSync(file, "utf8")).split("\n");
      lines.forEach((line, i) => {
        for (const re of BANNED) {
          if (re.test(line)) hits.push(`${path.relative(process.cwd(), file)}:${i + 1}: ${line.trim().slice(0, 140)}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });
});
