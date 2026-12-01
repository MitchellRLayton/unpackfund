import { describe, expect, it } from "vitest";

import {
  EXAMPLE_DESCRIPTION,
  EXAMPLE_ENTRIES,
  EXAMPLE_LABEL,
  EXAMPLE_NAME,
  EXAMPLE_SLUG,
  EXAMPLE_TICKERS,
  isExamplePortfolio,
} from "./example";

describe("the worked example (The Reddit Special)", () => {
  it("carries the exact metadata and disclaimer label", () => {
    expect(EXAMPLE_SLUG).toBe("reddit-special");
    expect(EXAMPLE_NAME).toBe("The Reddit Special");
    expect(EXAMPLE_DESCRIPTION).toBe(
      "Seven popular US ETFs that look diversified. X-Ray shows how much of it is the same handful of mega-cap tech stocks — and zero international exposure.",
    );
    expect(EXAMPLE_LABEL).toBe("Example portfolio, not a recommendation.");
  });

  it("names each holding once, as a fund, in the specified order", () => {
    const keys = EXAMPLE_ENTRIES.map((entry) => entry.key);
    expect(keys).toEqual(["VOO", "QQQM", "SCHG", "VGT", "SCHD", "VTI", "SMH"]);
    expect(keys).toEqual(EXAMPLE_TICKERS);
    expect(new Set(keys).size).toBe(keys.length);
    expect(EXAMPLE_ENTRIES.every((entry) => entry.kind === "fund")).toBe(true);
  });

  it("weights sum to 100.00% (10,000 basis points)", () => {
    expect(EXAMPLE_ENTRIES.map((entry) => entry.amount)).toEqual([
      3_000, 2_000, 1_500, 1_000, 1_000, 1_000, 500,
    ]);
    const total = EXAMPLE_ENTRIES.reduce((sum, entry) => sum + entry.amount, 0);
    expect(total).toBe(10_000);
  });
});

describe("isExamplePortfolio", () => {
  it("recognises the example the empty state loads", () => {
    expect(isExamplePortfolio("bp", EXAMPLE_ENTRIES)).toBe(true);
  });

  it("stops recognising it the moment an amount changes", () => {
    const changed = EXAMPLE_ENTRIES.map((entry, index) =>
      index === 0 ? { ...entry, amount: entry.amount + 1 } : entry,
    );
    expect(isExamplePortfolio("bp", changed)).toBe(false);
  });

  it("stops recognising it when the rows are reordered", () => {
    const reversed = [...EXAMPLE_ENTRIES].reverse();
    expect(isExamplePortfolio("bp", reversed)).toBe(false);
  });

  it("stops recognising it for a different seven funds at the same weights", () => {
    const other = EXAMPLE_ENTRIES.map((entry, index) => ({
      ...entry,
      key: ["VXUS", "BND", "AVUV", "IJS", "IWN", "VEA", "VWO"][index] ?? entry.key,
    }));
    expect(isExamplePortfolio("bp", other)).toBe(false);
  });

  it("stops recognising it in dollar mode, where the amounts mean something else", () => {
    expect(isExamplePortfolio("usd", EXAMPLE_ENTRIES)).toBe(false);
  });

  it("stops recognising it when a row is added or removed", () => {
    expect(isExamplePortfolio("bp", EXAMPLE_ENTRIES.slice(0, 6))).toBe(false);
    expect(
      isExamplePortfolio("bp", [
        ...EXAMPLE_ENTRIES,
        { kind: "fund", key: "VXUS", amount: 0 },
      ]),
    ).toBe(false);
  });
});
