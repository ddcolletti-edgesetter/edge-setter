import { parseProCheckoutEnabled } from "@shared/pro-checkout-flag";

/**
 * Whether Pro purchase calls-to-action are shown. See shared/pro-checkout-flag.ts.
 * Read on every call (not cached at module load) so tests can flip it with
 * vi.stubEnv("PRO_CHECKOUT_ENABLED", ...).
 */
export function proCheckoutEnabled(): boolean {
  return parseProCheckoutEnabled(import.meta.env.PRO_CHECKOUT_ENABLED);
}

/**
 * Where an existing subscriber's "Account" link goes. /pro is both the purchase
 * page and the subscriber panel; while checkout is off /pro redirects home, so
 * subscribers go to /billing (Manage Subscription) instead.
 */
export function proAccountHref(): string {
  return proCheckoutEnabled() ? "/pro" : "/billing";
}
