import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveTicker, TICKER_LOADING_COPY } from "@/components/LiveTicker";
import { BoardSignalRail } from "@/components/BoardSignalRail";
import { SLOW_LOADING_AFTER_MS, SLOW_LOADING_COPY } from "@/hooks/useSlowLoading";

/** After ~20s still loading, the copy says it is slow instead of "Loading…". */
beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("slow loading copy", () => {
  it("ticker: Loading reports… then, at 20s, Taking longer than usual…", () => {
    render(<LiveTicker items={[]} loading />);
    expect(screen.getAllByText(TICKER_LOADING_COPY).length).toBeGreaterThan(0);
    act(() => { vi.advanceTimersByTime(SLOW_LOADING_AFTER_MS - 1); });
    expect(screen.queryByText(SLOW_LOADING_COPY)).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getAllByText(SLOW_LOADING_COPY).length).toBeGreaterThan(0);
    expect(screen.queryByText(TICKER_LOADING_COPY)).toBeNull();
  });

  it("settling resets it", () => {
    const { rerender } = render(<LiveTicker items={[]} loading />);
    act(() => { vi.advanceTimersByTime(SLOW_LOADING_AFTER_MS); });
    rerender(<LiveTicker items={["NFL: x"]} loading={false} />);
    rerender(<LiveTicker items={[]} loading />);
    expect(screen.getAllByText(TICKER_LOADING_COPY).length).toBeGreaterThan(0);
  });

  it("signal rail", () => {
    render(<BoardSignalRail situations={[]} loading />);
    expect(screen.getByText("Loading signals…")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(SLOW_LOADING_AFTER_MS); });
    expect(screen.getByText(SLOW_LOADING_COPY)).toBeTruthy();
  });
});
