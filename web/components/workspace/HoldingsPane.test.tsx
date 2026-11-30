import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { splitPortfolio } from "@/lib/portfolio-weights";
import type { ReleaseDescriptor } from "@/lib/types";
import type { WorkspaceModel } from "@/lib/use-workspace";

vi.mock("@/lib/use-release", () => ({
  useTickers: () => ({
    status: "ready",
    data: ["VTI", "VXUS"],
    error: null,
  }),
  useCatalogue: () => ({
    status: "ready",
    data: {
      as_of: "2026-11-29.1",
      funds: {
        VTI: ["Vanguard Total Stock Market ETF", "Vanguard", 1, 100],
      },
    },
    error: null,
  }),
  useCompanyIndex: () => ({
    status: "ready",
    data: {
      as_of: "2026-11-29.1",
      companies: [["c_0000320193", "Apple Inc.", "AAPL", 412]],
    },
    error: null,
  }),
  useCompanySizes: () => ({ status: "idle", data: null, error: null }),
}));

const { ADD_INPUT_ID, HoldingsPane } = await import("./HoldingsPane");

afterEach(cleanup);

describe("HoldingsPane direct-stock autocomplete", () => {
  it("suggests operating-company stock tickers alongside funds when typing AAPL", () => {
    const model = {
      ready: true,
      problem: null,
      release: {
        status: "ready",
        data: { as_of: "2026-11-29.1" } as ReleaseDescriptor,
        error: null,
      },
      releaseAsOf: "2026-11-29.1",
      portfolio: {
        ready: true,
        problem: null,
        mode: "bp",
        entries: [],
        total: 0,
        complete: false,
        unallocatedBp: 10_000,
        overBp: 0,
        add: vi.fn(),
        remove: vi.fn(),
        move: vi.fn(),
        setAmount: vi.fn(),
        replace: vi.fn(),
        setMode: vi.fn(),
      },
      split: splitPortfolio("bp", []),
      funds: [],
      pendingFunds: [],
      fundsError: null,
      securities: { rows: new Map(), pending: [], error: null },
      countries: null,
      benchmark: null,
      style: {
        gate: { eligible: false, reason: "empty", offenders: [] },
        composite: null,
        state: null,
      },
      ledger: null,
      ledgerError: null,
      ledgerMode: "main-thread",
      durationMs: null,
      hasHoldings: false,
      hasEntries: false,
      complete: false,
      lens: "companies",
      setLens: vi.fn(),
      companyId: null,
      openCompany: vi.fn(),
      fundByTicker: new Map(),
      countryOf: () => null,
      contested: {},
    } as unknown as WorkspaceModel;

    render(<HoldingsPane model={model} />);
    const input = document.getElementById(ADD_INPUT_ID) as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "AAPL" } });

    const option = screen.getByRole("option");
    expect(option.textContent).toContain("AAPL");
    expect(option.textContent).toContain("Apple Inc.");
    expect(option.textContent).toContain("stock");
  });
});
