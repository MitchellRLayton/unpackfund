import { describe, expect, it } from "vitest";

import { buildLedger } from "./aggregate";
import { applyExposure } from "./exposure";
import type { FundDocument, Holding } from "./types";

/**
 * Hand-worked, and the same fund the pipeline's `test_exposure.py` works out on paper
 * (net assets 1,000,000): Apple 5% direct + 40% long swap − 5% short swap = 40%, Alphabet
 * 5% direct + 50% long swap = 55%, T-bills 90.8% as collateral. The two suites must agree
 * on 4,000 bp and 5,500 bp, because the pipeline's reverse index and this loader are two
 * renderings of one selector.
 */
const filed: Holding[] = [
  {
    company_id: "c_aapl",
    name: "Apple Inc",
    ticker: "AAPL",
    asset_cat: "equity",
    weight_bp: 500,
  },
  {
    company_id: "c_googl",
    name: "Alphabet Inc.",
    ticker: "GOOGL",
    asset_cat: "equity",
    weight_bp: 500,
  },
  {
    company_id: null,
    name: "TREASURY BILL",
    ticker: null,
    asset_cat: "debt",
    weight_bp: 9080,
  },
  {
    company_id: null,
    name: "APPLE SWAP A",
    ticker: null,
    asset_cat: "derivative",
    weight_bp: 100,
  },
];

function swapFund(withExposure: boolean): FundDocument {
  return {
    schema_version: 1,
    ticker: "SWAP",
    fund_id: "S1",
    name: "Swap Test ETF",
    issuer: "Issuer",
    as_of: "2026-06-30",
    filed_at: "2026-08-28",
    lag_days: 59,
    source: "SEC N-PORT",
    source_url: "https://www.sec.gov/x",
    coverage_pct: 11.2,
    holdings: filed,
    metrics: { hhi: 0.5, hhi_pct2: 5000, effective_n: 2, top10_pct: 10 },
    warnings: ["cash_or_derivative"],
    ...(withExposure
      ? {
          exposure: {
            method: "single_name_swap_v1",
            basis: "nav",
            leverage: 0.95,
            swap_rows_placed: 3,
            swap_rows_unplaced: 0,
            notional_placed_bp: 8500,
            gross_notional_bp: 9500,
            collateral_bp: 9080,
            unattributed_bp: 0,
            unplaced_notional_bp: 0,
            coverage_pct: 100,
            // 0.4² + 0.55² = 0.4625; 1 / 0.4625 = 2.162162; top-10 = 95.0
            metrics: {
              hhi: 0.4625,
              hhi_pct2: 4625,
              effective_n: 2.162162,
              top10_pct: 95,
            },
            holdings: [
              {
                company_id: "c_googl",
                name: "Alphabet Inc.",
                ticker: "GOOGL",
                weight_bp: 5500,
                direct_bp: 500,
                swap_bp: 5000,
              },
              {
                company_id: "c_aapl",
                name: "Apple Inc",
                ticker: "AAPL",
                weight_bp: 4000,
                direct_bp: 500,
                swap_bp: 3500,
              },
            ],
          },
        }
      : {}),
  };
}

describe("applyExposure", () => {
  it("returns the very same object when the fund has no exposure view", () => {
    const plain = swapFund(false);
    expect(applyExposure(plain)).toBe(plain);
  });

  it("builds a fixture whose every row reconciles: weight = direct + swap", () => {
    for (const row of swapFund(true).exposure?.holdings ?? []) {
      expect(row.weight_bp).toBe(row.direct_bp + row.swap_bp);
    }
  });

  it("makes the exposure rows the fund's holdings and keeps the filed rows", () => {
    const fund = applyExposure(swapFund(true));
    expect(fund.holdings.map((h) => [h.company_id, h.weight_bp])).toEqual([
      ["c_googl", 5500],
      ["c_aapl", 4000],
    ]);
    expect(fund.as_filed_holdings).toBe(filed);
    expect(fund.coverage_pct).toBe(100);
    expect(fund.metrics.effective_n).toBe(2.162162);
    // categories still sum to the published vector (ADR-0016)
    expect(Object.values(fund.categories ?? {}).reduce((a, b) => a + b, 0)).toBe(9500);
    expect(fund.warnings).not.toContain("cash_or_derivative");
  });

  it("moves the portfolio ledger: 100% in the fund is 40% Apple, not 5%", () => {
    const asFiled = buildLedger({ funds: [swapFund(false)], weights: { SWAP: 1 } });
    const exposed = buildLedger({
      funds: [applyExposure(swapFund(true))],
      weights: { SWAP: 1 },
    });
    const weight = (ledger: ReturnType<typeof buildLedger>, id: string) =>
      ledger.rows.find((row) => row.company_id === id)?.weight;
    expect(weight(asFiled, "c_aapl")).toBeCloseTo(0.05, 12);
    expect(weight(exposed, "c_aapl")).toBeCloseTo(0.4, 12);
    expect(weight(exposed, "c_googl")).toBeCloseTo(0.55, 12);
    // concentration is derived from the summed exposure: 0.4² + 0.55² = 0.4625
    expect(exposed.metrics.hhi).toBeCloseTo(0.4625, 12);
  });
});
