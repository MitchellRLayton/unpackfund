"use client";

import { useMemo } from "react";

import { TableScroll } from "@/components/TableScroll";
import { compareStyles } from "@/components/size/size-styles";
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

function ariaSummary(label: string | null, split: SizeSplit): string {
  const parts = split.rows.map((row) => `${formatShare(row.weight)} ${row.label}`);
  return label ? `${label}: ${parts.join(", ")}` : parts.join(", ");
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
      <div className="bar bar--tall" role="img" aria-label={ariaSummary(null, split)}>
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

/**
 * Two-mix company size comparison rendered on `/compare/`.
 */
export function CompareSizeSplit({
  ledgerA,
  ledgerB,
  sizes,
}: {
  ledgerA: Ledger;
  ledgerB: Ledger;
  sizes: CompanySizes | null;
}) {
  const splitA = useMemo(
    () => (sizes ? computeSizeSplit(ledgerA, sizes) : null),
    [ledgerA, sizes],
  );
  const splitB = useMemo(
    () => (sizes ? computeSizeSplit(ledgerB, sizes) : null),
    [ledgerB, sizes],
  );

  if (!sizes || !splitA || !splitB || (splitA.placed <= 0 && splitB.placed <= 0)) {
    return null;
  }

  return (
    <section className="stack stack--tight" aria-labelledby="sizes-heading">
      <h2 id="sizes-heading" className="eyebrow">
        Company size
      </h2>

      <div className="panel">
        <div className="panel__head">
          <h3 className="panel__title">Size split</h3>
        </div>
        <div className="panel__body stack">
          <div className={compareStyles.bars}>
            <CompareSizeBar label="Mix A" split={splitA} />
            <CompareSizeBar label="Mix B" split={splitB} />
            <div className={compareStyles.scaleRow} aria-hidden="true">
              <span />
              <div className={compareStyles.barScale}>
                <span>0%</span>
                <span>50%</span>
                <span>100%</span>
              </div>
            </div>
          </div>

          <SizeLegend labels={sizes.band_labels} />

          {splitA.unplaced > 0.0005 || splitB.unplaced > 0.0005 ? (
            <p className="small muted">
              Not in the bars: Mix A {formatShare(splitA.unplaced)} (
              {splitA.unsizedCompanies > 0.0005
                ? `${formatShare(splitA.unsizedCompanies)} unsized companies, ${formatShare(splitA.otherUnplaced)} non-company/untraced`
                : "non-company or untraced"}
              ), Mix B {formatShare(splitB.unplaced)} (
              {splitB.unsizedCompanies > 0.0005
                ? `${formatShare(splitB.unsizedCompanies)} unsized companies, ${formatShare(splitB.otherUnplaced)} non-company/untraced`
                : "non-company or untraced"}
              ).
            </p>
          ) : null}

          <TableScroll label="Size split">
            <table className="table">
              <caption className="visually-hidden">
                Each mix by company size band, as a share of its weight.
              </caption>
              <thead>
                <tr>
                  <th scope="col">Band</th>
                  <th scope="col" className="num">
                    Mix A
                  </th>
                  <th scope="col" className="num">
                    Mix B
                  </th>
                </tr>
              </thead>
              <tbody>
                {SIZE_BANDS.map((band, index) => (
                  <tr key={band}>
                    <th scope="row">
                      {sizes.band_labels?.[band] ?? splitA.rows[index]?.label}
                    </th>
                    <td className="num">
                      {formatShare(splitA.rows[index]?.weight ?? 0)}
                    </td>
                    <td className="num">
                      {formatShare(splitB.rows[index]?.weight ?? 0)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Total placed</th>
                  <td className="num">{formatShare(splitA.placed)}</td>
                  <td className="num">{formatShare(splitB.placed)}</td>
                </tr>
              </tfoot>
            </table>
          </TableScroll>
        </div>
      </div>
    </section>
  );
}

function CompareSizeBar({ label, split }: { label: string; split: SizeSplit }) {
  return (
    <div className={compareStyles.barRow}>
      <span className={compareStyles.barLabel}>{label}</span>
      <div className="bar bar--tall" role="img" aria-label={ariaSummary(label, split)}>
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
    </div>
  );
}
