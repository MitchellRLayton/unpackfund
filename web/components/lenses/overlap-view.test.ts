import { describe, expect, it } from "vitest";

import { decodeComparison } from "@/lib/fragment";
import type { FundDocument, LedgerRow, LedgerSource, PortfolioEntry } from "@/lib/types";

import {
  assignFundSlots,
  bandOf,
  compareHref,
  decoratePairs,
  dominantMarkets,
  FUND_SLOTS,
  HIGH_OVERLAP_MIN,
  OVERLAP_BANDS,
  sameMarketAscending,
  STACKED_LIMIT,
  stackedCompanies,
} from "./overlap-view";

/** Every expected value below is arithmetic a person can check, not a captured run. */

function row(id: string, weight: number, sources: LedgerSource[]): LedgerRow {
  return {
    company_id: id,
    name: `Company ${id}`,
    ticker: id.toUpperCase(),
    country: null,
    weight,
    benchmark_weight: null,
    holder_count: sources.filter((source) => source.kind === "fund").length,
    held_directly: sources.some((source) => source.kind === "security"),
    sources,
  };
}

const fundSource = (ref: string, weight: number): LedgerSource => ({
  kind: "fund",
  ref,
  weight,
});

describe("bandOf", () => {
  it("puts an overlap exactly on a lower edge in the band above it", () => {
    // Half-open on the lower edge: 75% is Very high, 50% High, 20% Moderate, 0 Low.
    expect(bandOf(0.75).key).toBe("very-high");
    expect(bandOf(0.5).key).toBe("high");
    expect(bandOf(0.2).key).toBe("moderate");
    expect(bandOf(0).key).toBe("low");
  });

  it("keeps a value just under an edge in the band below it", () => {
    expect(bandOf(0.7499).key).toBe("high");
    expect(bandOf(0.4999).key).toBe("moderate");
    expect(bandOf(0.1999).key).toBe("low");
  });

  it("puts a full overlap in the top band", () => {
    expect(bandOf(1).key).toBe("very-high");
  });

  it("lists four bands, largest first, each edge below the one before it", () => {
    expect(OVERLAP_BANDS.map((band) => band.key)).toEqual([
      "very-high",
      "high",
      "moderate",
      "low",
    ]);
    expect(OVERLAP_BANDS.map((band) => band.min)).toEqual([0.75, 0.5, 0.2, 0]);
    // "Very high & high" is a pair at or above the High band's edge.
    expect(HIGH_OVERLAP_MIN).toBe(0.5);
  });
});

describe("assignFundSlots", () => {
  const fund = (key: string): Pick<PortfolioEntry, "kind" | "key"> => ({
    kind: "fund",
    key,
  });

  it("numbers funds from 1 in the order the portfolio lists them", () => {
    const slots = assignFundSlots([fund("VOO"), fund("VTI"), fund("BND")]);
    expect([...slots]).toEqual([
      ["VOO", 1],
      ["VTI", 2],
      ["BND", 3],
    ]);
  });

  it("skips stocks and cash, and a fund listed twice keeps its first slot", () => {
    const slots = assignFundSlots([
      { kind: "security", key: "AAPL" },
      fund("VOO"),
      { kind: "cash", key: "CASH" },
      fund("VTI"),
      fund("VOO"),
    ]);
    expect([...slots]).toEqual([
      ["VOO", 1],
      ["VTI", 2],
    ]);
  });

  it("wraps after eight, because only --fund-1 to --fund-8 exist", () => {
    const tickers = Array.from({ length: FUND_SLOTS + 1 }, (_, index) => `F${index}`);
    const slots = assignFundSlots(tickers.map(fund));
    expect(slots.get("F7")).toBe(8);
    expect(slots.get("F8")).toBe(1);
  });
});

describe("stackedCompanies", () => {
  it("lists only companies held by two or more funds", () => {
    const rows = [
      row("solo", 0.4, [fundSource("A", 0.4)]),
      row("pair", 0.1, [fundSource("A", 0.05), fundSource("B", 0.05)]),
    ];
    expect(stackedCompanies(rows).map((entry) => entry.row.company_id)).toEqual(["pair"]);
  });

  it("orders by funds held, then by your weight, then by company id", () => {
    const two = (id: string, weight: number) =>
      row(id, weight, [fundSource("A", weight / 2), fundSource("B", weight / 2)]);
    const three = row("t", 0.01, [
      fundSource("A", 0.004),
      fundSource("B", 0.003),
      fundSource("C", 0.003),
    ]);
    // `t` is held by three funds, so it leads despite the smallest weight. `m` outweighs
    // `b` and `a`; `a` and `b` tie on both funds and weight, so the id decides.
    const ordered = stackedCompanies([
      two("b", 0.125),
      two("m", 0.25),
      three,
      two("a", 0.125),
    ]);
    expect(ordered.map((entry) => entry.row.company_id)).toEqual(["t", "m", "a", "b"]);
  });

  it("does not depend on the order it was given", () => {
    const rows = ["x", "y", "z"].map((id) =>
      row(id, 0.1, [fundSource("A", 0.05), fundSource("B", 0.05)]),
    );
    const forward = stackedCompanies(rows).map((entry) => entry.row.company_id);
    const backward = stackedCompanies([...rows].reverse()).map(
      (entry) => entry.row.company_id,
    );
    expect(forward).toEqual(["x", "y", "z"]);
    expect(backward).toEqual(forward);
  });

  it("stops at eight by default and honours an explicit limit", () => {
    const rows = Array.from({ length: 12 }, (_, index) =>
      row(`c${String(index).padStart(2, "0")}`, 0.1, [
        fundSource("A", 0.05),
        fundSource("B", 0.05),
      ]),
    );
    expect(STACKED_LIMIT).toBe(8);
    expect(stackedCompanies(rows)).toHaveLength(8);
    expect(stackedCompanies(rows, 3)).toHaveLength(3);
  });

  it("names the funds that hold a company and leaves out a fund with no weight", () => {
    const stacked = stackedCompanies([
      row("c", 0.1, [
        fundSource("A", 0.05),
        fundSource("B", 0.05),
        fundSource("C", 0),
        { kind: "security", ref: "c", weight: 0.02 },
      ]),
    ]);
    expect(stacked[0]?.funds).toEqual(["A", "B"]);
  });
});

describe("dominantMarkets", () => {
  const countries: Record<string, string> = { us1: "US", us2: "US", ie1: "IE" };
  const countryOf = (id: string) => countries[id] ?? null;

  it("takes each fund's largest tier and its share of the fund's placed weight", () => {
    // Fund A: 0.3 + 0.1 in the US, 0.1 in Ireland (developed) → US 0.4 of 0.5 = 0.8.
    // Fund B: only Ireland → developed, share 1.
    const rows = [
      row("us1", 0.3, [fundSource("A", 0.3)]),
      row("us2", 0.1, [fundSource("A", 0.1)]),
      row("ie1", 0.3, [fundSource("A", 0.1), fundSource("B", 0.2)]),
    ];
    const markets = dominantMarkets(rows, countryOf);
    expect(markets.get("A")?.tier).toBe("US");
    expect(markets.get("A")?.share).toBeCloseTo(0.8, 12);
    expect(markets.get("B")?.tier).toBe("DM");
    expect(markets.get("B")?.share).toBe(1);
  });

  it("gives a fund with no placed country no entry, not a zero", () => {
    const markets = dominantMarkets(
      [row("unknown", 0.2, [fundSource("A", 0.2)])],
      countryOf,
    );
    expect(markets.has("A")).toBe(false);
  });

  it("ignores a stock held directly", () => {
    const markets = dominantMarkets(
      [row("us1", 0.2, [{ kind: "security", ref: "us1", weight: 0.2 }])],
      countryOf,
    );
    expect(markets.size).toBe(0);
  });
});

describe("compareHref", () => {
  it("opens /compare with each fund alone at 100%", () => {
    const href = compareHref("VOO", "VTI");
    expect(href.startsWith("/compare/#v2.")).toBe(true);
    const decoded = decodeComparison(href.slice(href.indexOf("#")));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.a).toEqual([{ ticker: "VOO", weight_bp: 10_000 }]);
    expect(decoded.b).toEqual([{ ticker: "VTI", weight_bp: 10_000 }]);
  });
});

describe("decoratePairs and sameMarketAscending", () => {
  const entries: PortfolioEntry[] = [
    { kind: "fund", key: "AAA", amount: 6000 },
    { kind: "fund", key: "BBB", amount: 4000 },
  ];
  const pairRow = (a: string, b: string, overlap: number | null) => ({
    a,
    b,
    numbers: overlap === null ? null : { overlap },
  });

  it("adds the band, the pair's share of your mix and whether the markets match", () => {
    const [pair] = decoratePairs({
      rows: [pairRow("AAA", "BBB", 0.8)],
      fundWeights: { AAA: 0.6, BBB: 0.25 },
      markets: new Map([
        ["AAA", { tier: "US" as const, share: 0.9 }],
        ["BBB", { tier: "US" as const, share: 0.7 }],
      ]),
      entries,
      fundByTicker: new Map<string, FundDocument>(),
    });
    expect(pair?.band?.key).toBe("very-high");
    expect(pair?.combined).toBeCloseTo(0.85, 12);
    expect(pair?.sameMarket).toBe(true);
    expect(pair?.feeA).toBeNull();
  });

  it("leaves a withheld pair without a band, and a missing market means not the same", () => {
    const [pair] = decoratePairs({
      rows: [pairRow("AAA", "BBB", null)],
      fundWeights: { AAA: 0.6, BBB: 0.4 },
      markets: new Map([["AAA", { tier: "US" as const, share: 1 }]]),
      entries,
      fundByTicker: new Map<string, FundDocument>(),
    });
    expect(pair?.overlap).toBeNull();
    expect(pair?.band).toBeNull();
    expect(pair?.sameMarket).toBe(false);
  });

  it("lists same-market pairs smallest overlap first and leaves out withheld ones", () => {
    const markets = new Map([
      ["A", { tier: "US" as const, share: 1 }],
      ["B", { tier: "US" as const, share: 1 }],
      ["C", { tier: "US" as const, share: 1 }],
      ["D", { tier: "DM" as const, share: 1 }],
    ]);
    const pairs = decoratePairs({
      rows: [
        pairRow("A", "B", 0.6),
        pairRow("A", "C", 0.1),
        pairRow("B", "C", null),
        pairRow("A", "D", 0.0),
      ],
      fundWeights: { A: 0.25, B: 0.25, C: 0.25, D: 0.25 },
      markets,
      entries: [],
      fundByTicker: new Map<string, FundDocument>(),
    });
    expect(
      sameMarketAscending(pairs).map((pair) => `${pair.row.a}-${pair.row.b}`),
    ).toEqual(["A-C", "A-B"]);
  });
});
