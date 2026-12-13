import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";

function normalizeLegacyHashRoute() {
  const { hash, search } = window.location;
  if (!hash.startsWith("#/")) return;

  const hashRoute = hash.slice(1);
  const [hashPathAndSearch, fragment] = hashRoute.split("#");
  const hasHashSearch = hashPathAndSearch.includes("?");
  const mergedSearch = search
    ? hasHashSearch
      ? `&${search.slice(1)}`
      : search
    : "";
  const nextUrl = `${hashPathAndSearch}${mergedSearch}${fragment ? `#${fragment}` : ""}`;
  window.history.replaceState({}, "", nextUrl);
}

normalizeLegacyHashRoute();

const root = createRoot(document.getElementById("root")!);

// The replay demo is a separate app: none of the live providers, caches or
// write paths are mounted under /demo.
if (/^\/demo(\/|$)/.test(window.location.pathname)) {
  import("./demo/DemoApp").then(({ default: DemoApp }) => root.render(<DemoApp />));
} else {
  root.render(<App />);
}
