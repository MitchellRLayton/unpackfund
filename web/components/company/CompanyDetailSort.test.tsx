import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Catalogue, CompanyShard, ReleaseDescriptor } from "@/lib/types";

import { CompanyDetail } from "./CompanyDetail";
import type { CompanyRow } from "./company-rows";

const state = vi.hoisted(() => ({
  companyId: "c_0000320193" as string | null,
}));

const RELEASE = {
  as_of: "2026-11-03.1",
  generated_at: "2026-11-03T07:03:58Z",
  fund_count: 2,
  company_count: 12_895,
} as ReleaseDescriptor;

const SHARD: CompanyShard = {
  as_of: "2026-11-03.1",
  company_id: "c_0000320193",
  name: "APPLE INC.",
  ticker: "AAPL",
  country: "US",
  funds: [
    ["VTI", 550],
    ["FXAIX", 700],
  ],
};

const CATALOGUE: Catalogue = {
  as_of: "2026-11-03.1",
  funds: {
    VTI: ["Vanguard Total Stock Market ETF", "Vanguard", 1, 99.4, 400_000_000_000],
    FXAIX: ["Fidelity 500 Index Fund", "Fidelity", 0, 96.1],
  },
};

const ROWS: CompanyRow[] = [
  { id: "c_0000320193", name: "APPLE INC.", ticker: "AAPL", holders: 2, country: "US" },
];

vi.mock("@/lib/use-release", () => ({
  useRelease: () => ({ status: "ready", data: RELEASE, error: null }),
  useCompany: () => ({ status: "ready", data: SHARD, error: null }),
  useCatalogue: () => ({ status: "ready", data: CATALOGUE, error: null }),
}));

beforeEach(() => {
  state.companyId = "c_0000320193";
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});

afterEach(cleanup);

describe("CompanyDetail fund table sorting", () => {
  it("opens sorted largest-first and sorts by Fund or Weight in fund when clicked", () => {
    render(
      <CompanyDetail
        rows={ROWS}
        release={RELEASE}
        companyId={state.companyId}
        ledger={null}
        countryOf={() => "US"}
        openCompany={() => {}}
      />,
    );

    const table = screen.getByRole("table");
    const fundBtn = within(table).getByRole("button", { name: "Fund" });
    const weightBtn = within(table).getByRole("button", { name: "Weight in fund" });

    expect(fundBtn.closest("th")?.getAttribute("aria-sort")).toBe("none");
    expect(weightBtn.closest("th")?.getAttribute("aria-sort")).toBe("none");

    fireEvent.click(fundBtn);
    expect(fundBtn.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    expect(within(table).getAllByRole("row")[1]?.textContent).toContain("Fidelity");

    fireEvent.click(fundBtn);
    expect(fundBtn.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    expect(within(table).getAllByRole("row")[1]?.textContent).toContain("Vanguard");

    fireEvent.click(weightBtn);
    expect(weightBtn.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    expect(within(table).getAllByRole("row")[1]?.textContent).toContain("7.00%");
  });
});
