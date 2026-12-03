import { describe, expect, it } from "vitest";

import { parsePaste, previewCounts, previewPaste } from "./paste";

/**
 * The paste box's contract, line by line. Each case is a shape a person actually types:
 * the four forms in the brief (`VTI 40%`, `VXUS $12,000`, `VTI 40`, `BND`), plus the
 * formatting a pasted list arrives with — bullets, numbering, a colon.
 *
 * The refusals are pinned too, because the sentence is what the visitor sees: a dollar
 * amount in percentage mode is not converted to a number nobody asked for, it is
 * explained and left out.
 */
describe("parsePaste", () => {
  it("reads a percentage, a dollar amount, a bare number, and a bare ticker", () => {
    const rows = parsePaste("VTI 40%\nVXUS $12,000\nBND 25\ncash");
    expect(rows).toHaveLength(4);

    expect(rows[0]).toMatchObject({ key: "VTI", percent: 40, cents: null });
    expect(rows[1]).toMatchObject({ key: "VXUS", percent: null, cents: 1_200_000 });
    // A bare number is a percentage: the unit this app is about.
    expect(rows[2]).toMatchObject({ key: "BND", percent: 25, cents: null });
    // No amount at all is a real state — the row arrives and waits for an amount.
    expect(rows[3]).toMatchObject({
      key: "CASH",
      isCash: true,
      percent: null,
      cents: null,
    });
    expect(rows.every((row) => row.problem === undefined)).toBe(true);
  });

  it("ignores blank lines rather than counting them as failures", () => {
    expect(parsePaste("\n\nVTI 40%\n\n")).toHaveLength(1);
  });

  it("strips bullets, numbering, tabs and a colon after the ticker", () => {
    const rows = parsePaste("1. VTI 40%\n- VXUS 30%\n• BND: 30%\n\tSCHD\t10%");
    expect(rows.map((row) => row.key)).toEqual(["VTI", "VXUS", "BND", "SCHD"]);
    expect(rows.map((row) => row.percent)).toEqual([40, 30, 30, 10]);
  });

  it("normalises a share class the way the rest of the app does", () => {
    expect(parsePaste("BRK.B 10%")[0]?.key).toBe("BRK-B");
  });

  it("refuses a line that is not a ticker", () => {
    const row = parsePaste("VTI!! 40%")[0];
    expect(row?.problem).toContain("not a ticker");
  });

  it("refuses a percentage above 100", () => {
    expect(parsePaste("VTI 140%")[0]?.problem).toContain("more than 100%");
  });

  it("refuses text it cannot read as an amount, and says what it could not read", () => {
    const row = parsePaste("VTI fourty")[0];
    expect(row?.problem).toContain("fourty");
  });

  it("marks the second of two identical lines rather than adding it twice", () => {
    const rows = parsePaste("VTI 40%\nVTI 30%");
    expect(rows[0]?.problem).toBeUndefined();
    expect(rows[1]?.problem).toContain("Listed twice");
  });
});

describe("previewPaste", () => {
  it("shows each line's amount in percentage mode", () => {
    const lines = previewPaste(parsePaste("VTI 40%\nBND"), "bp");
    expect(lines[0]).toMatchObject({ label: "VTI", amount: 4_000, amountText: "40.00%" });
    // A row with no amount is honest about it instead of showing 0.00%.
    expect(lines[1]).toMatchObject({
      label: "BND",
      amount: 0,
      amountText: "no weight yet",
    });
  });

  it("refuses a dollar amount in percentage mode, because its share of 100% is undefined", () => {
    const lines = previewPaste(parsePaste("VXUS $12,000"), "bp");
    expect(lines[0]?.problem).toContain("dollar mode");
    expect(previewCounts(lines)).toEqual({ usable: 0, refused: 1 });
  });

  it("converts a percentage in dollar mode at the toggle's own notional", () => {
    // 40% of the $10,000 notional is $4,000 — the same conversion the toggle performs.
    const lines = previewPaste(parsePaste("VTI 40%"), "usd");
    expect(lines[0]).toMatchObject({ amount: 400_000, amountText: "$4,000.00" });
  });

  it("keeps an exact dollar amount in dollar mode", () => {
    const lines = previewPaste(parsePaste("VXUS $12,000.50"), "usd");
    expect(lines[0]).toMatchObject({ amount: 1_200_050, amountText: "$12,000.50" });
  });

  it("counts what the add would do", () => {
    const lines = previewPaste(parsePaste("VTI 40%\nBND\nVXUS $1,000"), "bp");
    expect(previewCounts(lines)).toEqual({ usable: 2, refused: 1 });
  });
});

/**
 * The same syntax on a surface that can hold less: `/compare` takes funds only and has no
 * dollars toggle. The preview is where a line is refused, so the refusal has to be written
 * for the page the reader is on — pointing at a toggle that does not exist is a dead end,
 * and letting cash through to the submit would offer a row the page cannot write.
 *
 * The Portfolio's own sentences are pinned above and are not restated here: `PreviewOptions`
 * defaults to the Portfolio's behaviour, so an omitted option must keep those words exactly.
 */
describe("previewPaste on a surface with no dollars and no cash", () => {
  const compare = { allowCash: false, allowDollars: false } as const;

  it("refuses a dollar line without naming a toggle the page does not have", () => {
    const lines = previewPaste(parsePaste("VOO $10,000"), "bp", compare);
    expect(lines[0]?.problem).toContain("percentages only");
    expect(lines[0]?.problem).toContain("$10,000.00");
    // The Portfolio's sentence says "switch the toggle to dollars"; this page has no toggle.
    expect(lines[0]?.problem).not.toContain("toggle");
    expect(lines[0]?.problem).not.toContain("dollar mode");
    expect(previewCounts(lines)).toEqual({ usable: 0, refused: 1 });
  });

  it("refuses a cash line, because a comparison is between funds", () => {
    const lines = previewPaste(parsePaste("cash 20%"), "bp", compare);
    expect(lines[0]?.problem).toBe(
      "Cash cannot be compared: a comparison is between funds.",
    );
    expect(previewCounts(lines)).toEqual({ usable: 0, refused: 1 });
  });

  it("answers cash before anything else is wrong with the line", () => {
    // A cash row can never be written here, so a duplicate or an over-large amount must not
    // become the message: the reason the line is refused is that this page has no cash row.
    const lines = previewPaste(parsePaste("cash $10,000\ncash 20%"), "bp", compare);
    expect(lines.map((line) => line.problem)).toEqual([
      "Cash cannot be compared: a comparison is between funds.",
      "Cash cannot be compared: a comparison is between funds.",
    ]);
    expect(previewCounts(lines)).toEqual({ usable: 0, refused: 2 });
  });

  it("still reads the lines the page can hold", () => {
    const lines = previewPaste(parsePaste("VOO 60\nVTI 40%"), "bp", compare);
    expect(lines.map((line) => line.amount)).toEqual([6_000, 4_000]);
    expect(previewCounts(lines)).toEqual({ usable: 2, refused: 0 });
  });

  it("keeps the Portfolio's words when an option is omitted", () => {
    // Same line, two callers: the default must not drift with the Compare copy.
    const dollars = previewPaste(parsePaste("VXUS $12,000"), "bp");
    expect(dollars[0]?.problem).toContain("Switch the toggle to dollars to add it.");
    const cash = previewPaste(parsePaste("cash 20%"), "bp");
    expect(cash[0]?.problem).toBeUndefined();
  });
});
