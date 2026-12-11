import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Daily Ops email line says "Email: sent" only when a send actually
 * happened. With no provider key (Resend cancelled) it says
 * "Email: not sent (no provider configured)".
 */

const agentLogs: string[] = [];
vi.mock("./storage", () => ({
  storage: new Proxy({}, {
    get: (_t, prop) => {
      if (prop === "logAgentAction") return (row: { decision_summary: string }) => { agentLogs.push(row.decision_summary); };
      if (prop === "getAllSignals" || prop === "getSignals") return () => [];
      return () => [];
    },
  }),
}));

// The X line reads x_usage_daily through the adapter; keep the test off pipeline.db.
vi.mock("./pipeline/adapters/x-twitter", () => ({
  getXUsageToday: () => ({ day: "2026-12-11", posts_read: 42, requests: 7, unit_price_usd: 0.005, est_cost_usd: 0.21 }),
}));

async function loadDailyOps() {
  vi.resetModules();
  return import("./daily-ops");
}

const ENV_KEYS = ["RESEND_API_KEY", "EMAIL_ALERTS_ENABLED", "ALERT_EMAIL"] as const;

describe("dailyOpsEmailStatus", () => {
  it("names the first reason nothing was sent; 'sent' only when it was", async () => {
    const { dailyOpsEmailStatus } = await loadDailyOps();
    const base = { requested: true, sent: false, alertsEnabled: true, recipientCount: 1, providerConfigured: true };
    expect(dailyOpsEmailStatus({ ...base, sent: true })).toBe("Email: sent");
    expect(dailyOpsEmailStatus({ ...base, providerConfigured: false })).toBe("Email: not sent (no provider configured)");
    expect(dailyOpsEmailStatus({ ...base, alertsEnabled: false, providerConfigured: false })).toBe("Email: not sent (alerts disabled)");
    expect(dailyOpsEmailStatus({ ...base, recipientCount: 0, providerConfigured: false })).toBe("Email: not sent (no recipients configured)");
    expect(dailyOpsEmailStatus(base)).toBe("Email: not sent (send failed)");
    expect(dailyOpsEmailStatus({ ...base, requested: false })).toBe("Email: not requested");
  });
});

describe("runDailyOps email wording", () => {
  beforeEach(() => {
    agentLogs.length = 0;
    for (const k of ENV_KEYS) delete process.env[k];
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const k of ENV_KEYS) delete process.env[k];
  });

  it("no provider key: email_sent false and every message says not sent (no provider configured)", async () => {
    process.env.EMAIL_ALERTS_ENABLED = "true";
    process.env.ALERT_EMAIL = "ops@example.com";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { runDailyOps } = await loadDailyOps();

    const summary = await runDailyOps();

    expect(summary.email_sent).toBe(false);
    expect(summary.email_status).toBe("Email: not sent (no provider configured)");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(agentLogs).toContain("Email: not sent (no provider configured)");
    expect(agentLogs.some((m) => m.includes("Daily ops complete") && m.includes("Email: not sent (no provider configured)"))).toBe(true);
    expect(agentLogs.join("\n")).not.toMatch(/Email: sent/);
  });

  it("carries one X line: posts read today / X_DAILY_POST_BUDGET", async () => {
    delete process.env.X_DAILY_POST_BUDGET;
    const { runDailyOps } = await loadDailyOps();
    const summary = await runDailyOps({ sendEmailReport: false });
    expect(summary.x_posts_read).toBe("X posts read today: 42 / 500");
  });

  it("provider accepted the send: email_sent true and 'Email: sent'", async () => {
    process.env.RESEND_API_KEY = "test_resend_key";
    process.env.EMAIL_ALERTS_ENABLED = "true";
    process.env.ALERT_EMAIL = "ops@example.com";
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, text: async () => "" }));
    vi.stubGlobal("fetch", fetchMock);
    const { runDailyOps } = await loadDailyOps();

    const summary = await runDailyOps();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(summary.email_sent).toBe(true);
    expect(summary.email_status).toBe("Email: sent");
    expect(agentLogs.some((m) => m.startsWith("Email: sent to 1 configured recipient"))).toBe(true);
    const sentBody = JSON.parse((fetchMock.mock.calls[0] as any)[1].body);
    expect(sentBody.text).toContain("X posts read today: 42 / 500");
  });

  it("provider rejected the send: 'Email: not sent (send failed)', never 'sent'", async () => {
    process.env.RESEND_API_KEY = "test_resend_key";
    process.env.EMAIL_ALERTS_ENABLED = "true";
    process.env.ALERT_EMAIL = "ops@example.com";
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500, text: async () => "boom" })));
    const { runDailyOps } = await loadDailyOps();

    const summary = await runDailyOps();

    expect(summary.email_sent).toBe(false);
    expect(summary.email_status).toBe("Email: not sent (send failed)");
  });
});
