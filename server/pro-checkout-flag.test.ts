/**
 * Server half of PRO_CHECKOUT_ENABLED: the checkout-session endpoint refuses
 * while the flag is off (default), before any Stripe call. Hiding buttons alone
 * is not enough. See shared/pro-checkout-flag.ts.
 */
import { readFileSync } from "fs";
import path from "path";
import type { AddressInfo } from "net";
import type { Server } from "http";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireProCheckoutEnabled } from "./routes";

const ORIGINAL = process.env.PRO_CHECKOUT_ENABLED;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.PRO_CHECKOUT_ENABLED;
  else process.env.PRO_CHECKOUT_ENABLED = ORIGINAL;
});

/** Mounts the real gate in front of a stand-in for the Stripe checkout handler. */
async function postCheckout(): Promise<{ status: number; body: any; handlerCalls: number }> {
  const handler = vi.fn((_req: express.Request, res: express.Response) => res.json({ url: "https://checkout.stripe.test/session" }));
  const app = express();
  app.use(express.json());
  app.post("/api/checkout", requireProCheckoutEnabled, handler);
  const server: Server = await new Promise(resolve => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "buyer@example.com" }),
    });
    return { status: res.status, body: await res.json(), handlerCalls: handler.mock.calls.length };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

describe("POST /api/checkout behind PRO_CHECKOUT_ENABLED", () => {
  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["false", "false"],
    ["0", "0"],
  ])("refuses with 404 and never reaches checkout when the flag is %s", async (_label, value) => {
    if (value === undefined) delete process.env.PRO_CHECKOUT_ENABLED;
    else process.env.PRO_CHECKOUT_ENABLED = value;

    const { status, body, handlerCalls } = await postCheckout();

    expect(status).toBe(404);
    expect(body).toEqual({ error: "Pro checkout is not available" });
    expect(handlerCalls).toBe(0);
  });

  it("passes through to checkout unchanged when the flag is true", async () => {
    process.env.PRO_CHECKOUT_ENABLED = "true";

    const { status, body, handlerCalls } = await postCheckout();

    expect(status).toBe(200);
    expect(body).toEqual({ url: "https://checkout.stripe.test/session" });
    expect(handlerCalls).toBe(1);
  });

  it("reads the flag per request, so flipping it needs no restart", async () => {
    process.env.PRO_CHECKOUT_ENABLED = "true";
    expect((await postCheckout()).status).toBe(200);
    process.env.PRO_CHECKOUT_ENABLED = "false";
    expect((await postCheckout()).status).toBe(404);
  });

  it("the real /api/checkout route is registered behind the gate", () => {
    // registerRoutes boots seeds and timers, so check the registration itself.
    const source = readFileSync(path.join(__dirname, "routes.ts"), "utf8");
    const registrations = source.match(/app\.post\("\/api\/checkout",[^\n]*/g) ?? [];
    expect(registrations).toHaveLength(1);
    expect(registrations[0]).toMatch(/^app\.post\("\/api\/checkout", requireProCheckoutEnabled, async/);
  });
});
