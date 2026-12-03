import { describe, expect, it } from "vitest";

import { top10WeightPct } from "@/lib/effective-holdings-view";
import { decodePortfolio } from "@/lib/fragment";
import { buildOverlap } from "@/lib/overlap";
import type {
  CompanyCountryMaps,
  CompanySizes,
  FundDocument,
  FundWeight,
  Holding,
  SizeBand,
} from "@/lib/types";

import { buildCompareProfile, computeBlend, mixShortLabel } from "./compare-metrics";

/**
 * Every expected number here is arithmetic a reader can redo on paper
 * (`lookthrough-math-and-qa` §8), written beside the assertion. Nothing is a captured
 * snapshot.
 */

function holding(
  companyId: string | null,
  weightBp: number,
  filedCountry?: string,
): Holding {
  return {
    company_id: companyId,
    name: companyId ?? "Unnamed security",
    ticker: null,
    asset_cat: "equity",
    weight_bp: weightBp,
    ...(filedCountry ? { filed_country: filedCountry } : {}),
  };
}

function fund(
  ticker: string,
  holdings: Holding[],
  options: { asOf?: string; fee?: number; lookthrough?: boolean } = {},
): FundDocument {
  return {
    schema_version: 3,
    ticker,
    fund_id: `f_${ticker}`,
    name: `${ticker} Fund`,
    issuer: "Test Issuer",
    as_of: options.asOf ?? "2026-06-30",
    filed_at: "2026-09-04",
    lag_days: 4,
    source: "N-PORT",
    source_url: "https://www.sec.gov/",
    coverage_pct: 100,
    holdings,
    // The document's own metrics are not read by anything under test.
    metrics: { hhi: 0, hhi_pct2: 0, effective_n: 0, top10_pct: 0 },
    warnings: [],
    ...(options.fee === undefined
      ? {}
      : {
          fees: {
            classes: {
              [ticker]: {
                class_id: null,
                total: options.fee,
                net: options.fee,
                waiver: null,
                basis: "stated-net" as const,
                prospectus_date: "2026-04-01",
                filed_at: "2026-04-01",
                form: "497K",
                source_url: "https://www.sec.gov/",
              },
            },
          },
        }),
    ...(options.lookthrough
      ? { lookthrough: {} as NonNullable<FundDocument["lookthrough"]> }
      : {}),
  };
}

const COUNTRIES: CompanyCountryMaps = {
  // Taiwan is emerging under MSCI, the default convention.
  companies: { alpha: "US", beta: "CH", gamma: "TW", delta: "US" },
  contested: {},
};

function sizesOf(bands: Record<string, SizeBand>): CompanySizes {
  return {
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
    caps: Object.fromEntries(
      Object.entries(bands).map(([id, band]) => [
        id,
        { band, basis: "ranked" as const, zone: "test" },
      ]),
    ),
  };
}

const SIZES = sizesOf({ alpha: "giant", beta: "large", gamma: "small", delta: "micro" });

/** X: alpha 50, beta 30, gamma 20. */
const X = fund("XXX", [
  holding("alpha", 5000),
  holding("beta", 3000),
  holding("gamma", 2000),
]);
/** Y: alpha 15, gamma 40, delta 25, and 20 in a security no company claims (Japan). */
const Y = fund(
  "YYY",
  [
    holding("alpha", 1500),
    holding("gamma", 4000),
    holding("delta", 2500),
    holding(null, 2000, "JP"),
  ],
  { asOf: "2026-08-31" },
);

const whole = (ticker: string): FundWeight[] => [{ ticker, weight_bp: 10_000 }];

function compare(
  fundsA: FundDocument[],
  fundsB: FundDocument[],
  entriesA: FundWeight[] = whole(fundsA[0]!.ticker),
  entriesB: FundWeight[] = whole(fundsB[0]!.ticker),
  sizes: CompanySizes | null = SIZES,
  countries: CompanyCountryMaps | null = COUNTRIES,
) {
  const weights = (entries: FundWeight[]) =>
    Object.fromEntries(entries.map((entry) => [entry.ticker, entry.weight_bp]));
  const overlap = buildOverlap({
    a: { funds: fundsA, weightsBp: weights(entriesA) },
    b: { funds: fundsB, weightsBp: weights(entriesB) },
  });
  const input = { overlap, entriesA, entriesB, fundsA, fundsB, sizes };
  const profile = buildCompareProfile({ ...input, countries });
  const blend = (alphaPct: number) => computeBlend({ ...input, profile, alphaPct });
  return { overlap, profile, blend };
}

describe("mixShortLabel", () => {
  it("names one fund, two funds, and counts three or more", () => {
    expect(mixShortLabel(whole("VOO"), "A")).toBe("VOO");
    expect(
      mixShortLabel(
        [
          { ticker: "VTI", weight_bp: 6000 },
          { ticker: "VXUS", weight_bp: 4000 },
        ],
        "A",
      ),
    ).toBe("VTI + VXUS");
    expect(
      mixShortLabel(
        ["VTI", "VXUS", "BND"].map((ticker) => ({ ticker, weight_bp: 3333 })),
        "B",
      ),
    ).toBe("Mix B (3 funds)");
    expect(mixShortLabel([], "B")).toBe("Mix B");
  });

  it("falls back to the side names when both mixes would be called the same", () => {
    const { profile } = compare([X], [X]);
    expect([profile.a.label, profile.b.label]).toEqual(["Mix A", "Mix B"]);
  });
});

describe("buildCompareProfile", () => {
  const { profile } = compare([X], [Y]);

  it("computes overlap and active share over traced companies", () => {
    // min(50,15) + min(20,40) = 15 + 20 = 35.
    expect(profile.overlapPct).toBeCloseTo(0.35, 12);
    // ½ (|50−15| + |30−0| + |20−40| + |0−25|) = ½ (35 + 30 + 20 + 25) = 55.
    expect(profile.activeShare).toBeCloseTo(0.55, 12);
    expect(profile.sharedCount).toBe(2);
    expect(profile.onlyACount).toBe(1);
    expect(profile.onlyBCount).toBe(1);
    expect(profile.unionCount).toBe(4);
  });

  it("reads the markets exactly as the Markets lens does, unmapped securities included", () => {
    // A: US alpha 50; DM beta (CH) 30; EM gamma (TW) 20.
    expect(profile.a.markets?.byTier.US).toBeCloseTo(0.5, 12);
    expect(profile.a.markets?.byTier.DM).toBeCloseTo(0.3, 12);
    expect(profile.a.markets?.byTier.EM).toBeCloseTo(0.2, 12);
    // B: US 15 + 25 = 40; DM the 20 filed in Japan; EM 40.
    expect(profile.b.markets?.byTier.US).toBeCloseTo(0.4, 12);
    expect(profile.b.markets?.byTier.DM).toBeCloseTo(0.2, 12);
    expect(profile.b.markets?.byTier.EM).toBeCloseTo(0.4, 12);
    expect(profile.b.markets?.placed).toBeCloseTo(1, 12);
    // Non-US = DM + EM.
    expect(profile.a.nonUs).toBeCloseTo(0.5, 12);
    expect(profile.b.nonUs).toBeCloseTo(0.6, 12);
    // A: US, CH, TW. B: US, TW, JP.
    expect(profile.a.countryCount).toBe(3);
    expect(profile.b.countryCount).toBe(3);
    // CH +30; JP −20 and TW −20 tie and sort by code; US +10.
    expect(profile.countryShifts.map((row) => row.code)).toEqual([
      "CH",
      "JP",
      "TW",
      "US",
    ]);
    expect(profile.countryShifts[0]?.delta).toBeCloseTo(0.3, 12);
  });

  it("places a company by the contested answer when the vote declined", () => {
    const { profile: contested } = compare([X], [Y], whole("XXX"), whole("YYY"), SIZES, {
      companies: { alpha: "US", gamma: "TW", delta: "US" },
      contested: { beta: "CH" },
    });
    expect(contested.a.markets?.byTier.DM).toBeCloseTo(0.3, 12);
    expect(contested.footprint?.cells.DM.large.a).toBeCloseTo(0.3, 12);
  });

  it("splits size over the whole mix and rolls up the two ends", () => {
    // A: giant 50, large 30, small 20. B: giant 15, small 40, micro 25, unplaced 20.
    expect(profile.a.giantLarge).toBeCloseTo(0.8, 12);
    expect(profile.a.midMicro).toBeCloseTo(0.2, 12);
    expect(profile.b.giantLarge).toBeCloseTo(0.15, 12);
    // 40 + 25 = 65.
    expect(profile.b.midMicro).toBeCloseTo(0.65, 12);
    expect(profile.b.size?.unplaced).toBeCloseTo(0.2, 12);
  });

  it("fills the market by size footprint and its totals", () => {
    const footprint = profile.footprint!;
    expect(footprint.cells.US.giant).toMatchObject({ a: 0.5, b: 0.15 });
    expect(footprint.cells.US.giant.delta).toBeCloseTo(0.35, 12);
    expect(footprint.cells.DM.large.a).toBeCloseTo(0.3, 12);
    expect(footprint.cells.EM.small.delta).toBeCloseTo(-0.2, 12);
    expect(footprint.cells.US.micro.b).toBeCloseTo(0.25, 12);
    // US row: A 50; B 15 + 25 = 40.
    expect(footprint.rowTotals.US.a).toBeCloseTo(0.5, 12);
    expect(footprint.rowTotals.US.b).toBeCloseTo(0.4, 12);
    expect(footprint.colTotals.small.b).toBeCloseTo(0.4, 12);
    // The Japanese security has a market but no company, so no size: outside the matrix.
    expect(footprint.placedA).toBeCloseTo(1, 12);
    expect(footprint.placedB).toBeCloseTo(0.8, 12);
    expect(footprint.unplacedB).toBeCloseTo(0.2, 12);
    expect(footprint.maxCellWeight).toBeCloseTo(0.5, 12);
    expect(footprint.maxAbsDelta).toBeCloseTo(0.35, 12);
    expect(profile.footprintSummary).toBe(
      "Largest cells: XXX US Giant (50.0%), YYY EM Small (40.0%) · Biggest shift: US Giant (+35.00%).",
    );
  });

  it("counts concentration over the matched companies", () => {
    // A: shares 50, 30, 20 → HHI .25 + .09 + .04 = .38.
    expect(profile.a.hhi).toBeCloseTo(0.38, 12);
    expect(profile.a.effective.core).toBeCloseTo(1 / 0.38, 10);
    // B: 15, 40, 25 over a matched 80 → .1875, .5, .3125.
    expect(profile.b.hhi).toBeCloseTo(0.1875 ** 2 + 0.5 ** 2 + 0.3125 ** 2, 12);
    expect(profile.breadth?.broader).toBe("same");
    expect(profile.a.top1?.weight).toBeCloseTo(0.5, 12);
    // Half of A is its first company; B's first (40 of 80) is also exactly half.
    expect(profile.a.k50).toBe(1);
  });

  it("sums the top 10, 25 and 50 as shares of the whole mix", () => {
    // 60 companies: 10 × 3.00%, 15 × 1.90%, 25 × 1.30%, 10 × 0.90% = 100%.
    const ladder = [
      ...Array<number>(10).fill(300),
      ...Array<number>(15).fill(190),
      ...Array<number>(25).fill(130),
      ...Array<number>(10).fill(90),
    ];
    const wide = fund(
      "WIDE",
      ladder.map((bp, index) => holding(`co${String(index).padStart(2, "0")}`, bp)),
    );
    const { profile: broad, overlap } = compare([wide], [X]);
    expect(broad.a.top10).toBeCloseTo(0.3, 10);
    // 30 + 15 × 1.9 = 58.5.
    expect(broad.a.top25).toBeCloseTo(0.585, 10);
    // 58.5 + 25 × 1.3 = 91.
    expect(broad.a.top50).toBeCloseTo(0.91, 10);
    expect(broad.a.top10).toBeCloseTo(top10WeightPct(overlap.ledgerA.rows)! / 100, 12);
    // 30% after ten; 20 more points need 20 / 1.9 = 10.5 → 11 more.
    expect(broad.a.k50).toBe(21);
    expect(broad.breadth?.broader).toBe("A");
  });

  it("lists the largest market, size, breadth and fee differences", () => {
    const priced = (document: FundDocument, fee: number) =>
      fund(document.ticker, document.holdings, { fee });
    const { profile: priceful } = compare([priced(X, 0.001)], [priced(Y, 0.005)]);
    expect(priceful.highlights.map((item) => item.id)).toEqual([
      "market",
      "size",
      "breadth",
      "fee",
    ]);
    // EM: 20 − 40.
    expect(priceful.highlights[0]).toMatchObject({
      label: "EM exposure shift",
      value: "-20.00%",
    });
    expect(priceful.highlights[1]).toMatchObject({
      label: "Giant-cap shift",
      value: "+35.00%",
    });
    expect(priceful.highlights[3]?.value).toBe("0.10% vs 0.50%");
    expect(priceful.feeDelta).toBeCloseTo(-0.004, 12);
  });

  it("prints the share of fund weight each fee average covers", () => {
    // A: XXX at 0.10% is 66.66% of the mix; NONE states no fee. The average is XXX's
    // alone, 0.10%, and 66.66% known prints truncated as 66.6%. B: YYY at 0.50%, whole.
    const { profile: mixed } = compare(
      [fund("XXX", X.holdings, { fee: 0.001 }), fund("NONE", X.holdings)],
      [fund("YYY", Y.holdings, { fee: 0.005 })],
      [
        { ticker: "XXX", weight_bp: 6666 },
        { ticker: "NONE", weight_bp: 3334 },
      ],
      whole("YYY"),
    );
    expect(mixed.highlights.find((item) => item.id === "fee")).toMatchObject({
      value: "0.10% vs 0.50%",
      // 0.10 − 0.50 = −0.40.
      detail: "Diff -0.40% · known for 66.6% vs 100.0% of fund weight",
    });
  });

  it("states no fee when no document carries one", () => {
    expect(profile.a.fee).toBeNull();
    expect(profile.feeDelta).toBeNull();
    expect(profile.highlights.some((item) => item.id === "fee")).toBe(false);
  });

  it("marks a mix that holds a flattened fund of funds, and its oldest filing", () => {
    const { profile: nested } = compare(
      [fund("FOF", X.holdings, { lookthrough: true })],
      [Y],
    );
    expect(nested.a.flattened).toBe(true);
    expect(nested.b.flattened).toBe(false);
    expect(profile.oldestOverall).toBe("2026-06-30");
    expect(profile.b.oldest).toBe("2026-08-31");
  });

  it("leaves markets and footprint absent without a country map", () => {
    const { profile: unplaced } = compare(
      [X],
      [Y],
      whole("XXX"),
      whole("YYY"),
      SIZES,
      null,
    );
    expect(unplaced.a.markets).toBeNull();
    expect(unplaced.marketRows).toEqual([]);
    expect(unplaced.footprint).toBeNull();
    expect(unplaced.a.nonUs).toBeNull();
    expect(unplaced.a.size).not.toBeNull();
  });
});

describe("computeBlend", () => {
  const { overlap, profile, blend } = compare([X], [Y]);
  const quarter = blend(25);

  it("interpolates markets, size and footprint exactly", () => {
    expect(quarter.alphaPct).toBe(25);
    expect(quarter.betaPct).toBe(75);
    // US .25×50 + .75×40 = 42.5; DM .25×30 + .75×20 = 22.5; EM .25×20 + .75×40 = 35.
    expect(quarter.markets?.byTier.US).toBeCloseTo(0.425, 12);
    expect(quarter.markets?.byTier.DM).toBeCloseTo(0.225, 12);
    expect(quarter.markets?.byTier.EM).toBeCloseTo(0.35, 12);
    expect(quarter.nonUs).toBeCloseTo(0.575, 12);
    expect(quarter.countryCount).toBe(4);
    // Companies: alpha 23.75, beta 7.5, gamma 35, delta 18.75.
    expect(quarter.size?.rows.map((row) => row.weight)).toEqual([
      expect.closeTo(0.2375, 12),
      expect.closeTo(0.075, 12),
      0,
      expect.closeTo(0.35, 12),
      expect.closeTo(0.1875, 12),
    ]);
    expect(quarter.giantLarge).toBeCloseTo(0.3125, 12);
    expect(quarter.midMicro).toBeCloseTo(0.5375, 12);
    expect(quarter.footprint?.cells.US.giant).toBeCloseTo(0.2375, 12);
    expect(quarter.footprint?.cells.US.micro).toBeCloseTo(0.1875, 12);
    expect(quarter.footprint?.rowTotals.US).toBeCloseTo(0.425, 12);
    expect(quarter.footprint?.placed).toBeCloseTo(0.85, 12);
    expect(quarter.footprint?.maxCell).toBeCloseTo(0.35, 12);
    // .25 × 100% + .75 × 80%.
    expect(quarter.coverage).toBeCloseTo(0.85, 12);
    expect(quarter.oldest).toBe("2026-06-30");
  });

  it("recomputes concentration over the blended companies", () => {
    // Shares of a matched 85: 23.75, 7.5, 35, 18.75.
    const hhi = (0.2375 ** 2 + 0.075 ** 2 + 0.35 ** 2 + 0.1875 ** 2) / 0.85 ** 2;
    expect(quarter.hhi).toBeCloseTo(hhi, 12);
    expect(quarter.effective.core).toBeCloseTo(1 / hhi, 10);
    expect(quarter.effective.companies).toBe(4);
    expect(quarter.effective.coveragePct).toBeCloseTo(85, 10);
    expect(quarter.top1?.weight).toBeCloseTo(0.35, 12);
    expect(quarter.top10).toBeCloseTo(0.85, 12);
    // 35/85 = 41%, plus 23.75/85 = 28% → half is reached at the second company.
    expect(quarter.k50).toBe(2);
  });

  it("measures what the blend shares with each parent", () => {
    // With A: 23.75 + 7.5 + min(35,20) + 0 = 51.25.
    expect(quarter.overlapWithA).toBeCloseTo(0.5125, 12);
    // With B: min(23.75,15) + 0 + min(35,40) + min(18.75,25) = 15 + 35 + 18.75 = 68.75.
    expect(quarter.overlapWithB).toBeCloseTo(0.6875, 12);
  });

  it("is each parent at the ends of the range", () => {
    const allA = blend(100);
    const allB = blend(0);
    expect(allA.overlapWithA).toBeCloseTo(1, 12);
    expect(allA.overlapWithB).toBeCloseTo(overlap.overlap, 12);
    expect(allA.effective.core).toBeCloseTo(profile.a.effective.core!, 10);
    expect(allB.effective.core).toBeCloseTo(profile.b.effective.core!, 10);
    expect(allB.markets?.byTier.DM).toBeCloseTo(0.2, 12);
    expect(allB.oldest).toBe("2026-08-31");
  });

  it("clamps and rounds the split", () => {
    expect(blend(140).alphaPct).toBe(100);
    expect(blend(-3).alphaPct).toBe(0);
    expect(blend(24.6).alphaPct).toBe(25);
  });

  it("withholds every matched-company figure under 60% coverage", () => {
    // 30% traced, 70% in securities no company claims.
    const thin = fund("THIN", [holding("alpha", 3000), holding(null, 7000, "JP")]);
    const { profile: thinProfile, blend: thinBlend } = compare([X], [thin]);
    const columns = [thinProfile.b, thinBlend(0)];
    for (const column of columns) {
      expect(column.effective.band).toBe("none");
      expect(column.effective.core).toBeNull();
      expect(column.hhi).toBeNull();
      expect(column.band).toBeNull();
      expect(column.top10).toBeNull();
      expect(column.top25).toBeNull();
      expect(column.top50).toBeNull();
      expect(column.top1).toBeNull();
      expect(column.k50).toBeNull();
      expect(column.curve).toEqual([]);
    }
    expect(thinProfile.breadth).toBeNull();
    // Shares of the whole mix stay, beside their unplaced figure.
    expect(thinProfile.b.markets?.byTier.DM).toBeCloseTo(0.7, 12);
    expect(thinProfile.b.size?.unplaced).toBeCloseTo(0.7, 12);
    // At 40% of X the blend traces .4 + .6 × .3 = 58%; at 60% it traces 72%.
    expect(thinBlend(40).effective.core).toBeNull();
    expect(thinBlend(60).effective.core).not.toBeNull();
  });

  it("averages the fee over the blended funds, not over the two averages", () => {
    // A: half XXX at 0.10%, half a fund that states none → 50% known, so withheld.
    const half = [
      { ticker: "XXX", weight_bp: 5000 },
      { ticker: "NONE", weight_bp: 5000 },
    ];
    const { profile: partial, blend: partialBlend } = compare(
      [fund("XXX", X.holdings, { fee: 0.001 }), fund("NONE", X.holdings)],
      [fund("YYY", Y.holdings, { fee: 0.005 })],
      half,
      whole("YYY"),
    );
    expect(partial.a.fee?.average).toBeNull();
    // At 50/50: XXX .25, NONE .25, YYY .5 → known 75%;
    // (.25 × 0.10 + .5 × 0.50) / .75 = 0.3667%.
    const even = partialBlend(50);
    expect(even.fee?.knownPct).toBeCloseTo(75, 6);
    expect(even.fee?.average).toBeCloseTo((0.25 * 0.001 + 0.5 * 0.005) / 0.75, 12);
    // At 100% A the 60% line still withholds it.
    expect(partialBlend(100).fee?.average).toBeNull();
    expect(partialBlend(100).fee?.knownPct).toBeCloseTo(50, 6);
  });

  it("writes a portfolio link that sums to exactly 10,000 basis points", () => {
    const thirds = [
      { ticker: "XXX", weight_bp: 3333 },
      { ticker: "YYY", weight_bp: 3333 },
      { ticker: "ZZZ", weight_bp: 3334 },
    ];
    const funds = [X, Y, fund("ZZZ", X.holdings)];
    const { blend: mixed } = compare(
      funds,
      [fund("WWW", Y.holdings)],
      thirds,
      whole("WWW"),
    );
    for (let alpha = 0; alpha <= 100; alpha += 5) {
      const href = mixed(alpha).xrayHref;
      expect(href.startsWith("/#v3.")).toBe(true);
      const decoded = decodePortfolio(href.slice(1));
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) continue;
      const entries = decoded.portfolio.entries;
      expect(entries.reduce((sum, entry) => sum + entry.amount, 0)).toBe(10_000);
      expect(entries.every((entry) => entry.kind === "fund" && entry.amount > 0)).toBe(
        true,
      );
    }
    // At 33% of A: 1099.89, 1099.89, 1100.22 and 6700 → 1100, 1100, 1100, 6700.
    const decoded = decodePortfolio(mixed(33).xrayHref.slice(1));
    expect(
      decoded.ok && decoded.portfolio.entries.map((entry) => [entry.key, entry.amount]),
    ).toEqual([
      ["XXX", 1100],
      ["YYY", 1100],
      ["ZZZ", 1100],
      ["WWW", 6700],
    ]);
  });

  it("adds a fund held on both sides once", () => {
    const { blend: shared } = compare([X], [X, Y], whole("XXX"), [
      { ticker: "XXX", weight_bp: 5000 },
      { ticker: "YYY", weight_bp: 5000 },
    ]);
    const decoded = decodePortfolio(shared(50).xrayHref.slice(1));
    expect(
      decoded.ok && decoded.portfolio.entries.map((entry) => [entry.key, entry.amount]),
    ).toEqual([
      ["XXX", 7500],
      ["YYY", 2500],
    ]);
  });
});

describe("share classes on a comparison", () => {
  const row = (fee: number) => ({
    class_id: null,
    total: fee,
    net: fee,
    waiver: null,
    basis: "stated-net" as const,
    prospectus_date: "2026-04-01",
    filed_at: "2026-04-01",
    form: "497K",
    source_url: "https://www.sec.gov/",
  });
  const classed = (document: FundDocument, fees: Record<string, number>) => ({
    ...document,
    fees: {
      classes: Object.fromEntries(
        Object.entries(fees).map(([ticker, fee]) => [ticker, row(fee)]),
      ),
    },
  });
  // One fund, three classes: itself 0.03%, XAD 0.04%, XINV 0.14%. YYY is 0.50%.
  const XC = classed(X, { XXX: 0.0003, XAD: 0.0004, XINV: 0.0014 });
  const YC = classed(Y, { YYY: 0.005 });
  const as = (ticker: string, bp: number, cls?: string): FundWeight =>
    cls ? { ticker, weight_bp: bp, cls } : { ticker, weight_bp: bp };
  const linked = (href: string) => {
    const decoded = decodePortfolio(href.slice(1));
    return decoded.ok
      ? decoded.portfolio.entries.map((entry) => [entry.key, entry.amount, entry.cls])
      : null;
  };
  const mixes = () =>
    compare(
      [XC],
      [XC, YC],
      [as("XXX", 10_000, "XAD")],
      [as("XXX", 5_000, "XINV"), as("YYY", 5_000)],
    );

  it("reads each side's fee from the class entered on that side", () => {
    const { profile } = mixes();
    expect(profile.a.fee?.average).toBeCloseTo(0.0004, 12);
    // .5 × 0.14% + .5 × 0.50% = 0.32%.
    expect(profile.b.fee?.average).toBeCloseTo(0.0032, 12);
    expect(profile.feeDelta).toBeCloseTo(-0.0028, 12);
  });

  it("never lends a typed class a sibling's fee", () => {
    const { profile } = compare([XC], [YC], [as("XXX", 10_000, "NOFEE")], whole("YYY"));
    expect(profile.a.fee?.average).toBeNull();
    expect(profile.a.fee?.knownPct).toBe(0);
  });

  it("weighs both classes of one fund in the blend's fee", () => {
    const { blend } = mixes();
    // XAD .5, XINV .25, YYY .25: .5 × .04 + .25 × .14 + .25 × .50 = 0.18%.
    expect(blend(50).fee?.average).toBeCloseTo(0.0018, 12);
    expect(blend(50).fee?.knownPct).toBe(100);
    // Both classes are one fund.
    expect(blend(50).fee?.funds).toBe(2);
    // XAD .2, XINV .4, YYY .4: .2 × .04 + .4 × .14 + .4 × .50 = 0.264%.
    expect(blend(20).fee?.average).toBeCloseTo(0.00264, 12);
  });

  it("keeps the class holding more of the blend in the X-Ray link, and says so", () => {
    const { blend } = mixes();
    // At 50: XAD holds 50 of the blend, XINV 25.
    expect(linked(blend(50).xrayHref)).toEqual([
      ["XXX", 7_500, "XAD"],
      ["YYY", 2_500, undefined],
    ]);
    expect(blend(50).xrayClassNote).toBe(
      "A portfolio link holds one class per fund. In this one, XAD (the larger share of this blend) also stands for the money in XINV, so the X-Ray’s fee can differ from the blended fee here.",
    );
    // At 20: XAD holds 20, XINV 40.
    expect(linked(blend(20).xrayHref)).toEqual([
      ["XXX", 6_000, "XINV"],
      ["YYY", 4_000, undefined],
    ]);
    expect(blend(20).xrayClassNote).toContain(
      "XINV (the larger share of this blend) also stands for the money in XAD",
    );
  });

  it("gives a tie to Mix A's class, exactly, not by float rounding", () => {
    // At 70: XAD is .7 × 30% = 21% and XINV .3 × 70% = 21%. In floating point the second
    // comes out a hair larger, which must not decide it.
    const { blend } = compare(
      [XC, YC],
      [XC, YC],
      [as("XXX", 3_000, "XAD"), as("YYY", 7_000)],
      [as("XXX", 7_000, "XINV"), as("YYY", 3_000)],
    );
    expect(linked(blend(70).xrayHref)?.[0]).toEqual(["XXX", 4_200, "XAD"]);
    expect(blend(70).xrayClassNote).toContain(
      "XAD (Mix A’s class, at equal shares) also stands for the money in XINV",
    );
  });

  it("counts the published ticker as a class of its own", () => {
    const { blend } = compare([XC], [XC], whole("XXX"), [as("XXX", 10_000, "XINV")]);
    expect(linked(blend(75).xrayHref)).toEqual([["XXX", 10_000, undefined]]);
    expect(blend(75).xrayHref.startsWith("/#v3.")).toBe(true);
    expect(blend(75).xrayClassNote).toContain(
      "XXX (the larger share of this blend) also stands for the money in XINV",
    );
    expect(linked(blend(25).xrayHref)).toEqual([["XXX", 10_000, "XINV"]]);
    // .25 × 0.03% + .75 × 0.14% = 0.1125%.
    expect(blend(25).fee?.average).toBeCloseTo(0.001125, 12);
  });

  it("says nothing when the link can keep every class", () => {
    const same = compare(
      [XC],
      [XC],
      [as("XXX", 10_000, "XAD")],
      [as("XXX", 10_000, "XAD")],
    );
    expect(same.blend(50).xrayClassNote).toBeNull();
    expect(linked(same.blend(50).xrayHref)).toEqual([["XXX", 10_000, "XAD"]]);
    // All of one mix leaves the other's class out of the blend altogether.
    expect(mixes().blend(100).xrayClassNote).toBeNull();
    expect(mixes().blend(0).xrayClassNote).toBeNull();
  });

  it("does not mention a fee when the blended fee is withheld", () => {
    const none = fund("NONE", X.holdings);
    const fifth = (cls: string) => [as("XXX", 2000, cls), as("NONE", 8000)];
    const { blend } = compare([XC, none], [XC, none], fifth("XAD"), fifth("XINV"));
    // Only XXX's fifth of the money states a fee, so the blend withholds it.
    expect(blend(60).fee?.average).toBeNull();
    expect(blend(60).xrayClassNote).toBe(
      "A portfolio link holds one class per fund. In this one, XAD (the larger share of this blend) also stands for the money in XINV.",
    );
  });

  it("does not mention a fee when no document states one", () => {
    const { blend } = compare(
      [X],
      [X],
      [as("XXX", 10_000, "XAD")],
      [as("XXX", 10_000, "XINV")],
    );
    expect(blend(60).fee).toBeNull();
    expect(blend(60).xrayClassNote).toBe(
      "A portfolio link holds one class per fund. In this one, XAD (the larger share of this blend) also stands for the money in XINV.",
    );
  });
});

describe("the three parts of each mix", () => {
  const { profile } = compare([X], [Y]);

  it("splits what is not shared into extra weight and companies held alone", () => {
    // Shared is min(50,15) alpha + min(20,40) gamma = 35.
    // X: extra in alpha 50 − 15 = 35; beta, 30, is X's alone. 35 + 35 + 30 = 100 traced.
    // Y: extra in gamma 40 − 20 = 20; delta, 25, is Y's alone. 35 + 20 + 25 = 80 traced.
    expect(profile.parts.tiltA).toBeCloseTo(0.35, 12);
    expect(profile.parts.aloneA).toBeCloseTo(0.3, 12);
    expect(profile.parts.tiltB).toBeCloseTo(0.2, 12);
    expect(profile.parts.aloneB).toBeCloseTo(0.25, 12);
    expect([profile.parts.tiltACount, profile.parts.tiltBCount]).toEqual([1, 1]);
    expect(profile.overlapPct + profile.parts.tiltA + profile.parts.aloneA).toBeCloseTo(
      1,
      12,
    );
    expect(profile.overlapPct + profile.parts.tiltB + profile.parts.aloneB).toBeCloseTo(
      0.8,
      12,
    );
  });

  it("does not call equal weights higher because their floats differ", () => {
    // 60% of 45 bp is the 27 bp the other side holds, and the two floats differ in the
    // last place. beta is the rest of each side.
    const part = fund("PPP", [holding("alpha", 45), holding("beta", 9955)]);
    const rest = fund("RRR", [holding("beta", 10_000)]);
    const same = fund("SSS", [holding("alpha", 27), holding("beta", 9973)]);
    const { profile: level } = compare(
      [part, rest],
      [same],
      [
        { ticker: "PPP", weight_bp: 6000 },
        { ticker: "RRR", weight_bp: 4000 },
      ],
    );
    expect(level.sharedCount).toBe(2);
    expect([level.parts.tiltACount, level.parts.tiltBCount]).toEqual([0, 0]);
    expect([level.parts.tiltA, level.parts.tiltB]).toEqual([0, 0]);
  });

  it("places the shared weight by market and by company size", () => {
    // alpha (US, giant) shares 15; gamma (TW, emerging, small) shares 20.
    const markets = profile.sharedPlacement?.markets;
    expect(markets?.byTier.US).toBeCloseTo(0.15, 12);
    expect(markets?.byTier.DM).toBeCloseTo(0, 12);
    expect(markets?.byTier.EM).toBeCloseTo(0.2, 12);
    expect(markets?.unplaced).toBeCloseTo(0, 12);
    expect(profile.sharedPlacement?.sizes?.giantLarge).toBeCloseTo(0.15, 12);
    expect(profile.sharedPlacement?.sizes?.midMicro).toBeCloseTo(0.2, 12);
    expect(profile.sharedPlacement?.sizes?.unplaced).toBeCloseTo(0, 12);
  });

  it("states what it cannot place instead of spreading it", () => {
    const { profile: partial } = compare(
      [X],
      [Y],
      undefined,
      undefined,
      sizesOf({ alpha: "giant" }),
      { companies: { alpha: "US" }, contested: {} },
    );
    // gamma's 20 has neither a country nor a size here.
    expect(partial.sharedPlacement?.markets?.unplaced).toBeCloseTo(0.2, 12);
    expect(partial.sharedPlacement?.sizes?.unplaced).toBeCloseTo(0.2, 12);
    expect(partial.sharedPlacement?.sizes?.midMicro).toBeCloseTo(0, 12);
  });

  it("places nothing when nothing is shared or nothing can place it", () => {
    const apart = compare(
      [fund("AAA", [holding("alpha", 10_000)])],
      [fund("BBB", [holding("beta", 10_000)])],
    );
    expect(apart.profile.sharedPlacement).toBeNull();
    expect(
      compare([X], [Y], undefined, undefined, null, null).profile.sharedPlacement,
    ).toBeNull();
  });

  it("pairs every fund of one mix with every fund of the other, most alike first", () => {
    expect(profile.fundPairs).toEqual([]);

    const mixed = compare(
      [X, Y],
      [Y],
      [
        { ticker: "XXX", weight_bp: 6000 },
        { ticker: "YYY", weight_bp: 4000 },
      ],
    );
    // YYY against itself shares all it traces, 80; XXX against YYY shares 35.
    expect(
      mixed.profile.fundPairs.map((pair) => [pair.a, pair.b, pair.weightA, pair.weightB]),
    ).toEqual([
      ["YYY", "YYY", 0.4, 1],
      ["XXX", "YYY", 0.6, 1],
    ]);
    expect(mixed.profile.fundPairs[0]?.overlap).toBeCloseTo(0.8, 12);
    expect(mixed.profile.fundPairs[1]?.overlap).toBeCloseTo(0.35, 12);
    expect(mixed.profile.fundPairs[1]?.sharedCompanies).toBe(2);
  });

  it("keeps short-vs-long companies out of shared tilt and tracks net short weight", () => {
    // MKTN-shaped case: alpha is shared (+60 vs +20 -> +40 tilt), beta is short in A (-20)
    // and long in B (+30 -> B alone), gamma (+40) in A alone, delta (+50) in B alone.
    const shortA = fund("SHRT", [
      holding("alpha", 6000),
      holding("beta", -2000),
      holding("gamma", 4000),
    ]);
    const longB = fund("LNGG", [
      holding("alpha", 2000),
      holding("beta", 3000),
      holding("delta", 5000),
    ]);
    const { profile: mixed } = compare([shortA], [longB]);

    expect(mixed.overlapPct).toBeCloseTo(0.2, 12);
    expect(mixed.sharedCount).toBe(1);
    expect(mixed.parts.tiltA).toBeCloseTo(0.4, 12);
    expect(mixed.parts.tiltB).toBeCloseTo(0, 12);
    expect([mixed.parts.tiltACount, mixed.parts.tiltBCount]).toEqual([1, 0]);
    expect(mixed.parts.aloneA).toBeCloseTo(0.4, 12);
    expect(mixed.parts.aloneB).toBeCloseTo(0.8, 12);
    expect(mixed.parts.shortA).toBeCloseTo(-0.2, 12);
    expect(mixed.parts.shortB).toBeCloseTo(0, 12);
    expect(mixed.onlyACount).toBe(1);
    expect(mixed.onlyBCount).toBe(2);
    expect(mixed.overlapPct + mixed.parts.tiltA + mixed.parts.aloneA).toBeCloseTo(1, 12);
    expect(mixed.overlapPct + mixed.parts.tiltB + mixed.parts.aloneB).toBeCloseTo(1, 12);
    expect(mixed.a.coverage).toBeCloseTo(0.8, 12);

    // OHFGX-shaped leveraged long-short case: long traced weight exceeds 100% (110%) while
    // net covered weight is 95%, and a short position in delta (-15%) meets B's +30%.
    const levShort = fund("LEVS", [
      holding("alpha", 7000),
      holding("gamma", 4000),
      holding("delta", -1500),
    ]);
    const { profile: leveraged } = compare([levShort], [longB]);
    expect(leveraged.overlapPct).toBeCloseTo(0.2, 12);
    expect(leveraged.parts.tiltA).toBeCloseTo(0.5, 12);
    expect(leveraged.parts.tiltB).toBeCloseTo(0, 12);
    expect([leveraged.parts.tiltACount, leveraged.parts.tiltBCount]).toEqual([1, 0]);
    expect(leveraged.parts.aloneA).toBeCloseTo(0.4, 12);
    expect(leveraged.parts.aloneB).toBeCloseTo(0.8, 12);
    expect(leveraged.parts.shortA).toBeCloseTo(-0.15, 12);
    expect(leveraged.parts.shortB).toBeCloseTo(0, 12);
    expect(
      leveraged.overlapPct + leveraged.parts.tiltA + leveraged.parts.aloneA,
    ).toBeCloseTo(1.1, 12);
    expect(leveraged.a.coverage).toBeCloseTo(0.95, 12);
  });
});
