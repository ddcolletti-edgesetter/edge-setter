/**
 * Replay demo: "Pick your team" theme.
 *
 * The page stays dark (#050505). A picked team only changes the accent: top
 * bar, headings, the league pill and picker borders, active states, the hero
 * underline, focus rings. Status chips (Official, N sources, Reported) keep
 * their own meaning colors and never take the team color.
 *
 * The pick lives in localStorage only (no cookie, no account). Every storage
 * call is wrapped: private mode or a full quota just means "no pick".
 */
import { NFL_TEAM_NAMES } from "@shared/demo-snapshot";

export const DEMO_BG = "#050505";
/** The demo's own accent with no team picked. */
export const DEFAULT_ACCENT = "#F5B841";
export const MIN_CONTRAST = 4.5;
export const TEAM_STORAGE_KEY = "edgesetter.demo.team";

export interface TeamBrand { primary: string; secondary: string }

/**
 * Official primary / secondary brand colors, keyed by the demo's team codes
 * (shared/demo-snapshot.ts NFL_TEAM_NAMES). Values marked UNSURE need a check
 * against the club's current brand guide.
 */
export const DEMO_TEAM_COLORS: Record<string, TeamBrand> = {
  ARI: { primary: "#97233F", secondary: "#FFB612" },
  ATL: { primary: "#A71930", secondary: "#A5ACAF" }, // UNSURE: secondary — black (#000000) and silver are both official; silver chosen
  BAL: { primary: "#241773", secondary: "#9E7C0C" },
  BUF: { primary: "#00338D", secondary: "#C60C30" },
  CAR: { primary: "#0085CA", secondary: "#A5ACAF" }, // UNSURE: secondary — black (#101820) and silver are both official; silver chosen
  CHI: { primary: "#0B162A", secondary: "#C83803" },
  CIN: { primary: "#FB4F14", secondary: "#000000" },
  CLE: { primary: "#311D00", secondary: "#FF3C00" },
  DAL: { primary: "#003594", secondary: "#869397" }, // UNSURE: Cowboys list two blues (#003594 royal, #041E42 navy) and several silvers
  DEN: { primary: "#FB4F14", secondary: "#002244" },
  DET: { primary: "#0076B6", secondary: "#B0B7BC" },
  GB: { primary: "#203731", secondary: "#FFB612" },
  HOU: { primary: "#03202F", secondary: "#A71930" },
  IND: { primary: "#002C5F", secondary: "#A2AAAD" },
  JAX: { primary: "#006778", secondary: "#D7A22A" }, // UNSURE: teal hex varies by source (#006778 / #00677F)
  KC: { primary: "#E31837", secondary: "#FFB81C" },
  LAC: { primary: "#0080C6", secondary: "#FFC20E" },
  LAR: { primary: "#003594", secondary: "#FFA300" }, // UNSURE: secondary — "sol" #FFA300 vs yellow #FFD100
  LV: { primary: "#000000", secondary: "#A5ACAF" },
  MIA: { primary: "#008E97", secondary: "#FC4C02" },
  MIN: { primary: "#4F2683", secondary: "#FFC62F" },
  NE: { primary: "#002244", secondary: "#C60C30" },
  NO: { primary: "#D3BC8D", secondary: "#101820" },
  NYG: { primary: "#0B2265", secondary: "#A71930" },
  NYJ: { primary: "#125740", secondary: "#FFFFFF" }, // UNSURE: secondary is white; the Jets list no second hue
  PHI: { primary: "#004C54", secondary: "#A5ACAF" },
  PIT: { primary: "#101820", secondary: "#FFB612" },
  SEA: { primary: "#002244", secondary: "#69BE28" },
  SF: { primary: "#AA0000", secondary: "#B3995D" },
  TB: { primary: "#D50A0A", secondary: "#34302B" }, // UNSURE: secondary — pewter #34302B vs bay orange #FF7900 (2020 set)
  TEN: { primary: "#0C2340", secondary: "#4B92DB" },
  WSH: { primary: "#5A1414", secondary: "#FFB612" }, // UNSURE: Commanders burgundy/gold hexes from the 2022 rebrand; check guide
};

/* ── contrast (WCAG 2.x) ────────────────────────────────────────────────── */

function rgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}
const toHex = (c: [number, number, number]) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase()}`;

export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Mix toward white in 2% steps until the color reaches MIN_CONTRAST on the dark base. */
function lightenUntilReadable(hex: string): string {
  const c = rgb(hex);
  for (let t = 0; t <= 1; t += 0.02) {
    const mixed = toHex(c.map((v) => v + (255 - v) * t) as [number, number, number]);
    if (contrast(mixed, DEMO_BG) >= MIN_CONTRAST) return mixed;
  }
  return "#FFFFFF";
}

/**
 * The accent for a team on the dark base: the primary if it reaches 4.5:1,
 * else the secondary if it does, else the brighter of the two lightened until
 * it does.
 */
export function teamAccent(brand: TeamBrand): { color: string; from: "primary" | "secondary" | "lightened" } {
  if (contrast(brand.primary, DEMO_BG) >= MIN_CONTRAST) return { color: brand.primary.toUpperCase(), from: "primary" };
  if (contrast(brand.secondary, DEMO_BG) >= MIN_CONTRAST) return { color: brand.secondary.toUpperCase(), from: "secondary" };
  const brighter = luminance(brand.primary) >= luminance(brand.secondary) ? brand.primary : brand.secondary;
  return { color: lightenUntilReadable(brighter), from: "lightened" };
}

/** Accent for a team code, or the default gold for none / an unknown code. */
export function accentFor(code: string | null): string {
  const brand = code ? DEMO_TEAM_COLORS[code] : undefined;
  return brand ? teamAccent(brand).color : DEFAULT_ACCENT;
}

/* ── the pick ───────────────────────────────────────────────────────────── */

export const isTeamCode = (v: unknown): v is string => typeof v === "string" && Object.prototype.hasOwnProperty.call(NFL_TEAM_NAMES, v);

export function readTeamPick(): string | null {
  try {
    const v = window.localStorage.getItem(TEAM_STORAGE_KEY);
    return isTeamCode(v) ? v : null;
  } catch {
    return null;
  }
}

export function writeTeamPick(code: string | null): void {
  try {
    if (code) window.localStorage.setItem(TEAM_STORAGE_KEY, code);
    else window.localStorage.removeItem(TEAM_STORAGE_KEY);
  } catch {
    /* storage unavailable: the pick lasts for this page view only */
  }
}

/** All 32 teams by plain name, A→Z. */
export const TEAMS_BY_NAME: Array<{ code: string; name: string }> = Object.entries(NFL_TEAM_NAMES)
  .map(([code, name]) => ({ code, name }))
  .sort((a, b) => a.name.localeCompare(b.name));
