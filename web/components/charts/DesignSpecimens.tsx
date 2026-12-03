"use client";

/**
 * Interactive specimens for `/design`: live linked bars and sortable tables rendered from
 * the same shared primitives used across `/`, `/compare`, and `/c`.
 */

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
import { MARKET_LONG, type MarketBucket } from "@/components/lenses/lens-math";
import { TableScroll } from "@/components/TableScroll";
import { flagEmoji } from "@/lib/country-flag";
import { SIZE_BAND_SEGMENT } from "@/lib/size-split";
import type { SizeBand } from "@/lib/types";

const MARKET_SEGMENT: Record<MarketBucket, string> = {
  US: "bar__seg--us",
  DM: "bar__seg--dm",
  EM: "bar__seg--em",
};

const MARKET_SPECIMEN = [
  { bucket: "US" as const, label: MARKET_LONG.US, mix: 63.0, benchmark: 64.0 },
  { bucket: "DM" as const, label: MARKET_LONG.DM, mix: 28.0, benchmark: 27.0 },
  { bucket: "EM" as const, label: MARKET_LONG.EM, mix: 9.0, benchmark: 9.0 },
];

const SIZE_SPECIMEN: ReadonlyArray<{
  band: SizeBand;
  label: string;
  weight: number;
  companies: number;
}> = [
  { band: "giant", label: "Giant", weight: 45.7, companies: 74 },
  { band: "large", label: "Large", weight: 32.3, companies: 185 },
  { band: "mid", label: "Mid", weight: 18.0, companies: 412 },
  { band: "small", label: "Small", weight: 3.1, companies: 690 },
  { band: "micro", label: "Micro", weight: 0.9, companies: 215 },
];

type MarketCol = "bucket" | "mix" | "benchmark";
type SizeCol = "band" | "weight" | "companies";

/** Interactive Markets & Company size bars with linked legends, readouts, and tables. */
export function LinkedBarsSpecimen() {
  const marketLink = useLinked<MarketBucket>();
  const sizeLink = useLinked<SizeBand>();
  const marketSort = useColumnSort<MarketCol>();
  const sizeSort = useColumnSort<SizeCol>();

  const litMarket =
    MARKET_SPECIMEN.find((row) => row.bucket === marketLink.active) ?? null;
  const litSize = SIZE_SPECIMEN.find((row) => row.band === sizeLink.active) ?? null;

  const marketRows = useMemo(
    () =>
      marketSort.order(MARKET_SPECIMEN, {
        bucket: (a, b) =>
          MARKET_SPECIMEN.findIndex((r) => r.bucket === a.bucket) -
          MARKET_SPECIMEN.findIndex((r) => r.bucket === b.bucket),
        mix: (a, b) => a.mix - b.mix,
        benchmark: (a, b) => a.benchmark - b.benchmark,
      }),
    [marketSort],
  );

  const sizeRows = useMemo(
    () =>
      sizeSort.order(SIZE_SPECIMEN, {
        band: (a, b) =>
          SIZE_SPECIMEN.findIndex((r) => r.band === a.band) -
          SIZE_SPECIMEN.findIndex((r) => r.band === b.band),
        weight: (a, b) => a.weight - b.weight,
        companies: (a, b) => a.companies - b.companies,
      }),
    [sizeSort],
  );

  return (
    <div className="stack">
      <div className="stack stack--tight">
        <div>
          <p className="small muted">This mix</p>
          <StackedBar
            description="This mix: 63.0% United States, 28.0% international developed ex-US, 9.0% emerging markets"
            segments={MARKET_SPECIMEN.map((row) => ({
              key: row.bucket,
              weight: row.mix,
              className: MARKET_SEGMENT[row.bucket],
            }))}
            total={100}
            link={marketLink}
          />
        </div>
        <div>
          <p className="small muted">The benchmark</p>
          <StackedBar
            description="Benchmark: 64.0% United States, 27.0% international developed ex-US, 9.0% emerging markets"
            segments={MARKET_SPECIMEN.map((row) => ({
              key: row.bucket,
              weight: row.benchmark,
              className: MARKET_SEGMENT[row.bucket],
            }))}
            total={100}
            link={marketLink}
          />
        </div>
        <LinkedLegend
          label="Market split example"
          items={MARKET_SPECIMEN.map((row) => ({
            key: row.bucket,
            label: `${row.bucket} ${row.mix.toFixed(1)}%`,
            swatch: MARKET_SEGMENT[row.bucket],
          }))}
          link={marketLink}
        />
        <Readout>
          {litMarket
            ? `${litMarket.label}: this mix ${litMarket.mix.toFixed(1)}% · benchmark ${litMarket.benchmark.toFixed(1)}%`
            : "Select a market to light it in both bars and in the table."}
        </Readout>
        <TableScroll label="Market split specimen">
          <table className="table">
            <thead>
              <tr>
                <SortHead label="Market" column="bucket" sort={marketSort} />
                <SortHead label="This mix" column="mix" sort={marketSort} numeric />
                <SortHead
                  label="Benchmark"
                  column="benchmark"
                  sort={marketSort}
                  numeric
                />
              </tr>
            </thead>
            <tbody>
              {marketRows.map((row) => (
                <tr key={row.bucket} {...linkedRow(marketLink, row.bucket)}>
                  <th scope="row">
                    <RowKey>
                      <Swatch className={MARKET_SEGMENT[row.bucket]} />
                      {row.bucket}
                    </RowKey>
                  </th>
                  <td className="num">{row.mix.toFixed(1)}%</td>
                  <td className="num">{row.benchmark.toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </div>

      <div className="stack stack--tight">
        <p className="small muted">Company size (standardized five-hue ramp)</p>
        <StackedBar
          description="Company size: 45.7% Giant, 32.3% Large, 18.0% Mid, 3.1% Small, 0.9% Micro"
          segments={SIZE_SPECIMEN.map((row) => ({
            key: row.band,
            weight: row.weight,
            className: SIZE_BAND_SEGMENT[row.band],
          }))}
          total={100}
          link={sizeLink}
        />
        <LinkedLegend
          label="Company size specimen"
          items={SIZE_SPECIMEN.map((row) => ({
            key: row.band,
            label: row.label,
            swatch: SIZE_BAND_SEGMENT[row.band],
          }))}
          link={sizeLink}
        />
        <Readout>
          {litSize
            ? `${litSize.label}: ${litSize.weight.toFixed(1)}% (${litSize.companies} companies)`
            : "Select a band to light it in the bar and in the table."}
        </Readout>
        <TableScroll label="Company size specimen">
          <table className="table">
            <thead>
              <tr>
                <SortHead label="Band" column="band" sort={sizeSort} />
                <SortHead label="Weight" column="weight" sort={sizeSort} numeric />
                <SortHead label="Companies" column="companies" sort={sizeSort} numeric />
              </tr>
            </thead>
            <tbody>
              {sizeRows.map((row) => (
                <tr key={row.band} {...linkedRow(sizeLink, row.band)}>
                  <th scope="row">
                    <RowKey>
                      <Swatch className={SIZE_BAND_SEGMENT[row.band]} />
                      {row.label}
                    </RowKey>
                  </th>
                  <td className="num">{row.weight.toFixed(1)}%</td>
                  <td className="num">{row.companies}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </div>
    </div>
  );
}

interface SpecimenCompany {
  name: string;
  ticker: string;
  country: string | null;
  tier: string;
  weight: number;
  funds: number;
}

const SPECIMEN_COMPANIES: readonly SpecimenCompany[] = [
  {
    name: "Apple Inc.",
    ticker: "AAPL",
    country: "US",
    tier: "US",
    weight: 6.12,
    funds: 58,
  },
  {
    name: "Microsoft Corp.",
    ticker: "MSFT",
    country: "US",
    tier: "US",
    weight: 5.44,
    funds: 58,
  },
  {
    name: "Nestlé S.A.",
    ticker: "NESN",
    country: "CH",
    tier: "DM",
    weight: 2.31,
    funds: 41,
  },
  {
    name: "Taiwan Semiconductor",
    ticker: "TSM",
    country: "TW",
    tier: "EM",
    weight: 2.04,
    funds: 44,
  },
  {
    name: "Samsung Electronics",
    ticker: "005930",
    country: "KR",
    tier: "EM",
    weight: 1.72,
    funds: 39,
  },
  {
    name: "Cayman holdco",
    ticker: "—",
    country: "KY",
    tier: "US",
    weight: 0.86,
    funds: 1,
  },
];

type TableCol = "name" | "country" | "weight" | "funds";

/** Live sortable company table specimen for `/design`. */
export function SortableTableSpecimen() {
  const sort = useColumnSort<TableCol>();
  const rows = useMemo(
    () =>
      sort.order(SPECIMEN_COMPANIES, {
        name: (a, b) => a.name.localeCompare(b.name),
        country: (a, b) => (a.country ?? "").localeCompare(b.country ?? ""),
        weight: (a, b) => a.weight - b.weight,
        funds: (a, b) => a.funds - b.funds,
      }),
    [sort],
  );

  return (
    <TableScroll label="Table example">
      <table className="table">
        <caption className="small muted">
          Largest companies in the mix, by portfolio weight. Market tier is shown as a
          left edge and a country code.
        </caption>
        <thead>
          <tr>
            <th scope="col" className="num">
              #
            </th>
            <SortHead label="Company" column="name" sort={sort} />
            <SortHead label="Country" column="country" sort={sort} />
            <SortHead label="Weight" column="weight" sort={sort} numeric />
            <SortHead label="Held by" column="funds" sort={sort} numeric />
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={row.name}
              data-tier={row.tier}
              data-country-missing={row.country === null ? "true" : undefined}
              data-direct={index === 1 ? "true" : undefined}
            >
              <td className="num tiny muted">{index + 1}</td>
              <td>
                <span className="tier-edge" aria-hidden="true" />
                <strong>{row.name}</strong>{" "}
                <span className="mono tiny muted">{row.ticker}</span>
              </td>
              <td>
                {row.country ? (
                  <span className="country-tag">
                    <span aria-hidden="true">{flagEmoji(row.country)}</span> {row.country}
                  </span>
                ) : (
                  <span className="muted">Unknown</span>
                )}
              </td>
              <td className="num">{row.weight.toFixed(2)}%</td>
              <td className="num">{row.funds}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}
