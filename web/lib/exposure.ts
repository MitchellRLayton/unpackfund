/**
 * The one place the browser decides which vector a fund contributes (ADR-0032).
 *
 * A fund whose filing held companies partly through total return swaps publishes an
 * `exposure` block: the notional of each single-name swap counted against that company,
 * beside the shares the fund owns. The pipeline has the same rule in `artifact.company_rows`;
 * the two are held to each other by a fixture on both sides, so the ledger, overlap,
 * concentration and the reverse X-Ray cannot disagree about which vector wins.
 *
 * It runs once, at load. Everything downstream keeps reading `fund.holdings`,
 * `fund.coverage_pct` and `fund.metrics`, and gets the exposure view when there is one and
 * the filed vector when there is not. A document without `exposure` is returned **as the
 * same object**, so the overwhelming case costs nothing and changes nothing.
 */

import type { AssetCategory, FundDocument, Holding } from "./types";

const CATEGORIES: AssetCategory[] = [
  "equity",
  "debt",
  "cash",
  "derivative",
  "fund",
  "other",
];

export function applyExposure(fund: FundDocument): FundDocument {
  const view = fund.exposure;
  if (!view || !Array.isArray(view.holdings) || view.holdings.length === 0) return fund;

  const holdings: Holding[] = view.holdings.map((row) => ({
    company_id: row.company_id,
    name: row.name,
    ticker: row.ticker,
    asset_cat: "equity",
    weight_bp: row.weight_bp,
    identified: true,
  }));
  const total = holdings.reduce((sum, row) => sum + row.weight_bp, 0);

  const categories = Object.fromEntries(
    CATEGORIES.map((name) => [name, name === "equity" ? total : 0]),
  ) as Record<AssetCategory, number>;
  const coverageByCat = Object.fromEntries(
    CATEGORIES.map((name) => [name, name === "equity" ? view.coverage_pct : null]),
  ) as Record<AssetCategory, number | null>;

  return {
    ...fund,
    as_filed_holdings: fund.holdings,
    holdings,
    coverage_pct: view.coverage_pct,
    metrics: view.metrics,
    categories,
    coverage_by_cat: coverageByCat,
    identified_pct: view.coverage_pct,
    identified_by_cat: coverageByCat,
    warnings: fund.warnings.filter((code) => code !== "cash_or_derivative"),
  };
}
