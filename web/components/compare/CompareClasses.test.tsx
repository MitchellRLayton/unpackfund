import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { decodeComparison, decodePortfolio } from "@/lib/fragment";
import { writeComparison } from "@/lib/fragment-store";
import type { FundDocument } from "@/lib/types";

import { CompareSurface } from "./CompareSurface";

/**
 * A share class typed on `/compare` stays with its fund: in the link, on screen, in each
 * fee, and out through the blend's X-Ray link (ADR-0030, 2026-12-03). Only the release
 * and the alias lookup are mocked; the store, the ledger and the fee arithmetic are real.
 */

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

// One fund, three classes, each with its own stated fee.
const VOO: FundDocument = {
  schema_version: 3,
  ticker: "VOO",
  fund_id: "f_voo",
  name: "Vanguard S&P 500 ETF",
  issuer: "Test Issuer",
  as_of: "2026-06-30",
  filed_at: "2026-09-04",
  lag_days: 4,
  source: "N-PORT",
  source_url: "https://www.sec.gov/",
  coverage_pct: 100,
  holdings: [
    {
      company_id: "alpha",
      name: "Alpha Inc",
      ticker: null,
      asset_cat: "equity",
      weight_bp: 10_000,
    },
  ],
  metrics: { hhi: 1, hhi_pct2: 100, effective_n: 1, top10_pct: 100 },
  warnings: [],
  fees: { classes: { VOO: row(0.0003), VFIAX: row(0.0004), VFINX: row(0.0014) } },
};

const lookup = vi.hoisted(() => ({
  resolveAlias: vi.fn(async (): Promise<string | null> => "VOO"),
}));

vi.mock("@/lib/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/data")>()),
  resolveAlias: lookup.resolveAlias,
}));

vi.mock("@/lib/use-release", () => ({
  useRelease: () => ({ status: "ready", data: { as_of: "2026-11-02.7" }, error: null }),
  useTickers: () => ({ status: "ready", data: ["VOO"], error: null }),
  useFunds: (_release: unknown, tickers: string[]) => ({
    funds: tickers.map(() => VOO),
    pending: [],
    error: null,
  }),
  useCatalogue: () => ({ status: "loading", data: null, error: null }),
  useCountries: () => ({
    status: "ready",
    data: { companies: { alpha: "US" }, contested: {} },
    error: null,
  }),
  useCompanySizes: () => ({ status: "idle", data: null, error: null }),
}));

afterEach(cleanup);

beforeEach(() => {
  window.location.hash = "";
  writeComparison([], []);
});

const read = () => {
  const decoded = decodeComparison(window.location.hash);
  return decoded.ok ? { a: decoded.a, b: decoded.b } : null;
};

async function type(side: "Mix A" | "Mix B", ticker: string) {
  const column = screen.getByRole("region", { name: side });
  fireEvent.change(within(column).getByLabelText(`Add a fund to ${side}`), {
    target: { value: ticker },
  });
  fireEvent.click(within(column).getByRole("button", { name: "Add" }));
  await within(column).findByText(`Entered as ${ticker}`);
}

const typed = [
  { ticker: "VOO", weight_bp: 10_000, cls: "VFIAX" },
  { ticker: "VOO", weight_bp: 10_000, cls: "VFINX" },
] as const;

describe("a share class typed on /compare", () => {
  it("goes into the link, onto the screen and into its own fee", async () => {
    render(<CompareSurface />);

    await type("Mix A", "VFIAX");
    // One side alone is a portfolio, and the link out of here keeps the class.
    expect(window.location.hash.startsWith("#v4.")).toBe(true);
    const out = screen.getByRole("link", { name: "Open Mix A in the X-Ray" });
    const portfolio = decodePortfolio(
      (out.getAttribute("href") ?? "").replace(/^\/x\//, ""),
    );
    expect(portfolio.ok && portfolio.portfolio.entries[0]?.cls).toBe("VFIAX");

    await type("Mix B", "VFINX");
    expect(window.location.hash.startsWith("#v5.")).toBe(true);
    expect(read()).toEqual({ a: [typed[0]], b: [typed[1]] });

    expect(screen.getByText("(VOO as VFIAX 100%)")).toBeTruthy();
    expect(screen.getByText("(VOO as VFINX 100%)")).toBeTruthy();
    // 0.04% − 0.14%: each side reads its own class, not VOO's 0.03%.
    expect(screen.getByText("0.04% vs 0.14%")).toBeTruthy();
    expect(
      screen.getByText("Diff -0.10% · known for 100.0% vs 100.0% of fund weight"),
    ).toBeTruthy();
  });

  it("travels with its side through Swap", () => {
    writeComparison([typed[0]], [typed[1]]);
    render(<CompareSurface />);

    fireEvent.click(screen.getByRole("button", { name: "Swap" }));

    expect(read()).toEqual({ a: [typed[1]], b: [typed[0]] });
    expect(screen.getByText("0.14% vs 0.04%")).toBeTruthy();
  });

  it("leaves the blend in one class per fund, and says which beside the link", () => {
    writeComparison([typed[0]], [typed[1]]);
    render(<CompareSurface />);

    const lab = screen.getByRole("region", { name: "Blend Lab — combine both mixes" });
    // Half of each: (0.04% + 0.14%) / 2 = 0.09%.
    expect(within(lab).getByText("0.09%")).toBeTruthy();

    const link = within(lab).getByRole("link", { name: "Open 50/50 blend in X-Ray →" });
    const decoded = decodePortfolio((link.getAttribute("href") ?? "").replace(/^\//, ""));
    expect(decoded.ok && decoded.portfolio.entries).toEqual([
      { kind: "fund", key: "VOO", amount: 10_000, cls: "VFIAX" },
    ]);
    const note = document.getElementById(link.getAttribute("aria-describedby") ?? "");
    expect(note?.textContent).toBe(
      "A portfolio link holds one class per fund. In this one, VFIAX (Mix A’s class, at equal shares) also stands for the money in VFINX, so the X-Ray’s fee can differ from the blended fee here.",
    );
  });
});
