import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import type { FundDocument } from "./types";
import { useOverlap } from "./use-overlap";

function fund(ticker: string, companyId: string, weightBp: number): FundDocument {
  return {
    schema_version: 1,
    fund_id: `f_${ticker.toLowerCase()}`,
    ticker,
    name: `${ticker} Fund`,
    issuer: "Test Issuer",
    as_of: "2026-09-30",
    filed_at: "2026-11-01",
    lag_days: 32,
    source: "N-PORT",
    source_url: "https://www.sec.gov/",
    coverage_pct: 100,
    holdings: [
      {
        company_id: companyId,
        name: "Apple Inc.",
        ticker: "AAPL",
        weight_bp: weightBp,
        asset_cat: "equity",
      },
    ],
    metrics: { hhi: 0.5, hhi_pct2: 50, effective_n: 2, top10_pct: 100 },
    warnings: [],
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useOverlap", () => {
  it("computes overlap synchronously on the main thread when Worker is absent", () => {
    const a = { funds: [fund("VTI", "c_0000320193", 700)], weightsBp: { VTI: 10_000 } };
    const b = { funds: [fund("VOO", "c_0000320193", 600)], weightsBp: { VOO: 10_000 } };

    const { result } = renderHook(() => useOverlap(true, a, b));
    expect(result.current.mode).toBe("main-thread");
    expect(result.current.computing).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.overlap?.overlap).toBeCloseTo(0.06, 6);
  });

  it("posts overlap jobs to the shared worker and discards stale responses", () => {
    const posted: Array<{ request: unknown; postMessage: (msg: unknown) => void }> = [];

    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      postMessage(request: unknown) {
        posted.push({
          request,
          postMessage: (data) => {
            this.onmessage?.({ data } as MessageEvent);
          },
        });
      }
      terminate() {}
    }

    vi.stubGlobal("Worker", FakeWorker);

    const a1 = { funds: [fund("VTI", "c_0000320193", 700)], weightsBp: { VTI: 10_000 } };
    const b = { funds: [fund("VOO", "c_0000320193", 600)], weightsBp: { VOO: 10_000 } };
    const a2 = { funds: [fund("VTI", "c_0000320193", 500)], weightsBp: { VTI: 10_000 } };

    const { result, rerender } = renderHook(({ sideA }) => useOverlap(true, sideA, b), {
      initialProps: { sideA: a1 },
    });

    expect(result.current.computing).toBe(true);
    rerender({ sideA: a2 });
    expect(posted).toHaveLength(2);

    const first = posted[0]!;
    const second = posted[1]!;

    // Stale first reply must be ignored once request 2 was dispatched.
    act(() => {
      first.postMessage({
        type: "overlap-result",
        requestId: (first.request as { requestId: number }).requestId,
        overlap: { overlap: 0.99 },
        durationMs: 4,
      });
    });
    expect(result.current.computing).toBe(true);

    act(() => {
      second.postMessage({
        type: "overlap-result",
        requestId: (second.request as { requestId: number }).requestId,
        overlap: { overlap: 0.05 },
        durationMs: 3,
      });
    });
    expect(result.current.computing).toBe(false);
    expect(result.current.overlap?.overlap).toBe(0.05);

    // Revising a FundDocument instance's holdings without changing ticker, as_of, or weightsBp
    // must immediately invalidate the previous answer rather than serving it as current.
    const revisedA = {
      funds: [fund("VTI", "c_0000320193", 300)],
      weightsBp: { VTI: 10_000 },
    };
    rerender({ sideA: revisedA });
    expect(result.current.computing).toBe(true);
    expect(result.current.overlap).toBeNull();
  });
});
