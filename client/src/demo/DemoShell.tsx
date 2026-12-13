import { useEffect, type CSSProperties, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useDemoHome } from "./api";
import { weekRange } from "./format";
import { WasThisClear } from "./components";
import { useDemoTeam } from "./team";
import { accentFor, accentTextFor } from "./teamTheme";

const NAV = [
  { href: "/", label: "Home" },
  { href: "/games", label: "Games" },
  { href: "/teams", label: "Teams" },
  { href: "/sources", label: "Sources" },
  { href: "/about", label: "About" },
];

/** On every demo page. Week and dates come from the snapshot, never typed in. */
export function ReplayBanner() {
  const home = useDemoHome();
  const text = home.status === "ready"
    ? `Replay: real NFL news from Week ${home.data.week} (${weekRange(home.data.windowStart, home.data.windowEnd)}). Not live.`
    : "Replay: real NFL news from a past week. Not live.";
  return <div className="demo-banner" role="note" data-testid="demo-banner">{text}</div>;
}

/** Adds <meta name="robots" content="noindex, nofollow"> while the demo is mounted. */
function useNoIndex() {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow, noarchive";
    meta.setAttribute("data-demo", "true");
    document.head.appendChild(meta);
    return () => { meta.remove(); };
  }, []);
}

/** The route pattern for analytics: ids are not sent, only the page kind. */
export function demoPageKind(location: string): string {
  const first = location.split("/").filter(Boolean)[0];
  if (!first) return "home";
  const isIndex = location.split("/").filter(Boolean).length === 1;
  return isIndex ? first : first.replace(/s$/, "");
}

export function DemoShell({ children }: { children: ReactNode }) {
  useNoIndex();
  const [location] = useLocation();
  const current = (href: string) => (href === "/" ? location === "/" || location === "" : location.startsWith(href));
  const { team } = useDemoTeam();
  const accent = { "--d-accent": accentFor(team), "--d-accent-text": accentTextFor(team) } as CSSProperties;
  return (
    <div className="demo-root" style={accent} data-team={team ?? "league"} data-testid="demo-root">
      <ReplayBanner />
      <header className="demo-header">
        <div className="demo-header-inner">
          <Link href="/" className="demo-brand">Edge<span>Setter</span></Link>
          <span className="demo-league">NFL</span>
          <nav className="demo-nav" aria-label="Demo">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} aria-current={current(n.href) ? "page" : undefined}>{n.label}</Link>
            ))}
          </nav>
        </div>
      </header>
      <main className="demo-main">
        {children}
        <WasThisClear page={demoPageKind(location)} />
      </main>
      <footer className="demo-footer">
        Replay of stored reports. Times are shown as they were stored, in Eastern time. No account, alerts or
        payments in the replay.
      </footer>
    </div>
  );
}

export function DemoUnavailable({ code }: { code: number | null }) {
  const text = code === 404
    ? "The replay demo is switched off on this server."
    : code === 503
      ? "The replay week has not been loaded on this server yet."
      : "The replay data could not be loaded. Try again in a moment.";
  return <p className="demo-note" role="status">{text}</p>;
}
