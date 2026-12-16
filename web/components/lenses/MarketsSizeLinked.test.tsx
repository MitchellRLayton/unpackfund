import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  LinkedBarsSpecimen,
  SortableTableSpecimen,
} from "@/components/charts/DesignSpecimens";
import { PortfolioSizeSplit } from "@/components/size/SizeSplitSection";
import { withEffective } from "@/lib/testing/ledger";
import type { CompanySizes, FundDocument, Ledger, ReleaseDescriptor } from "@/lib/types";
import type { WorkspaceModel } from "@/lib/use-workspace";

import { MarketsLens } from "./MarketsLens";

afterEach(cleanup);

const COUNTRIES: Record<string, string> = {
  c_us: "US",
  c_jp: "JP",
  c_pl: "PL",
  c_gr: "GR",
  c_tw: "TW",
};

const FUNDS: FundDocument[] = [
  {
    schema_version: 1,
    ticker: "AAA",
    fund_id: "SAAA",
    name: "AAA Fund",
    issuer: "Issuer",
    as_of: "2026-06-30",
    filed_at: "2026-08-28",
    lag_days: 59,
    source: "SEC N-PORT",
    source_url: "https://www.sec.gov/AAA",
    coverage_pct: 90,
    holdings: [
      {
        company_id: "c_us",
        name: "US Co",
        ticker: "USCO",
        asset_cat: "equity",
        weight_bp: 4500,
      },
      {
        company_id: "c_jp",
        name: "Japan Co",
        ticker: "JPCO",
        asset_cat: "equity",
        weight_bp: 1500,
      },
      {
        company_id: "c_pl",
        name: "Poland Co",
        ticker: "PLCO",
        asset_cat: "equity",
        weight_bp: 1200,
      },
      {
        company_id: "c_gr",
        name: "Greece Co",
        ticker: "GRCO",
        asset_cat: "equity",
        weight_bp: 1000,
      },
      {
        company_id: "c_tw",
        name: "Taiwan Co",
        ticker: "TWCO",
        asset_cat: "equity",
        weight_bp: 800,
      },
      {
        company_id: null,
        name: "Cash",
        ticker: null,
        asset_cat: "cash",
        weight_bp: 500,
      },
      {
        company_id: null,
        name: "Mystery Bond",
        ticker: null,
        asset_cat: "debt",
        weight_bp: 500,
      },
    ],
    metrics: { hhi: 0, hhi_pct2: 0, effective_n: 0, top10_pct: 0 },
    warnings: [],
  },
];

const LEDGER: Ledger = withEffective({
  rows: [
    {
      company_id: "c_us",
      name: "US Co",
      ticker: "USCO",
      country: "US",
      weight: 0.45,
      holder_count: 1,
      held_directly: false,
      benchmark_weight: null,
      sources: [{ kind: "fund", ref: "AAA", weight: 0.45 }],
    },
    {
      company_id: "c_jp",
      name: "Japan Co",
      ticker: "JPCO",
      country: "JP",
      weight: 0.15,
      holder_count: 1,
      held_directly: false,
      benchmark_weight: null,
      sources: [{ kind: "fund", ref: "AAA", weight: 0.15 }],
    },
    {
      company_id: "c_pl",
      name: "Poland Co",
      ticker: "PLCO",
      country: "PL",
      weight: 0.12,
      holder_count: 1,
      held_directly: false,
      benchmark_weight: null,
      sources: [{ kind: "fund", ref: "AAA", weight: 0.12 }],
    },
    {
      company_id: "c_gr",
      name: "Greece Co",
      ticker: "GRCO",
      country: "GR",
      weight: 0.1,
      holder_count: 1,
      held_directly: false,
      benchmark_weight: null,
      sources: [{ kind: "fund", ref: "AAA", weight: 0.1 }],
    },
    {
      company_id: "c_tw",
      name: "Taiwan Co",
      ticker: "TWCO",
      country: "TW",
      weight: 0.08,
      holder_count: 1,
      held_directly: false,
      benchmark_weight: null,
      sources: [{ kind: "fund", ref: "AAA", weight: 0.08 }],
    },
  ],
  metrics: {
    hhi: 0.26,
    effective_n: 3.8,
    top10: 0.9,
    covered_weight_pct: 90,
    resolved_weight: 0.9,
    suppressed_weight: 0,
    invested_weight: 0.9,
    cash_weight: 0.1,
    unallocated_weight: 0,
  },
  benchmark: null,
  funds: FUNDS.map((document) => ({
    ticker: document.ticker,
    name: document.name,
    as_of: document.as_of,
    filed_at: document.filed_at,
    lag_days: document.lag_days,
    coverage_pct: document.coverage_pct,
    source_url: document.source_url,
  })),
  oldest_as_of: "2026-06-30",
  max_lag_days: 59,
  unmapped: {
    positions: 2,
    positions_with_weight: 2,
    securities_with_weight: 1,
    securities_weight: 0.05,
    cash_and_derivatives_with_weight: 1,
    cash_and_derivatives_weight: 0.05,
    securities_by_country: {},
  },
});

const SIZES: CompanySizes = {
  schema_version: 1,
  kind: "sizes",
  as_of: "2026-11-07.1",
  method: "zone-percentile",
  bands: ["giant", "large", "mid", "small", "micro"],
  band_labels: {
    giant: "Giant",
    large: "Large",
    mid: "Mid",
    small: "Small",
    micro: "Micro",
  },
  caps: {
    c_us: { band: "giant", basis: "ranked", zone: "us" },
    c_jp: { band: "large", basis: "ranked", zone: "dm" },
    c_pl: { band: "mid", basis: "ranked", zone: "em" },
    c_gr: { band: "small", basis: "ranked", zone: "dm" },
    c_tw: { band: "micro", basis: "ranked", zone: "em" },
  },
};

function makeModel(): WorkspaceModel {
  const docs = new Map(FUNDS.map((document) => [document.ticker, document]));
  return {
    ready: true,
    problem: null,
    release: { status: "ready", data: {} as ReleaseDescriptor },
    releaseAsOf: "2026-12-03.1",
    portfolio: {
      entries: [],
      mode: "percent",
      ready: true,
      problem: null,
      total: 10_000,
      complete: true,
      unallocatedBp: 0,
      overBp: 0,
    },
    split: {
      fundWeights: { AAA: 0.9 },
      direct: [],
      cash: 0.1,
      invested: 0.9,
      unallocated: 0,
    },
    funds: FUNDS,
    pendingFunds: [],
    fundsError: null,
    securities: { rows: new Map(), pending: [], error: null },
    countries: { ...COUNTRIES },
    sizes: SIZES,
    benchmark: null,
    ledger: LEDGER,
    ledgerError: null,
    ledgerMode: "worker",
    durationMs: 12,
    hasHoldings: true,
    hasEntries: true,
    complete: true,
    lens: "markets",
    setLens: () => {},
    companyId: null,
    openCompany: () => {},
    fundByTicker: docs,
    countryOf: (companyId: string) => COUNTRIES[companyId] ?? null,
  } as unknown as WorkspaceModel;
}

describe("MarketsLens linked bar and sortable tables", () => {
  it("lights bar segments, readout, and market + country rows together", () => {
    const { container } = render(<MarketsLens model={makeModel()} />);
    const usBtn = screen.getByRole("button", { name: "US" });

    fireEvent.focus(usBtn);
    expect(
      container.querySelector('.bar__seg[data-key="US"]')?.getAttribute("data-lit"),
    ).toBe("true");
    expect(
      container.querySelector('.bar__seg[data-key="DM"]')?.getAttribute("data-dim"),
    ).toBe("true");
    expect(screen.getByText(/United States: 45\.00%/)).toBeTruthy();

    const byMarketTable = screen
      .getByRole("heading", { name: "By market" })
      .closest("section")!
      .querySelector("table")!;
    expect(
      byMarketTable.querySelector('tbody tr[data-tier="US"]')?.getAttribute("data-lit"),
    ).toBe("true");
    expect(
      byMarketTable.querySelector('tbody tr[data-tier="DM"]')?.getAttribute("data-lit"),
    ).toBeNull();
  });

  it("sorts By market and By country headers cleanly with totals pinned", () => {
    render(<MarketsLens model={makeModel()} />);
    const byMarketTable = screen
      .getByRole("heading", { name: "By market" })
      .closest("section")!
      .querySelector("table")!;

    const weightBtn = within(byMarketTable).getByRole("button", { name: "Weight" });
    fireEvent.click(weightBtn);
    expect(weightBtn.closest("th")?.getAttribute("aria-sort")).toBe("descending");

    fireEvent.click(weightBtn);
    expect(weightBtn.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    const ascMarketNames = within(byMarketTable)
      .getAllByRole("row")
      .slice(1, 4)
      .map((row) => row.querySelector("th")?.textContent?.trim());
    expect(ascMarketNames).toEqual(["DM", "EM", "US"]);
    expect(byMarketTable.querySelector("tfoot th")?.textContent?.trim()).toBe("Total");

    const byCountryTable = screen
      .getByRole("heading", { name: "By country" })
      .closest("section")!
      .querySelector("table")!;
    const countryBtn = within(byCountryTable).getByRole("button", { name: "Country" });
    fireEvent.click(countryBtn);
    expect(countryBtn.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    const countryCodes = within(byCountryTable)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("th")?.textContent?.trim().split(/\s+/).pop());
    expect(countryCodes).toEqual(["GR", "JP", "PL", "TW", "US"]);
  });
});

describe("PortfolioSizeSplit standardized five-hue linked bar and sortable table", () => {
  it("renders DESIGN.md band classes, links hover/focus, and sorts By company size", () => {
    const { container } = render(<PortfolioSizeSplit ledger={LEDGER} sizes={SIZES} />);
    const html = container.innerHTML;
    expect(html).not.toContain("rampGiant");
    expect(container.querySelectorAll(".bar__seg--band-giant")).toHaveLength(3);
    expect(container.querySelectorAll(".bar__seg--band-large")).toHaveLength(3);
    expect(container.querySelectorAll(".bar__seg--band-mid")).toHaveLength(3);
    expect(container.querySelectorAll(".bar__seg--band-small")).toHaveLength(3);
    expect(container.querySelectorAll(".bar__seg--band-micro")).toHaveLength(3);

    fireEvent.focus(screen.getByRole("button", { name: "Large" }));
    expect(container.querySelectorAll('.bar__seg[data-lit="true"]')).toHaveLength(1);
    expect(container.querySelectorAll('tbody tr[data-lit="true"]')).toHaveLength(1);
    expect(screen.getByText(/Large: 15\.00%/)).toBeTruthy();

    const table = screen.getByRole("table");
    const bandBtn = within(table).getByRole("button", { name: "Band" });
    const weightBtn = within(table).getByRole("button", { name: "Weight" });
    expect(bandBtn.closest("th")?.getAttribute("aria-sort")).toBe("none");

    fireEvent.click(weightBtn);
    expect(weightBtn.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    fireEvent.click(weightBtn);
    expect(weightBtn.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    const ascBands = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("th")?.textContent?.trim());
    expect(ascBands).toEqual(["Micro", "Small", "Mid", "Large", "Giant"]);
  });
});

describe("DesignSpecimens interactive bars and sortable table", () => {
  it("links Markets + five-hue Company size specimens and sorts SortableTableSpecimen", () => {
    const { container } = render(
      <>
        <LinkedBarsSpecimen />
        <SortableTableSpecimen />
      </>,
    );
    fireEvent.focus(screen.getByRole("button", { name: "Mid" }));
    expect(container.querySelector('.bar__seg--band-mid[data-lit="true"]')).toBeTruthy();
    expect(screen.getByText(/Mid: 18\.0% \(412 companies\)/)).toBeTruthy();

    const tables = screen.getAllByRole("table");
    const companyTable = tables[tables.length - 1]!;
    const weightBtn = within(companyTable).getByRole("button", { name: "Weight" });
    fireEvent.click(weightBtn);
    expect(weightBtn.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    fireEvent.click(weightBtn);
    expect(weightBtn.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    expect(within(companyTable).getAllByRole("row")[1]?.textContent).toContain(
      "Cayman holdco",
    );
  });
});
