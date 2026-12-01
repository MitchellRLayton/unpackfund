/**
 * The one worked example: "The Reddit Special" — seven popular US ETFs whose
 * look-through lands heavily in the same mega-cap tech names with zero ex-US exposure.
 *
 * The empty state has to answer "what does this do?" without a screenshot, and the only
 * honest way to answer it is to show a portfolio the app can actually read. So this is a
 * real one — seven funds the release publishes — written as ordinary entries and rendered
 * by the same components as anything the visitor types. Nothing about it is special-cased
 * downstream; the example is only special on this screen.
 */

import type { PortfolioEntry } from "@/lib/types";

export const EXAMPLE_SLUG = "reddit-special";

export const EXAMPLE_NAME = "The Reddit Special";

export const EXAMPLE_DESCRIPTION =
  "Seven popular US ETFs that look diversified. X-Ray shows how much of it is the same handful of mega-cap tech stocks — and zero international exposure.";

/**
 * The label that must appear wherever the example does. Pinned by a test: it is the line
 * that keeps an illustration from reading as a suggestion, so it is a constant rather
 * than three hand-typed copies.
 */
export const EXAMPLE_LABEL = "Example portfolio, not a recommendation.";

/**
 * The worked example's exact holdings in basis points, summing to 10,000 (100.00%):
 * VOO 30%, QQQM 20%, SCHG 15%, VGT 10%, SCHD 10%, VTI 10%, SMH 5%.
 */
export const EXAMPLE_ENTRIES: readonly PortfolioEntry[] = [
  { kind: "fund", key: "VOO", amount: 3_000 },
  { kind: "fund", key: "QQQM", amount: 2_000 },
  { kind: "fund", key: "SCHG", amount: 1_500 },
  { kind: "fund", key: "VGT", amount: 1_000 },
  { kind: "fund", key: "SCHD", amount: 1_000 },
  { kind: "fund", key: "VTI", amount: 1_000 },
  { kind: "fund", key: "SMH", amount: 500 },
];

/**
 * The seven funds, in the order the example shows them.
 *
 * Derived directly from `EXAMPLE_ENTRIES` so tickers and amounts cannot drift apart.
 */
export const EXAMPLE_TICKERS: string[] = EXAMPLE_ENTRIES.map((entry) => entry.key);

/**
 * Whether a portfolio *is* the example, exactly.
 *
 * Deriving it from the entries rather than from a flag is what makes the "Example"
 * qualifier survive a reload: the fragment holds the holdings, not the history of where
 * they came from. The moment an amount, a row, its order or the mode changes, the label
 * is gone — which is correct, because the portfolio is no longer the example.
 */
export function isExamplePortfolio(
  mode: string,
  entries: readonly { kind: string; key: string; amount: number }[],
): boolean {
  if (mode !== "bp" || entries.length !== EXAMPLE_ENTRIES.length) return false;
  return EXAMPLE_ENTRIES.every((expected, index) => {
    const actual = entries[index];
    return (
      actual !== undefined &&
      actual.kind === expected.kind &&
      actual.key === expected.key &&
      actual.amount === expected.amount
    );
  });
}
