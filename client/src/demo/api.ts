/**
 * Demo data fetches. Plain fetch with its own tiny cache: the demo never uses
 * the live app's QueryClient, so nothing is shared with live pages. GET only.
 */
import { useEffect, useState } from "react";
import type { DemoHomeResponse } from "@shared/demo-snapshot";

export type { DemoHomeResponse, DemoHomeRow } from "@shared/demo-snapshot";

type State<T> = { status: "loading" } | { status: "ready"; data: T } | { status: "error"; code: number | null };

const cache = new Map<string, unknown>();

export function useDemoGet<T>(path: string): State<T> {
  const [state, setState] = useState<State<T>>(() =>
    cache.has(path) ? { status: "ready", data: cache.get(path) as T } : { status: "loading" },
  );
  useEffect(() => {
    if (cache.has(path)) return;
    let live = true;
    fetch(`/api/demo${path}`, { method: "GET", credentials: "omit", headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { code: res.status });
        const data = (await res.json()) as T;
        cache.set(path, data);
        if (live) setState({ status: "ready", data });
      })
      .catch((e) => { if (live) setState({ status: "error", code: e?.code ?? null }); });
    return () => { live = false; };
  }, [path]);
  return state;
}

export const useDemoHome = () => useDemoGet<DemoHomeResponse>("/home");

/** Test hook. */
export function __clearDemoCache(): void { cache.clear(); }
