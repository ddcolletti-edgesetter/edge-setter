/**
 * Replay demo app, mounted for /demo/* by main.tsx INSTEAD of the live App.
 * It uses none of the live providers (QueryClient, Auth, SignalGate, ProModal),
 * so it cannot share a cache with live pages and has no sign-in, checkout,
 * My Edge or admin surface. All data comes from GET /api/demo/*.
 */
import { Link, Route, Router, Switch } from "wouter";
import { DemoShell } from "./DemoShell";
import { DemoTeamProvider } from "./team";
import DemoHome from "./DemoHome";
import {
  DemoAboutPage, DemoGamePage, DemoGamesPage, DemoPlayerPage, DemoSourcePage, DemoSourcesPage, DemoTeamPage, DemoTeamsPage,
} from "./pages";
import "./demo.css";

function NotFound() {
  return (
    <p className="demo-note" role="status">
      There is no such page in the replay. <Link href="/" className="demo-inline-link">Back to Home</Link>
    </p>
  );
}

export default function DemoApp() {
  return (
    <Router base="/demo">
      <DemoTeamProvider>
      <DemoShell>
        <Switch>
          <Route path="/" component={DemoHome} />
          <Route path="/games" component={DemoGamesPage} />
          <Route path="/games/:id" component={DemoGamePage} />
          <Route path="/teams" component={DemoTeamsPage} />
          <Route path="/teams/:code" component={DemoTeamPage} />
          <Route path="/players/:id" component={DemoPlayerPage} />
          <Route path="/sources" component={DemoSourcesPage} />
          <Route path="/sources/:id" component={DemoSourcePage} />
          <Route path="/about" component={DemoAboutPage} />
          <Route component={NotFound} />
        </Switch>
      </DemoShell>
      </DemoTeamProvider>
    </Router>
  );
}
