"use client";

import { useMemo } from "react";

import {
  LinkedLegend,
  linkedRow,
  Readout,
  RowKey,
  StackedBar,
  Swatch,
  useLinked,
} from "@/components/charts/linked";
import { SortHead, useColumnSort } from "@/components/charts/SortHead";
import { TableScroll } from "@/components/TableScroll";
import { formatCount, formatShare } from "@/lib/format";
import {
  computeSizeSplit,
  SIZE_BANDS,
  SIZE_BAND_SEGMENT,
  type SizeSplit,
} from "@/lib/size-split";
import type { CompanySizes, Ledger, SizeBand } from "@/lib/types";

const BAND_VAR: Record<SizeBand, string> = {
  giant: "var(--band-giant)",
  large: "var(--band-large)",
  mid: "var(--band-mid)",
  small: "var(--band-small)",
  micro: "var(--band-micro)",
};

type SizeColumn = "band" | "weight" | "companies";

function ariaSummary(split: SizeSplit): string {
  return split.rows.map((row) => `${formatShare(row.weight)} ${row.label}`).join(", ");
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
  const link = useLinked<SizeBand>();
  const sort = useColumnSort<SizeColumn>();
  const split = useMemo(
    () => (sizes ? computeSizeSplit(ledger, sizes) : null),
    [ledger, sizes],
  );

  if (!sizes || !split || split.placed <= 0) return null;

  const maxBand = Math.max(...split.rows.map((row) => Math.max(0, row.weight)), 0);
  const lit = split.rows.find((row) => row.band === link.active) ?? null;
  const rows = sort.order(split.rows, {
    band: (a, b) => SIZE_BANDS.indexOf(a.band) - SIZE_BANDS.indexOf(b.band),
    weight: (a, b) => a.weight - b.weight,
    companies: (a, b) => a.companies - b.companies,
  });

  return (
    <div className="stack">
      <StackedBar
        description={ariaSummary(split)}
        segments={split.rows.map((row) => ({
          key: row.band,
          weight: row.weight,
          className: SIZE_BAND_SEGMENT[row.band],
        }))}
        total={split.placed}
        link={link}
      />

      <LinkedLegend
        label="Company size bands"
        items={SIZE_BANDS.map((band) => ({
          key: band,
          label: sizes.band_labels[band],
          swatch: SIZE_BAND_SEGMENT[band],
        }))}
        link={link}
      />

      <Readout>
        {lit
          ? `${lit.label}: ${formatShare(lit.weight)} (${formatCount(lit.companies)} ${lit.companies === 1 ? "company" : "companies"})`
          : "Select a band to light it in the bar and in the table."}
      </Readout>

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
              <SortHead label="Band" column="band" sort={sort} />
              <SortHead label="Weight" column="weight" sort={sort} numeric />
              <SortHead label="Companies" column="companies" sort={sort} numeric />
              <th scope="col" aria-label="Share" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.band} {...linkedRow(link, row.band)}>
                <th scope="row">
                  <RowKey>
                    <Swatch className={SIZE_BAND_SEGMENT[row.band]} />
                    {row.label}
                  </RowKey>
                </th>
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
