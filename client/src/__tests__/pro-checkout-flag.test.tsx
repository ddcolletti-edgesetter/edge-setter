/**
 * PRO_CHECKOUT_ENABLED (default off) hides every Pro purchase call-to-action,
 * sends /pro home, and keeps Sign In for existing accounts. With the flag on,
 * today's CTAs are back. See shared/pro-checkout-flag.ts.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ToolsHub from "@/pages/ToolsHub";
import MyEdge from "@/pages/MyEdge";
import LoginPage from "@/pages/LoginPage";
import AlertSettingsPage from "@/pages/AlertSettingsPage";
import SignalsPage from "@/pages/SignalsPage";
import Billing from "@/pages/Billing";
import LandingPage from "@/pages/LandingPage";
import { ProRoute } from "@/pages/ProPage";
import ProValueModule from "@/components/paywall/ProValueModule";
import ProGateModal from "@/components/paywall/ProGateModal";
import { ProBoardBanner, ProModal } from "@/components/ProGate";
import { useAuth } from "@/context/AuthContext";
import { useSignalGate } from "@/context/SignalGate";
import { proAccountHref, proCheckoutEnabled } from "@/lib/proCheckout";
import { parseProCheckoutEnabled } from "@shared/pro-checkout-flag";

vi.mock("@/context/AuthContext", () => ({ useAuth: vi.fn() }));
vi.mock("@/context/SignalGate", () => ({ FREE_LIMIT: 3, useSignalGate: vi.fn() }));
vi.mock("@/lib/billingPortal", () => ({
  billingPortalUnavailableMessage: { title: "Billing portal unavailable", description: "Try again." },
  openBillingPortal: vi.fn(),
}));
vi.mock("@/lib/analytics", () => ({
  track: vi.fn(),
  trackProVisit: vi.fn(),
  trackCheckoutClick: vi.fn(),
  trackSignalsVisit: vi.fn(),
  trackPaywallModalOpen: vi.fn(),
  trackLandingVisit: vi.fn(),
}));
vi.mock("@/lib/queryClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/queryClient")>();
  return { ...actual, apiRequest: vi.fn(() => Promise.resolve({ json: async () => ({}) })) };
});
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQuery: vi.fn(() => ({ data: [signal(1, true), signal(2), signal(3), signal(4)], isLoading: false, refetch: vi.fn() })),
    useMutation: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
    useQueryClient: vi.fn(() => ({ invalidateQueries: vi.fn() })),
  };
});

function signal(id: number, is_featured = false) {
  return {
    id, title: `Signal ${id}`, summary: `Signal ${id} summary`, action_takeaway: `Signal ${id} takeaway`,
    player_name: "Test Player", team: "NYY", signal_type: "lineup", confidence_score: 82,
    verdict: "review", status_tag: "review", source_count: 2, is_featured,
    created_at: "2026-06-03T12:00:00Z", updated_at: "2026-06-03T12:00:00Z", topic: "MLB",
  };
}

function setVisitor(opts: { isPro?: boolean; modalOpen?: boolean } = {}) {
  const isPro = opts.isPro ?? false;
  vi.mocked(useAuth).mockReturnValue({
    email: isPro ? "subscriber@example.com" : null,
    user: isPro
      ? { email: "subscriber@example.com", plan: "pro", access_status: "active", billing_status: "active", stripe_customer_id: "cus_test", is_pro: true }
      : null,
    isPro,
    authLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  } as any);
  vi.mocked(useSignalGate).mockReturnValue({
    viewedIds: new Set<string>(),
    freeCount: 0,
    isGated: !isPro,
    isPro,
    canView: vi.fn(() => true),
    rowIsFree: vi.fn((index: number) => isPro || index < 3),
    consumeSignal: vi.fn(),
    modalOpen: opts.modalOpen ?? false,
    modalTrigger: "generic" as const,
    openModal: vi.fn(),
    closeModal: vi.fn(),
  } as any);
}

/** Purchase-CTA wording used anywhere in the client today. */
const PRO_CTA_TEXT = /get pro|go pro|unlock pro|upgrade|\$19/i;

function proLinks() {
  return Array.from(document.querySelectorAll('a[href="/pro"]'));
}

function expectNoProCta() {
  expect(document.body.textContent ?? "").not.toMatch(PRO_CTA_TEXT);
  expect(proLinks()).toHaveLength(0);
}

const SIGNED_OUT_SURFACES: Array<[string, () => JSX.Element]> = [
  ["/tools (V2Shell sidebar + topbar)", () => <ToolsHub />],
  ["/my-edge", () => <MyEdge />],
  ["/login", () => <LoginPage />],
  ["/alerts", () => <AlertSettingsPage />],
  ["/signals", () => <SignalsPage />],
  ["/billing", () => <Billing />],
  ["LandingPage", () => <LandingPage theme="dark" toggleTheme={() => {}} />],
  ["ProValueModule", () => <ProValueModule />],
];

beforeEach(() => {
  window.history.pushState({}, "", "/");
});

afterEach(() => {
  vi.unstubAllEnvs();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("PRO_CHECKOUT_ENABLED parsing", () => {
  it("is off unless explicitly true", () => {
    for (const v of [undefined, null, "", "false", "0", "no", "off", "yes", " "]) {
      expect(parseProCheckoutEnabled(v)).toBe(false);
    }
    for (const v of ["true", "TRUE", " true ", "1"]) {
      expect(parseProCheckoutEnabled(v)).toBe(true);
    }
  });

  it("defaults to off on the client when the variable is unset", () => {
    vi.stubEnv("PRO_CHECKOUT_ENABLED", undefined as unknown as string);
    expect(proCheckoutEnabled()).toBe(false);
    expect(proAccountHref()).toBe("/billing");
  });
});

describe("flag OFF (default): no Pro purchase CTA anywhere", () => {
  beforeEach(() => {
    vi.stubEnv("PRO_CHECKOUT_ENABLED", "false");
  });

  it.each(SIGNED_OUT_SURFACES)("%s shows no Pro CTA to a signed-out visitor", (_name, element) => {
    setVisitor();
    render(element());
    expectNoProCta();
  });

  it("V2Shell keeps Sign In for existing accounts and drops the Pro nav item", () => {
    setVisitor();
    render(<ToolsHub />);
    expect(screen.queryByTestId("topbar-pro-button")).not.toBeInTheDocument();
    expect(screen.queryByText("GET PRO / $19 MONTH")).not.toBeInTheDocument();
    expect(screen.getAllByText(/sign in/i).length).toBeGreaterThan(0);
  });

  it("/login keeps the subscriber sign-in form", () => {
    setVisitor();
    render(<LoginPage />);
    expect(screen.getByTestId("input-login-email")).toBeInTheDocument();
    expect(screen.getByTestId("button-login-submit")).toBeInTheDocument();
    expect(screen.queryByText(/Not subscribed yet/i)).not.toBeInTheDocument();
  });

  it("a Pro subscriber keeps the topbar account menu, and Account links avoid the redirected /pro", () => {
    setVisitor({ isPro: true });
    render(<MyEdge />);
    expect(screen.getByTestId("topbar-account-menu")).toHaveTextContent("ACCOUNT");
    expect(proLinks()).toHaveLength(0);
    expect(document.querySelector('a[href="/billing"]')).not.toBeNull();
  });

  it("the global paywall modal drops price and purchase link but keeps subscriber activation", () => {
    setVisitor({ modalOpen: true });
    render(<ProModal />);
    expectNoProCta();
    expect(screen.getByText(/Already subscribed\? Activate access/i)).toBeInTheDocument();
  });

  it("the /signals paywall modal and the board unlock banner do not render", () => {
    setVisitor({ modalOpen: true });
    const { container } = render(
      <>
        <ProGateModal />
        <ProBoardBanner freeCount={3} totalCount={10} sport="NFL" />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("/pro redirects home", async () => {
    setVisitor();
    window.history.pushState({}, "", "/pro");
    await act(async () => {
      render(<ProRoute />);
    });
    expect(window.location.pathname).toBe("/");
    expectNoProCta();
  });
});

describe("flag ON: today's Pro CTAs are unchanged", () => {
  beforeEach(() => {
    vi.stubEnv("PRO_CHECKOUT_ENABLED", "true");
  });

  it("V2Shell shows sidebar and topbar Get Pro plus the Pro nav item", () => {
    setVisitor();
    render(<ToolsHub />);
    expect(screen.getByText("GET PRO / $19 MONTH")).toBeInTheDocument();
    expect(screen.getByTestId("topbar-pro-button")).toBeInTheDocument();
    expect(proLinks().length).toBeGreaterThan(0);
  });

  it.each([
    ["/tools", () => <ToolsHub />, /Get Pro Access · \$19\/mo/],
    ["/my-edge", () => <MyEdge />, /Get Pro/],
    ["/login", () => <LoginPage />, /Not subscribed yet\?/],
    ["/alerts", () => <AlertSettingsPage />, /Get Pro/],
    ["/signals", () => <SignalsPage />, /Go Pro · \$19\/mo/],
    ["/billing", () => <Billing />, /Upgrade — \$19\/mo/],
    ["LandingPage", () => <LandingPage theme="dark" toggleTheme={() => {}} />, /Get Pro Access/],
    ["ProValueModule", () => <ProValueModule />, /Go Pro · \$19\/mo/],
  ] as Array<[string, () => JSX.Element, RegExp]>)("%s shows its Pro CTA", (_name, element, cta) => {
    setVisitor();
    render(element());
    expect(screen.getAllByText(cta).length).toBeGreaterThan(0);
  });

  it("Pro subscriber Account links still go to /pro", () => {
    setVisitor({ isPro: true });
    render(<MyEdge />);
    expect(proLinks().length).toBeGreaterThan(0);
    expect(proAccountHref()).toBe("/pro");
  });

  it("paywall modals and the board banner show their purchase CTAs", () => {
    setVisitor({ modalOpen: true });
    render(
      <>
        <ProModal />
        <ProGateModal />
        <ProBoardBanner freeCount={3} totalCount={10} sport="NFL" />
      </>,
    );
    expect(screen.getAllByText(/Unlock Pro/).length).toBeGreaterThan(0);
    expect(screen.getByTestId("button-modal-go-pro")).toBeInTheDocument();
  });

  it("/pro renders the Pro page and stays on /pro", async () => {
    setVisitor();
    window.history.pushState({}, "", "/pro");
    await act(async () => {
      render(<ProRoute />);
    });
    expect(window.location.pathname).toBe("/pro");
    expect(screen.getAllByText(/Edge Setter Pro/).length).toBeGreaterThan(0);
  });
});
