import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeComparison } from "@/lib/fragment-store";
import type { CompanySizes, FundDocument, Holding, SizeBand } from "@/lib/types";

import { CompareSurface } from "./CompareSurface";

/** Linked highlighting, sortable columns and the three-part anatomy, on the whole page. */

const HOLDINGS: Record<string, Array<[string, number]>> = {
  AAA: [
    ["alpha", 6000],
    ["beta", 4000],
  ],
  BBB: [
    ["alpha", 2000],
    ["gamma", 8000],
  ],
};

function fundDocument(
  ticker: string,
  holdings: Array<[string, number]> = HOLDINGS[ticker] ?? [],
): FundDocument {
  return {
    schema_version: 3,
    ticker,
    fund_id: `f_${ticker}`,
    name: `${ticker} Fund`,
    issuer: "Test Issuer",
    as_of: "2026-06-30",
    filed_at: "2026-09-04",
    lag_days: 4,
    source: "N-PORT",
    source_url: "https://www.sec.gov/",
    coverage_pct: 100,
    holdings: holdings.map(([company_id, weight_bp]): Holding => ({
      company_id: String(company_id),
      name: `${company_id} Inc`,
      ticker: null,
      asset_cat: "equity",
      weight_bp: Number(weight_bp),
    })),
    metrics: { hhi: 0.5, hhi_pct2: 50, effective_n: 2, top10_pct: 100 },
    warnings: [],
  };
}

const entry = (band: SizeBand) => ({ band, basis: "ranked" as const, zone: "test" });

const SIZES: CompanySizes = {
  schema_version: 1,
  kind: "sizes",
  as_of: "2026-11-02.7",
  method: "test",
  bands: ["giant", "large", "mid", "small", "micro"],
  band_labels: {
    giant: "Giant",
    large: "Large",
    mid: "Mid",
    small: "Small",
    micro: "Micro",
  },
  caps: { alpha: entry("giant"), beta: entry("large"), gamma: entry("small") },
};

const h = vi.hoisted(() => ({ documents: new Map<string, unknown>() }));

vi.mock("@/lib/use-release", () => ({
  useRelease: () => ({ status: "ready", data: { as_of: "2026-11-02.7" }, error: null }),
  useTickers: () => ({ status: "ready", data: ["AAA", "BBB"], error: null }),
  useFunds: (_release: unknown, tickers: string[]) => ({
    funds: tickers.map((ticker) => {
      if (!h.documents.has(ticker)) h.documents.set(ticker, fundDocument(ticker));
      return h.documents.get(ticker);
    }),
    pending: [],
    error: null,
  }),
  useCatalogue: () => ({ status: "loading", data: null, error: null }),
  useCountries: () => ({
    status: "ready",
    data: { companies: { alpha: "US", beta: "CH", gamma: "TW" }, contested: {} },
    error: null,
  }),
  useCompanySizes: () => ({ status: "ready", data: SIZES, error: null }),
}));

afterEach(cleanup);

beforeEach(() => {
  window.location.hash = "";
  h.documents.clear();
  writeComparison([], []);
});

function open() {
  writeComparison(
    [{ ticker: "AAA", weight_bp: 10_000 }],
    [{ ticker: "BBB", weight_bp: 10_000 }],
  );
  return render(<CompareSurface />);
}

const panel = (name: string) => screen.getByRole("region", { name });

/** The first cell of each body row, in the order the table shows them. */
function rowNames(table: HTMLElement): string[] {
  return [...table.querySelectorAll("tbody tr th")].map((cell) => cell.textContent ?? "");
}

describe("linked highlighting", () => {
  it("lights a band in both bars and in its row, and lets go again", () => {
    open();
    const size = panel("Company size");
    const legend = within(size).getByRole("group", { name: "Company size bands" });
    const giant = within(legend).getByRole("button", { name: "Giant" });

    fireEvent.click(giant);

    expect(giant.getAttribute("aria-pressed")).toBe("true");
    // Both mixes hold alpha, the one giant, so each bar has its segment lit.
    expect(size.querySelectorAll('[data-key="giant"][data-lit="true"]')).toHaveLength(2);
    expect(size.querySelectorAll('[data-dim="true"]').length).toBeGreaterThan(0);
    const row = within(size).getByRole("row", { name: /^Giant/ });
    expect(row.getAttribute("data-lit")).toBe("true");
    expect(within(size).getByText(/^Giant: AAA 60\.00% · BBB 20\.00%/)).toBeTruthy();

    fireEvent.click(giant);

    expect(giant.getAttribute("aria-pressed")).toBe("false");
    expect(size.querySelectorAll('[data-lit="true"]')).toHaveLength(0);
  });

  it("lights a band on keyboard focus and clears it on blur", () => {
    open();
    const size = panel("Company size");
    const legend = within(size).getByRole("group", { name: "Company size bands" });
    const giant = within(legend).getByRole("button", { name: "Giant" });

    fireEvent.focus(giant);

    expect(size.querySelectorAll('[data-key="giant"][data-lit="true"]')).toHaveLength(2);
    expect(
      within(size)
        .getByRole("row", { name: /^Giant/ })
        .getAttribute("data-lit"),
    ).toBe("true");
    expect(within(size).getByText(/^Giant: AAA 60\.00% · BBB 20\.00%/)).toBeTruthy();

    fireEvent.blur(giant);

    expect(size.querySelectorAll('[data-lit="true"]')).toHaveLength(0);
  });
});

describe("standardized DESIGN.md size-band hues", () => {
  it("paints Company size segments and swatches with the five globals.css band classes", () => {
    open();
    const size = panel("Company size");
    const html = size.innerHTML;
    expect(html).not.toContain("rampGiant");
    expect(html).not.toContain("rampLarge");
    expect(html).not.toContain("rampMid");
    expect(html).not.toContain("rampSmall");
    expect(html).not.toContain("rampMicro");
    expect(size.querySelectorAll(".bar__seg--band-giant").length).toBeGreaterThanOrEqual(
      2,
    );
    expect(size.querySelectorAll(".bar__seg--band-large").length).toBeGreaterThanOrEqual(
      2,
    );
    expect(size.querySelectorAll(".bar__seg--band-small").length).toBeGreaterThanOrEqual(
      2,
    );
    expect(size.querySelectorAll(".bar__seg--band-mid").length).toBeGreaterThanOrEqual(1);
    expect(size.querySelectorAll(".bar__seg--band-micro").length).toBeGreaterThanOrEqual(
      1,
    );
  });
});

describe("sortable columns", () => {
  it("starts in the page's own order and sorts only when asked", () => {
    open();
    const size = panel("Company size");
    const table = within(size).getByRole("table");
    const start = rowNames(table);
    expect(start).toEqual(["Giant", "Large", "Mid", "Small", "Micro"]);
    expect(table.querySelectorAll('th[aria-sort="none"]')).toHaveLength(4);

    const column = within(table).getByRole("button", { name: "BBB" });
    fireEvent.click(column);

    // BBB: small 80, giant 20, and nothing elsewhere, in the order it started in.
    expect(rowNames(table)).toEqual(["Small", "Giant", "Large", "Mid", "Micro"]);
    expect(column.closest("th")?.getAttribute("aria-sort")).toBe("descending");

    fireEvent.click(column);
    expect(rowNames(table)).toEqual(["Large", "Mid", "Micro", "Giant", "Small"]);
    expect(column.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
  });
});

describe("overlap anatomy", () => {
  it("shows the three parts, where the shared weight sits, and no pairs for one fund a side", () => {
    open();
    const anatomy = panel("Overlap anatomy");
    const table = within(anatomy).getByRole("table");
    const cells = (name: RegExp) =>
      within(table).getByRole("row", { name }).textContent ?? "";

    // alpha shares 20; AAA holds 40 more of it and beta (40) alone; BBB holds gamma (80) alone.
    expect(cells(/^Shared weight/)).toContain("20.00%20.00%");
    expect(cells(/^Extra weight in shared companies/)).toContain("40.00%0.00%");
    expect(cells(/^Companies only one mix holds/)).toContain("40.00%80.00%");
    expect(cells(/^Traced to a company/)).toContain("100.00%100.00%");
    expect(
      within(anatomy).getByRole("heading", {
        name: "Where the 20.00% shared weight sits",
      }),
    ).toBeTruthy();
    expect(within(anatomy).queryByText(/Fund against fund/)).toBeNull();
  });

  it("lists each fund against each fund once a side holds two", () => {
    writeComparison(
      [
        { ticker: "AAA", weight_bp: 6000 },
        { ticker: "BBB", weight_bp: 4000 },
      ],
      [{ ticker: "BBB", weight_bp: 10_000 }],
    );
    render(<CompareSurface />);

    const anatomy = panel("Overlap anatomy");
    expect(within(anatomy).getByText("Fund against fund (2 pairs)")).toBeTruthy();
    expect(within(anatomy).getByText(/do not add up to the overlap above/)).toBeTruthy();
  });

  it("keeps short-vs-long companies out of shared extra weight and labels the long total distinctly from Covered", () => {
    h.documents.set(
      "SHRT",
      fundDocument("SHRT", [
        ["alpha", 7000],
        ["gamma", 4000],
        ["beta", -1500],
      ]),
    );
    h.documents.set(
      "LNGG",
      fundDocument("LNGG", [
        ["alpha", 2000],
        ["beta", 3000],
      ]),
    );
    writeComparison(
      [{ ticker: "SHRT", weight_bp: 10_000 }],
      [{ ticker: "LNGG", weight_bp: 10_000 }],
    );
    render(<CompareSurface />);

    // Covered headline is net (95.00% vs 50.00%).
    expect(document.querySelector(".answer__note")?.textContent).toContain(
      "Covered: SHRT 95.00%, LNGG 50.00%",
    );

    const anatomy = panel("Overlap anatomy");
    const table = within(anatomy).getByRole("table");
    const cells = (name: RegExp) =>
      within(table).getByRole("row", { name }).textContent ?? "";

    // beta is short in SHRT and long in LNGG, so LNGG's 30% belongs to "Companies only one mix holds".
    expect(cells(/^Extra weight in shared companies/)).toContain(
      "50.00%0.00%+50.00%1 higher in SHRT · 0 higher in LNGG",
    );
    expect(cells(/^Companies only one mix holds/)).toContain(
      "40.00%30.00%+10.00%1 only in SHRT · 1 only in LNGG",
    );
    expect(cells(/^Traced to a company \(long\)/)).toContain("110.00%50.00%");
    expect(within(anatomy).getByText(/SHRT -15\.00%/)).toBeTruthy();

    // Holdings tabs agree with Only in B including beta Inc.
    fireEvent.click(screen.getByRole("tab", { name: /^Only in B \(1\)/ }));
    expect(screen.getByText("beta Inc")).toBeTruthy();
  });
});
