import type { ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useDemoHome } from "./api";
import { weekRange } from "./format";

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

export function DemoShell({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const current = (href: string) => (href === "/" ? location === "/" || location === "" : location.startsWith(href));
  return (
    <div className="demo-root">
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
      <main className="demo-main">{children}</main>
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

/** Temporary: pages built in the next step (player, game, team, source, about). */
export function DemoNextStep() {
  return (
    <p className="demo-note" role="status" data-testid="demo-next-step">
      This page is part of the next build step. Use Home for now.
    </p>
  );
}
