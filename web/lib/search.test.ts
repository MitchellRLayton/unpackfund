import { describe, expect, it } from "vitest";

import { rankStocks } from "./search";
import type { CompanyIndex } from "./types";

const INDEX: CompanyIndex = {
  as_of: "2026-11-29.1",
  companies: [
    ["c_0000320193", "Apple Inc.", "AAPL", 412],
    ["c_0000789019", "Microsoft Corp", "MSFT", 405],
    ["c_0001018724", "Amazon.com Inc", "AMZN", 390],
    ["l_0123456789abcdef", "Foreign Listed Co", "AAPL", 50],
    ["f_0123456789abcdef", "Share Line Only", "SHRL", 20],
    ["c_0000000001", "Untitled Holding", null, 10],
  ],
};

describe("rankStocks", () => {
  it("ranks exact and matching SEC operating-company stock tickers", () => {
    const hits = rankStocks("aapl", INDEX);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      kind: "company",
      id: "AAPL",
      label: "AAPL",
      detail: "Apple Inc.",
      href: "/companies/c_0000320193/",
    });
  });

  it("excludes non-SEC namespaces and rows without tickers", () => {
    expect(rankStocks("SHRL", INDEX)).toEqual([]);
    expect(rankStocks("Untitled", INDEX)).toEqual([]);
  });

  it("matches by company name too", () => {
    const hits = rankStocks("microsoft", INDEX);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.id).toBe("MSFT");
  });
});
