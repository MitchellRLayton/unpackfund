import { describe, expect, it } from "vitest";

import { computeSizeSplit } from "./size-split";
import type { CompanySizes, LedgerRow } from "./types";

const SIZES: CompanySizes = {
  schema_version: 2,
  kind: "sizes",
  as_of: "2026-11-29.1",
  method: "zone_percentile",
  bands: ["giant", "large", "mid", "small", "micro"],
  band_labels: {
    giant: "Giant",
    large: "Large",
    mid: "Mid",
    small: "Small",
    micro: "Micro",
  },
  caps: {
    c_0000000001: { band: "giant", basis: "ranked", pct: 0.1, zone: "us" },
    c_0000000002: { band: "large", basis: "ranked", pct: 0.5, zone: "us" },
    c_0000000003: { band: "mid", basis: "ranked", pct: 0.8, zone: "europe" },
    c_0000000004: { band: "small", basis: "ranked", pct: 0.92, zone: "japan" },
    c_0000000005: { band: "micro", basis: "below_index", zone: "us" },
    c_0000000006: { band: "giant", basis: "ranked", pct: 0.2, zone: "us" },
  },
};

function row(companyId: string, weight: number): LedgerRow {
  return {
    company_id: companyId,
    name: companyId,
    ticker: null,
    country: "US",
    weight,
    benchmark_weight: null,
    held_directly: false,
    holder_count: 1,
    sources: [],
  };
}

describe("computeSizeSplit", () => {
  it("groups positive company weights across all five size bands and separates unsized companies from cash/non-company remainder", () => {
    // 0.80 in placed stocks, 0.12 in an unsized company, 0.08 net cash/other (incl. short offset)
    const split = computeSizeSplit(
      {
        rows: [
          row("c_0000000001", 0.3),
          row("c_0000000002", 0.2),
          row("c_0000000003", 0.15),
          row("c_0000000004", 0.1),
          row("c_0000000005", 0.05),
          row("c_unplaced_01", 0.12),
          row("c_0000000006", -0.04),
        ],
      },
      SIZES,
    );

    expect(split.placedCount).toBe(5);
    expect(split.placed).toBeCloseTo(0.8, 6);
    expect(split.unsizedCompanies).toBeCloseTo(0.12, 6);
    expect(split.otherUnplaced).toBeCloseTo(0.08, 6);
    expect(split.unplaced).toBeCloseTo(0.2, 6);

    const byBand = new Map(split.rows.map((r) => [r.band, r]));
    expect(byBand.get("giant")).toMatchObject({
      label: "Giant",
      weight: 0.3,
      companies: 1,
    });
    expect(byBand.get("large")).toMatchObject({
      label: "Large",
      weight: 0.2,
      companies: 1,
    });
    expect(byBand.get("mid")).toMatchObject({ label: "Mid", weight: 0.15, companies: 1 });
    expect(byBand.get("small")).toMatchObject({
      label: "Small",
      weight: 0.1,
      companies: 1,
    });
    expect(byBand.get("micro")).toMatchObject({
      label: "Micro",
      weight: 0.05,
      companies: 1,
    });
  });
});
