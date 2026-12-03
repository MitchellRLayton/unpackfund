"use client";

import { useMemo } from "react";

import { TableScroll } from "@/components/TableScroll";
import { formatCount, formatShare } from "@/lib/format";
import { computeSizeSplit, SIZE_BANDS, type SizeSplit } from "@/lib/size-split";
import type { CompanySizes, Ledger, SizeBand } from "@/lib/types";

const BAND_SEGMENT: Record<SizeBand, string> = {
  giant: "bar__seg--band-giant",
  large: "bar__seg--band-large",
  mid: "bar__seg--band-mid",
  small: "bar__seg--band-small",
  micro: "bar__seg--band-micro",
};

const BAND_VAR: Record<SizeBand, string> = {
  giant: "var(--band-giant)",
  large: "var(--band-large)",
  mid: "var(--band-mid)",
  small: "var(--band-small)",
  micro: "var(--band-micro)",
};

function ariaSummary(split: SizeSplit): string {
  return split.rows.map((row) => `${formatShare(row.weight)} ${row.label}`).join(", ");
}

function SizeLegend({ labels }: { labels: Record<SizeBand, string> }) {
  return (
    <div className="legend">
      {SIZE_BANDS.map((band) => (
        <span key={band} className="legend__item">
          <span className={`legend__swatch ${BAND_SEGMENT[band]}`} aria-hidden="true" />
          {labels[band]}
        </span>
      ))}
    </div>
  );
}

/**
 * Portfolio-level company size breakdown rendered inside MarketsLens.
 */
export function PortfolioSizeSplit({
  ledger,
  sizes,
}: {
  ledger: Ledger;
  sizes: CompanySizes | null;
}) {
  const split = useMemo(
    () => (sizes ? computeSizeSplit(ledger, sizes) : null),
    [ledger, sizes],
  );

  if (!sizes || !split || split.placed <= 0) return null;

  const maxBand = Math.max(...split.rows.map((row) => Math.max(0, row.weight)), 0);

  return (
    <div className="stack">
      <div className="bar bar--tall" role="img" aria-label={ariaSummary(split)}>
        {split.rows.map((row) => (
          <span
            key={row.band}
            className={`bar__seg ${BAND_SEGMENT[row.band]}`}
            style={{
              width: `${split.placed > 0 ? (Math.max(0, row.weight) / split.placed) * 100 : 0}%`,
            }}
          />
        ))}
      </div>

      <SizeLegend labels={sizes.band_labels} />

      {split.unplaced > 0.0005 ? (
        <p className="small muted">
          Not in the bar: {formatShare(split.unplaced)}
          {split.unsizedCompanies > 0.0005 && split.otherUnplaced > 0.0005
            ? ` (${formatShare(split.unsizedCompanies)} companies without a size band; ${formatShare(split.otherUnplaced)} cash, untraced, or shorts excluded).`
            : split.unsizedCompanies > 0.0005
              ? " (companies without a size band)."
              : " (cash, untraced positions, or shorts excluded)."}
        </p>
      ) : null}

      <TableScroll label="By company size">
        <table className="table">
          <caption className="visually-hidden">
            Portfolio weight across the five regional size bands.
          </caption>
          <thead>
            <tr>
              <th scope="col">Band</th>
              <th scope="col" className="num">
                Weight
              </th>
              <th scope="col" className="num">
                Companies
              </th>
              <th scope="col" aria-label="Share" />
            </tr>
          </thead>
          <tbody>
            {split.rows.map((row) => (
              <tr key={row.band}>
                <th scope="row">{row.label}</th>
                <td className="num">{formatShare(row.weight)}</td>
                <td className="num">{formatCount(row.companies)}</td>
                <td>
                  <span className="rowbar">
                    <span
                      className="rowbar__fill"
                      style={{
                        width: `${
                          maxBand > 0 ? (Math.max(0, row.weight) / maxBand) * 100 : 0
                        }%`,
                        background: BAND_VAR[row.band],
                      }}
                    />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </div>
  );
}
