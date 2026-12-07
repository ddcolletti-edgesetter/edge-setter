/**
 * PRO_CHECKOUT_ENABLED — one flag for every Pro purchase path.
 *
 * Default OFF: unset, empty, or anything other than "true"/"1" means checkout is
 * closed. While off, the client hides every "Get Pro" call-to-action, /pro sends
 * visitors home, and POST /api/checkout refuses with 404 before Stripe is touched.
 * Sign In, the billing portal and the webhook are untouched, so existing
 * subscribers keep working. Setting the flag to "true" restores today's behavior.
 *
 * The server reads process.env.PRO_CHECKOUT_ENABLED per request. The client reads
 * the same variable through import.meta.env (vite.config.ts envPrefix), which is
 * baked in at build time: change it on Render with a rebuild, not just a restart.
 */
export function parseProCheckoutEnabled(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const v = value.trim().toLowerCase();
  return v === "true" || v === "1";
}
