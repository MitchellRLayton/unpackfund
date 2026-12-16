"use client";

import { useState } from "react";

import { MARKET_BUCKETS, type MarketBucket } from "@/components/lenses/lens-math";
import { TableScroll } from "@/components/TableScroll";
import { formatShare, isPpZero } from "@/lib/format";
import { SIZE_BANDS } from "@/lib/size-split";

import styles from "./compare.module.css";
import type { BlendResult, CompareProfile, FootprintCell } from "./compare-metrics";
import { Delta, NEGLIGIBLE } from "./compare-ui";

type View = "a" | "b" | "shift" | "blend";

/** A cell tint only reinforces the printed number; these are its strongest mixes. */
const LEVEL_TINT = 26;
/** Lower, because a signed figure is drawn in the same hue as its tint and must stay legible. */
const SHIFT_TINT = 14;

const TIER_VAR: Record<MarketBucket, string> = {
  US: "var(--tier-us)",
  DM: "var(--tier-dm)",
  EM: "var(--tier-em)",
};

const tint = (token: string, strength: number) =>
  strength > 0
    ? { background: `color-mix(in oklch, ${token} ${strength}%, transparent)` }
    : undefined;

/**
 * Market tier by size band. A company is in a cell only when it has both a market and a
 * band, so the matrix holds less than either bar chart above it, and says how much less.
 */
export function FootprintPanel({
  profile,
  blend,
}: {
  profile: CompareProfile;
  blend: BlendResult;
}) {
  const [view, setView] = useState<View>("shift");
  const { footprint, bandLabels, a, b } = profile;
  if (!footprint) return null;
  const blended = blend.footprint;
  const split = `${blend.alphaPct}/${blend.betaPct}`;

  const views: Array<{ id: View; label: string }> = [
    { id: "a", label: a.label },
    { id: "b", label: b.label },
    { id: "shift", label: "Shift (A − B)" },
    ...(blended ? [{ id: "blend" as const, label: `Blend (${split})` }] : []),
  ];

  const value = (cell: FootprintCell, mixed: number) => {
    if (view === "a") return formatShare(cell.a);
    if (view === "b") return formatShare(cell.b);
    if (view === "blend") return formatShare(mixed);
    return <Delta value={cell.delta} />;
  };

  const cellStyle = (tier: MarketBucket, cell: FootprintCell, mixed: number) => {
    if (view === "shift") {
      if (footprint.maxAbsDelta <= 0 || isPpZero(cell.delta)) return undefined;
      return tint(
        cell.delta > 0 ? "var(--delta-up)" : "var(--delta-down)",
        Math.round((Math.abs(cell.delta) / footprint.maxAbsDelta) * SHIFT_TINT),
      );
    }
    const weight = view === "a" ? cell.a : view === "b" ? cell.b : mixed;
    const scale = view === "blend" ? (blended?.maxCell ?? 0) : footprint.maxCellWeight;
    if (scale <= 0 || weight <= 0) return undefined;
    return tint(TIER_VAR[tier], Math.round((weight / scale) * LEVEL_TINT));
  };

  const caption: Record<View, string> = {
    a: `${a.label}: share of the mix by market and company size.`,
    b: `${b.label}: share of the mix by market and company size.`,
    shift: `${a.label} minus ${b.label}, by market and company size.`,
    blend: `The ${split} blend: share by market and company size.`,
  };

  const placed: FootprintCell = {
    a: footprint.placedA,
    b: footprint.placedB,
    delta: footprint.placedA - footprint.placedB,
  };
  const outside =
    view === "blend" && blended
      ? `the ${split} blend ${formatShare(Math.max(0, 1 - blended.placed))}`
      : `${a.label} ${formatShare(footprint.unplacedA)}, ${b.label} ${formatShare(footprint.unplacedB)}`;

  return (
    <section className="panel" aria-labelledby="compare-footprint-title">
      <div className="panel__head">
        <div className={styles.panelHeadGroup}>
          <h2 id="compare-footprint-title" className="panel__title">
            Market × Size footprint
          </h2>
          <span className="small muted">
            Where the money sits across geography and size
          </span>
        </div>
        <div className="row" role="group" aria-label="Footprint view">
          {views.map((option) => (
            <button
              key={option.id}
              type="button"
              className="btn btn--sm"
              aria-pressed={view === option.id}
              onClick={() => setView(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="panel__body stack stack--tight">
        {profile.footprintSummary ? (
          <p className="small">{profile.footprintSummary}</p>
        ) : null}

        <TableScroll label="Market by company size matrix">
          <table className={`table ${styles.matrix} ${styles.compact}`}>
            <caption className="visually-hidden">{caption[view]}</caption>
            <thead>
              <tr>
                <th scope="col">Market</th>
                {SIZE_BANDS.map((band) => (
                  <th key={band} scope="col" className="num">
                    {bandLabels[band]}
                  </th>
                ))}
                <th scope="col" className={`num ${styles.matrixTotal}`}>
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {MARKET_BUCKETS.map((tier) => (
                <tr key={tier}>
                  <th scope="row">{tier}</th>
                  {SIZE_BANDS.map((band) => {
                    const cell = footprint.cells[tier][band];
                    const mixed = blended?.cells[tier][band] ?? 0;
                    return (
                      <td key={band} className="num" style={cellStyle(tier, cell, mixed)}>
                        {value(cell, mixed)}
                      </td>
                    );
                  })}
                  <td className={`num ${styles.matrixTotal}`}>
                    {value(footprint.rowTotals[tier], blended?.rowTotals[tier] ?? 0)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total placed</th>
                {SIZE_BANDS.map((band) => (
                  <td key={band} className="num">
                    {value(footprint.colTotals[band], blended?.colTotals[band] ?? 0)}
                  </td>
                ))}
                <td className={`num ${styles.matrixTotal}`}>
                  {value(placed, blended?.placed ?? 0)}
                </td>
              </tr>
            </tfoot>
          </table>
        </TableScroll>

        {footprint.unplacedA > NEGLIGIBLE || footprint.unplacedB > NEGLIGIBLE ? (
          <p className="small muted">
            Outside the matrix (no classified country, no size band, cash or derivatives):{" "}
            {outside}.
          </p>
        ) : null}
      </div>
    </section>
  );
}
