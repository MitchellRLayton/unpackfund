/**
 * The concentration curve's geometry on a log rank axis: scales and step-after paths.
 *
 * Written out rather than imported because `/compare` should not pay for `d3-scale` and
 * `d3-shape` to draw three lines. The numbers behind the drawing are
 * `lib/concentration.ts`'s; this file only places them.
 */

export interface Plot {
  left: number;
  top: number;
  width: number;
  height: number;
  /** The rank at the right edge; rank 1 is the left edge. */
  maxRank: number;
}

export type CurvePoint = readonly [rank: number, share: number];

export function xOfRank(rank: number, plot: Plot): number {
  if (plot.maxRank <= 1) return plot.left;
  return plot.left + (Math.log10(rank) / Math.log10(plot.maxRank)) * plot.width;
}

export function yOfShare(share: number, plot: Plot): number {
  return plot.top + (1 - share) * plot.height;
}

const at = (value: number) => Number(value.toFixed(2));

/** Each share holds until the next rank, then jumps: the sum after k whole companies. */
export function stepPath(points: readonly CurvePoint[], plot: Plot): string {
  return points
    .map(([rank, share], index) => {
      const x = at(xOfRank(rank, plot));
      const y = at(yOfShare(share, plot));
      return index === 0 ? `M${x},${y}` : `H${x}V${y}`;
    })
    .join("");
}

/** The closed area between two curves sampled on the same ranks. */
export function stepGapPath(
  first: readonly CurvePoint[],
  second: readonly CurvePoint[],
  plot: Plot,
): string {
  const last = second[second.length - 1];
  if (first.length === 0 || !last || first.length !== second.length) return "";
  let back = `V${at(yOfShare(last[1], plot))}`;
  for (let index = second.length - 1; index > 0; index -= 1) {
    const [rank, share] = second[index - 1] as CurvePoint;
    back += `V${at(yOfShare(share, plot))}H${at(xOfRank(rank, plot))}`;
  }
  return `${stepPath(first, plot)}${back}Z`;
}
