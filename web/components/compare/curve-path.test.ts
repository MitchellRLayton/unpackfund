import { describe, expect, it } from "vitest";

import { stepGapPath, stepPath, xOfRank, yOfShare, type Plot } from "./curve-path";

const PLOT: Plot = { left: 0, top: 0, width: 100, height: 100, maxRank: 100 };

describe("the curve's geometry", () => {
  it("puts rank on a log axis and share on a linear one", () => {
    expect(xOfRank(1, PLOT)).toBe(0);
    // 10 is halfway from 1 to 100 on a log axis.
    expect(xOfRank(10, PLOT)).toBeCloseTo(50, 12);
    expect(xOfRank(100, PLOT)).toBe(100);
    expect(yOfShare(0, PLOT)).toBe(100);
    expect(yOfShare(1, PLOT)).toBe(0);
    expect(xOfRank(1, { ...PLOT, maxRank: 1 })).toBe(0);
  });

  it("holds each share until the next rank, then jumps", () => {
    expect(
      stepPath(
        [
          [1, 0.5],
          [10, 0.75],
          [100, 1],
        ],
        PLOT,
      ),
    ).toBe("M0,50H50V25H100V0");
    expect(stepPath([], PLOT)).toBe("");
  });

  it("closes the area between two curves along the second one's own steps", () => {
    const gap = stepGapPath(
      [
        [1, 0.5],
        [100, 1],
      ],
      [
        [1, 0.2],
        [100, 0.9],
      ],
      PLOT,
    );
    // Along the first, down to the second's end (10), back down its jump to 80, to x 0.
    expect(gap).toBe("M0,50H100V0V10V80H0Z");
    expect(stepGapPath([], [], PLOT)).toBe("");
  });
});
