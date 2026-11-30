import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InfoTip } from "@/components/feedback/InfoTip";
import { MarketsLens } from "@/components/lenses/MarketsLens";
import { SearchPalette } from "@/components/shell/SearchPalette";
import { HoldingsPane } from "@/components/workspace/HoldingsPane";
import { splitPortfolio } from "@/lib/portfolio-weights";
import type { ReleaseDescriptor } from "@/lib/types";
import type { WorkspaceModel } from "@/lib/use-workspace";

const h = vi.hoisted(() => ({
  tickersAttempt: 0,
  paletteAttempt: 0,
  releaseError: false,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/lib/use-release", () => ({
  useKnownRelease: () => null,
  useRelease: (_enabled = true, attempt = 0) => {
    h.paletteAttempt = attempt;
    if (h.releaseError) {
      return {
        status: "error",
        data: null,
        error: { message: "Could not reach the data host.", detail: "", kind: "network" },
      };
    }
    return { status: "loading", data: null, error: null };
  },
  useCatalogue: () => ({ status: "loading", data: null, error: null }),
  useCompanyIndex: () => ({ status: "loading", data: null, error: null }),
  useTickers: (_release: unknown, attempt = 0) => {
    h.tickersAttempt = attempt;
    return {
      status: "error",
      data: null,
      error: { message: "Ticker index timed out.", detail: "", kind: "network" },
    };
  },
}));

beforeEach(() => {
  h.tickersAttempt = 0;
  h.paletteAttempt = 0;
  h.releaseError = false;
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute("open");
  };
});

afterEach(cleanup);

describe("F32 polish: touch tips, combobox ARIA, and retry error notices", () => {
  it("opens cleanly on touch tap instead of double-firing closed on focus+click", () => {
    render(<InfoTip label="Share">Lives only in this link.</InfoTip>);
    const button = screen.getByRole("button", { name: "About Share" });

    fireEvent.pointerDown(button, { pointerType: "touch" });
    fireEvent.mouseEnter(button);
    fireEvent.focus(button);
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.click(button);
    expect(screen.getByRole("tooltip").textContent).toBe("Lives only in this link.");
  });

  it("shows an error alert with Try again and combobox ARIA inside SearchPalette", async () => {
    h.releaseError = true;
    render(<SearchPalette />);
    fireEvent.click(screen.getByRole("button", { name: /Search/ }));

    const input = await screen.findByRole("combobox", {
      name: "Search funds and companies",
    });
    expect(input.getAttribute("aria-controls")).toBe("site-search-results");
    expect(screen.getByRole("alert").textContent).toContain(
      "Could not reach the data host.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(h.paletteAttempt).toBe(1);
  });

  it("renders a country-map error notice with Try again instead of infinite loading in MarketsLens", () => {
    const retryCountries = vi.fn();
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
        entries: [{ kind: "fund", key: "VTI", amount: 10_000 }],
        total: 10_000,
        complete: true,
        unallocatedBp: 0,
        overBp: 0,
        add: vi.fn(),
        remove: vi.fn(),
        move: vi.fn(),
        setAmount: vi.fn(),
        replace: vi.fn(),
        setMode: vi.fn(),
      },
      split: splitPortfolio("bp", [{ kind: "fund", key: "VTI", amount: 10_000 }]),
      funds: [
        {
          schema_version: 3,
          ticker: "VTI",
          fund_id: "f_vti",
          name: "Vanguard Total Stock Market ETF",
          issuer: "Vanguard",
          as_of: "2026-09-30",
          filed_at: "2026-11-01",
          lag_days: 32,
          source: "N-PORT",
          source_url: "https://www.sec.gov/",
          coverage_pct: 99,
          holdings: [],
        },
      ],
      pendingFunds: [],
      fundsError: null,
      securities: { rows: new Map(), pending: [], error: null },
      countries: null,
      countriesError: { message: "Countries shard 503", detail: "" },
      retryCountries,
      benchmark: null,
      style: {
        gate: { eligible: false, reason: "empty", offenders: [] },
        composite: null,
        state: null,
      },
      ledger: {
        rows: [],
        benchmark: null,
        metrics: {
          hhi: 1,
          effective_n: 1,
          top10: 1,
          covered_weight_pct: 99,
          resolved_weight: 0.99,
          suppressed_weight: 0,
          invested_weight: 0.99,
          cash_weight: 0,
          unallocated_weight: 0,
        },
        funds: [],
        unmapped: {
          positions: 0,
          positions_with_weight: 0,
          securities_with_weight: 0,
          securities_weight: 0,
          cash_and_derivatives_with_weight: 0,
          cash_and_derivatives_weight: 0,
          securities_by_country: {},
        },
      },
      ledgerError: null,
      ledgerMode: "main-thread",
      durationMs: 1,
      hasHoldings: true,
      hasEntries: true,
      complete: true,
      lens: "markets",
      setLens: vi.fn(),
      companyId: null,
      openCompany: vi.fn(),
      fundByTicker: new Map(),
      countryOf: () => null,
      contested: {},
    } as unknown as WorkspaceModel;

    render(<MarketsLens model={model} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("The country map could not be read");
    expect(screen.queryByText("Waiting for the country map")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retryCountries).toHaveBeenCalledTimes(1);
  });

  it("shows a ticker list error alert with Try again in HoldingsPane", () => {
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
      ledger: {
        rows: [],
        benchmark: null,
        metrics: {
          hhi: 1,
          effective_n: 1,
          top10: 1,
          covered_weight_pct: 99,
          resolved_weight: 0.99,
          suppressed_weight: 0,
          invested_weight: 0.99,
          cash_weight: 0,
          unallocated_weight: 0,
        },
        funds: [],
      },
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
    expect(screen.getByRole("alert").textContent).toContain(
      "The fund list could not be read.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(h.tickersAttempt).toBe(1);
  });
});
