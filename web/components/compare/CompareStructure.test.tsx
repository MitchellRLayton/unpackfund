import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { decodeComparison, decodePortfolio } from "@/lib/fragment";
import { writeComparison } from "@/lib/fragment-store";
import type { CompanySizes, FundDocument, Holding, SizeBand } from "@/lib/types";

import { CompareSurface } from "./CompareSurface";

/**
 * The page's shape once both mixes are whole: builders folded into one line, one blend
 * driving three places, companies folded last. `CompareSurface.test.tsx` keeps the
 * refusals and the numbers; this file mocks a release that also carries company sizes.
 */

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

function fundDocument(ticker: string): FundDocument {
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
    holdings: (HOLDINGS[ticker] ?? [["alpha", 10_000]]).map(
      ([company_id, weight_bp]): Holding => ({
        company_id: String(company_id),
        name: `${company_id} Inc`,
        ticker: null,
        asset_cat: "equity",
        weight_bp: Number(weight_bp),
      }),
    ),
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

// Hoisted and stable, as the real hooks are: the same object on every render.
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
  writeComparison([], []);
});

const whole = () =>
  writeComparison(
    [{ ticker: "AAA", weight_bp: 10_000 }],
    [{ ticker: "BBB", weight_bp: 10_000 }],
  );

const builders = () => screen.queryByRole("region", { name: "Mix A" });

describe("two whole mixes", () => {
  it("says them in one line, with the companies folded and counted", () => {
    whole();
    const { container } = render(<CompareSurface />);

    expect(builders()).toBeNull();
    expect(screen.getByText("(AAA 100%)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Swap" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Share" })).toHaveLength(1);

    const summary = screen.getByText(/Inspect company-by-company holdings/);
    // alpha is shared; beta is only in A; gamma only in B.
    expect(summary.textContent).toBe(
      "Inspect company-by-company holdings (1 shared · 1 only in A · 1 only in B)",
    );
    expect((summary.closest("details") as HTMLDetailsElement).open).toBe(false);

    // Structure leads: markets, size, footprint, blend, anatomy, scorecard.
    const titles = [...container.querySelectorAll("h2.panel__title")].map(
      (title) => title.textContent,
    );
    expect(titles).toEqual([
      "Markets",
      "Company size",
      "Market × Size footprint",
      "Blend Lab — combine both mixes",
      "Overlap anatomy",
      "Structural scorecard",
    ]);
  });

  it("swaps the sides from the mix line", () => {
    whole();
    render(<CompareSurface />);

    fireEvent.click(screen.getByRole("button", { name: "Swap" }));

    const decoded = decodeComparison(window.location.hash);
    expect(decoded.ok && decoded.a.map((item) => item.ticker)).toEqual(["BBB"]);
  });
});

describe("the builders", () => {
  it("stay open while a mix is brought to 100%, until the visitor folds them", () => {
    writeComparison(
      [{ ticker: "AAA", weight_bp: 8_800 }],
      [{ ticker: "BBB", weight_bp: 10_000 }],
    );
    render(<CompareSurface />);

    const column = screen.getByRole("region", { name: "Mix A" });
    fireEvent.click(within(column).getByRole("button", { name: "Scale to 100%" }));

    expect(builders()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide mix editor" }));
    expect(builders()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit mixes" }));
    expect(builders()).not.toBeNull();
  });
});

describe("the blend", () => {
  it("drives the footprint, the scorecard and the X-Ray link together", () => {
    whole();
    render(<CompareSurface />);

    const lab = screen.getByRole("region", { name: "Blend Lab — combine both mixes" });
    fireEvent.click(within(lab).getByRole("button", { name: "75/25" }));

    const scorecard = screen.getByRole("region", { name: "Structural scorecard" });
    expect(
      within(scorecard).getByRole("columnheader", { name: "75/25 blend" }),
    ).toBeTruthy();

    const footprint = screen.getByRole("region", { name: "Market × Size footprint" });
    fireEvent.click(within(footprint).getByRole("button", { name: "Blend (75/25)" }));
    // US giant is alpha alone: 0.75 × 60% + 0.25 × 20%.
    expect(within(footprint).getByRole("row", { name: /^US/ }).textContent).toContain(
      "50.00%",
    );

    const link = within(lab).getByRole("link", { name: "Open 75/25 blend in X-Ray →" });
    const decoded = decodePortfolio((link.getAttribute("href") ?? "").replace(/^\//, ""));
    expect(decoded.ok && decoded.portfolio.entries).toEqual([
      { kind: "fund", key: "AAA", amount: 7_500 },
      { kind: "fund", key: "BBB", amount: 2_500 },
    ]);

    fireEvent.change(within(lab).getByRole("slider"), { target: { value: "20" } });
    expect(
      within(scorecard).getByRole("columnheader", { name: "20/80 blend" }),
    ).toBeTruthy();
    expect(within(footprint).getByRole("button", { name: "Blend (20/80)" })).toBeTruthy();
  });

  it("can be taken out of the scorecard", () => {
    whole();
    render(<CompareSurface />);

    const scorecard = screen.getByRole("region", { name: "Structural scorecard" });
    const toggle = within(scorecard).getByRole("button", { name: "Show 50/50 blend" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(
      within(scorecard).queryByRole("columnheader", { name: "50/50 blend" }),
    ).toBeNull();
  });
});

describe("fees on a comparison", () => {
  afterEach(() => h.documents.clear());

  const NOTE = /Each fee is the one stated for the share class entered/;

  it("says nothing about classes when no document carries a fee", () => {
    h.documents.clear();
    whole();
    render(<CompareSurface />);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("says whose fee is shown, beside how much of each mix it covers", () => {
    for (const [ticker, net] of [
      ["AAA", 0.001],
      ["BBB", 0.005],
    ] as const) {
      h.documents.set(ticker, {
        ...fundDocument(ticker),
        fees: {
          classes: {
            [ticker]: {
              class_id: null,
              total: net,
              net,
              waiver: null,
              basis: "stated-net",
              prospectus_date: "2026-04-01",
              filed_at: "2026-04-01",
              form: "497K",
              source_url: "https://www.sec.gov/",
            },
          },
        },
      } satisfies FundDocument);
    }
    whole();
    render(<CompareSurface />);

    expect(screen.getByText(NOTE)).toBeTruthy();
    // 0.10 − 0.50 = −0.40; each mix is one fund with a stated fee.
    expect(
      screen.getByText("Diff -0.40% · known for 100.0% vs 100.0% of fund weight"),
    ).toBeTruthy();
  });
});

describe("the empty page", () => {
  it("loads an example comparison into the link", () => {
    render(<CompareSurface />);

    fireEvent.click(screen.getByRole("button", { name: "Load VTI + VXUS vs VT" }));

    const decoded = decodeComparison(window.location.hash);
    expect(decoded.ok && decoded.a).toEqual([
      { ticker: "VTI", weight_bp: 6_000 },
      { ticker: "VXUS", weight_bp: 4_000 },
    ]);
    expect(decoded.ok && decoded.b).toEqual([{ ticker: "VT", weight_bp: 10_000 }]);
    expect(builders()).toBeNull();
  });
});
