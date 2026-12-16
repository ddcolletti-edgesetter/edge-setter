/**
 * Replay demo: "Pick your team" theme.
 *
 * The page stays dark (#050505). A picked team only changes the accent (never
 * white, silver or gray; see teamAccent): top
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

function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = rgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return toHex([(r + m) * 255, (g + m) * 255, (b + m) * 255]);
}

/**
 * Raise HSL lightness in 1% steps, hue and saturation kept, until the color
 * reaches MIN_CONTRAST on the dark base. (Mixing toward white would wash a
 * navy or a forest green out to gray.)
 */
function lightenUntilReadable(hex: string, against: string = DEMO_BG): string {
  const [h, s, l] = toHsl(hex);
  for (let L = l; L <= 1.0001; L += 0.01) {
    const c = fromHsl(h, s, Math.min(L, 1));
    if (contrast(c, against) >= MIN_CONTRAST) return c;
  }
  return "#FFFFFF";
}

/** HSL saturation, 0..1. */
export function saturation(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return 0;
  return (max - min) / (1 - Math.abs(2 * l - 1));
}

/** White, black, silver, gray: no hue worth calling a team color. */
export const NEUTRAL_MAX_SATURATION = 0.2;
export const isNeutral = (hex: string): boolean => saturation(hex) < NEUTRAL_MAX_SATURATION;

export type AccentSource = "primary" | "secondary" | "lightened" | "default";

/**
 * The accent for a team on the dark base. Never white, silver or gray.
 *   1. the primary, if it has a hue and reaches 4.5:1 on #050505
 *   2. else the secondary, if it has a hue and reaches 4.5:1
 *   3. else the primary lightened until it reaches 4.5:1 (the secondary if
 *      the primary has no hue; the brighter of the two when both have one and
 *      neither passes, as before)
 *   4. no hue in either color (Raiders: black and silver): the demo's default gold
 */
export function teamAccent(brand: TeamBrand): { color: string; from: AccentSource } {
  const passes = (c: string) => !isNeutral(c) && contrast(c, DEMO_BG) >= MIN_CONTRAST;
  if (passes(brand.primary)) return { color: brand.primary.toUpperCase(), from: "primary" };
  if (passes(brand.secondary)) return { color: brand.secondary.toUpperCase(), from: "secondary" };
  const hued = [brand.primary, brand.secondary].filter((c) => !isNeutral(c));
  if (hued.length === 0) return { color: DEFAULT_ACCENT, from: "default" };
  const neutralPasses = [brand.primary, brand.secondary].some((c) => isNeutral(c) && contrast(c, DEMO_BG) >= MIN_CONTRAST);
  const base = hued.length === 1 || neutralPasses
    ? hued[0] // only a neutral passed (or only one color has a hue): lighten the hued one, the primary when it has a hue
    : hued.reduce((a, c) => (luminance(c) > luminance(a) ? c : a));
  return { color: lightenUntilReadable(base), from: "lightened" };
}

/** The lightest surface accent-colored text sits on (a card row on hover). */
export const DEMO_SURFACE_MAX = "#17181B";

/**
 * The accent as text on cards: the accent, lightened (hue and saturation kept)
 * until it reaches 4.5:1 on DEMO_SURFACE_MAX too. Borders and underlines keep
 * accentFor; only text uses this.
 */
export function accentTextFor(code: string | null): string {
  const accent = accentFor(code);
  return contrast(accent, DEMO_SURFACE_MAX) >= MIN_CONTRAST ? accent : lightenUntilReadable(accent, DEMO_SURFACE_MAX);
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

/* ── story-card panel ──────────────────────────────────────────────────── */

/** Panel for a team code not in DEMO_TEAM_COLORS: a plain dark surface. */
export const PANEL_FALLBACK = { background: "#17181B", ink: "#F3F4F6", stripe: "#3A3D44" };

/** Text colors tried on a panel, in order: white, near-black, then black. */
export const PANEL_INKS = ["#FFFFFF", "#111111", "#000000"] as const;

/**
 * The story card's team panel, in place of a photo. The fill is the team's
 * exact primary from DEMO_TEAM_COLORS: never lightened, darkened or tinted
 * (the lightened accent from teamAccent is for text and lines on the dark page
 * only). Text: white if it reaches 4.5:1 on that fill, else near-black
 * (#111111), else black. Every 2026 primary passes with one of the three; if
 * none did, the fill would still be kept and the ink with the most contrast
 * used (see panelInkFails). Stripe: the secondary. No logos, photos or helmets.
 */
export function teamPanelColors(code: string | null): { background: string; ink: string; stripe: string } {
  const brand = code ? DEMO_TEAM_COLORS[code] : undefined;
  if (!brand) return PANEL_FALLBACK;
  const background = brand.primary.toUpperCase();
  const ink = PANEL_INKS.find((c) => contrast(background, c) >= MIN_CONTRAST)
    ?? [...PANEL_INKS].sort((a, b) => contrast(background, b) - contrast(background, a))[0];
  return { background, ink, stripe: brand.secondary.toUpperCase() };
}

/** Teams whose exact primary reaches 4.5:1 with none of PANEL_INKS (empty for the current table). */
export function panelInkFails(): string[] {
  return Object.keys(DEMO_TEAM_COLORS).filter((code) => {
    const { background, ink } = teamPanelColors(code);
    return contrast(background, ink) < MIN_CONTRAST;
  });
}
