/**
 * Demo analytics. Every demo event carries demo=true, so replay traffic is
 * never mixed with live traffic in Plausible. Pageviews on /demo get the same
 * property from the customProperties function in client/index.html.
 */
import { track } from "@/lib/analytics";

export function demoTrack(event: string, props: Record<string, string> = {}): void {
  track(event, { ...props, demo: "true" });
}
