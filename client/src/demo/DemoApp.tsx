/**
 * Replay demo app, mounted for /demo/* by main.tsx INSTEAD of the live App.
 * It uses none of the live providers (QueryClient, Auth, SignalGate, ProModal),
 * so it cannot share a cache with live pages and has no sign-in, checkout,
 * My Edge or admin surface. All data comes from GET /api/demo/*.
 */
import { Route, Router, Switch } from "wouter";
import { DemoNextStep, DemoShell } from "./DemoShell";
import DemoHome from "./DemoHome";
import "./demo.css";

export default function DemoApp() {
  return (
    <Router base="/demo">
      <DemoShell>
        <Switch>
          <Route path="/" component={DemoHome} />
          <Route component={DemoNextStep} />
        </Switch>
      </DemoShell>
    </Router>
  );
}
