"use client";

import { InfoTip } from "@/components/feedback/InfoTip";
import { MARKET_LONG, PROVIDER_SHORT } from "@/components/lenses/lens-math";
import { TableScroll } from "@/components/TableScroll";
import type { MarketBucket } from "@/components/lenses/lens-math";
import { flagEmoji } from "@/lib/country-flag";
import { PROVIDERS, TIER_AS_OF, type Provider } from "@/lib/country-tier";
import { formatDateLong, formatShare, formatSignedDelta } from "@/lib/format";

import styles from "./compare.module.css";
import type { CompareProfile, MixFacts } from "./compare-metrics";
import {
  BarRow,
  Delta,
  DeltaCell,
  NEGLIGIBLE,
  ScaleRow,
  Swatch,
  TIER_SEGMENT,
} from "./compare-ui";
import {
  LinkedLegend,
  linkedRow,
  Readout,
  RowKey,
  useLinked,
  type Linked,
} from "@/components/charts/linked";
import { SortHead, useColumnSort } from "@/components/charts/SortHead";

type MarketColumn = "bucket" | "a" | "b" | "delta";
type CountryColumn = "code" | "a" | "b" | "delta";

function MarketBar({ mix, link }: { mix: MixFacts; link: Linked<MarketBucket> }) {
  const tiers = mix.split?.tiers ?? [];
  return (
    <BarRow
      label={mix.label}
      description={`${mix.label}: ${tiers
        .map((tier) => `${formatShare(tier.weight)} ${MARKET_LONG[tier.bucket]}`)
        .join(", ")}`}
      segments={tiers.map((tier) => ({
        key: tier.bucket,
        weight: tier.weight,
        className: TIER_SEGMENT[tier.bucket],
      }))}
      total={mix.markets?.placed ?? 0}
      link={link}
    />
  );
}

/**
 * Where each mix's money is domiciled, on the Markets lens's own arithmetic.
 *
 * Each bar draws the weight its mix can place, as that lens does; what it cannot place is
 * a figure of its own under the bars and never a fourth segment.
 */
export function MarketsPanel({
  profile,
  provider,
  onProvider,
}: {
  profile: CompareProfile;
  provider: Provider;
  onProvider: (next: Provider) => void;
}) {
  const link = useLinked<MarketBucket>();
  const marketSort = useColumnSort<MarketColumn>();
  const countrySort = useColumnSort<CountryColumn>();
  const { a, b, marketRows, countryShifts } = profile;
  if (!a.markets || !b.markets) return null;
  const unplaced = a.markets.unplaced > NEGLIGIBLE || b.markets.unplaced > NEGLIGIBLE;
  const lit = marketRows.find((row) => row.bucket === link.active) ?? null;
  const markets = marketSort.order(marketRows, {
    bucket: (x, y) => marketRows.indexOf(x) - marketRows.indexOf(y),
    a: (x, y) => x.weightA - y.weightA,
    b: (x, y) => x.weightB - y.weightB,
    delta: (x, y) => x.delta - y.delta,
  });
  const countries = countrySort.order(countryShifts, {
    code: (x, y) => x.code.localeCompare(y.code),
    a: (x, y) => x.weightA - y.weightA,
    b: (x, y) => x.weightB - y.weightB,
    delta: (x, y) => x.delta - y.delta,
  });

  return (
    <section className="panel" aria-labelledby="compare-markets-title">
      <div className="panel__head">
        <div className={styles.panelHeadGroup}>
          <h2 id="compare-markets-title" className="panel__title">
            Markets
          </h2>
          {/* The convention is named once, here, so no label below repeats it. */}
          <span className="chip chip--date" data-convention={provider}>
            {PROVIDER_SHORT[provider]} · {formatDateLong(TIER_AS_OF)}
            <InfoTip label="Country classification">
              Country classification version.
            </InfoTip>
          </span>
        </div>
        <div className="row" role="group" aria-label="Market classification convention">
          {PROVIDERS.map((option) => (
            <button
              key={option}
              type="button"
              className="btn btn--sm"
              aria-pressed={provider === option}
              onClick={() => onProvider(option)}
            >
              {PROVIDER_SHORT[option]}
            </button>
          ))}
        </div>
      </div>

      <div className="panel__body stack">
        <div className={styles.bars}>
          <MarketBar mix={a} link={link} />
          <MarketBar mix={b} link={link} />
          <ScaleRow />
        </div>

        <LinkedLegend
          label="Markets"
          items={marketRows.map((row) => ({
            key: row.bucket,
            label: row.bucket,
            swatch: TIER_SEGMENT[row.bucket],
            tip: <InfoTip label={row.bucket}>{row.label}</InfoTip>,
          }))}
          link={link}
        />

        <Readout>
          {lit
            ? `${lit.label}: ${a.label} ${formatShare(lit.weightA)} · ${b.label} ${formatShare(lit.weightB)} · difference ${formatSignedDelta(lit.delta)}`
            : "Select a market to light it in both bars and in the table."}
        </Readout>

        {unplaced ? (
          <p className="small muted">
            Not in the bars: {a.label} {formatShare(a.markets.unplaced)}, {b.label}{" "}
            {formatShare(b.markets.unplaced)} (cash, derivatives or no classified
            country). Each bar shows its mix&apos;s placed weight.
          </p>
        ) : null}

        <TableScroll label="Markets compared">
          <table className={`table ${styles.compact}`}>
            <caption className="visually-hidden">
              Market split comparison between {a.label} and {b.label}, as shares of each
              whole mix.
            </caption>
            <thead>
              <tr>
                <SortHead label="Market" column="bucket" sort={marketSort} />
                <SortHead label={a.label} column="a" sort={marketSort} numeric />
                <SortHead label={b.label} column="b" sort={marketSort} numeric />
                <SortHead
                  label="Diff"
                  column="delta"
                  sort={marketSort}
                  numeric
                  tip={
                    <InfoTip label="Difference" inline>
                      {`${a.label} minus ${b.label}`}
                    </InfoTip>
                  }
                />
              </tr>
            </thead>
            <tbody>
              {markets.map((row) => (
                <tr key={row.bucket} {...linkedRow(link, row.bucket)}>
                  <th scope="row">
                    <RowKey>
                      <Swatch className={TIER_SEGMENT[row.bucket]} />
                      {row.bucket}
                    </RowKey>
                  </th>
                  <td className="num">{formatShare(row.weightA)}</td>
                  <td className="num">{formatShare(row.weightB)}</td>
                  <DeltaCell a={row.weightA} b={row.weightB} />
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total placed</th>
                <td className="num">{formatShare(a.markets.placed)}</td>
                <td className="num">{formatShare(b.markets.placed)}</td>
                <DeltaCell a={a.markets.placed} b={b.markets.placed} />
              </tr>
            </tfoot>
          </table>
        </TableScroll>

        {countryShifts.length > 0 ? (
          <details className={styles.disclosure}>
            <summary>Biggest country differences ({countryShifts.length})</summary>
            <div className={styles.disclosureBody}>
              <TableScroll label="Biggest country differences">
                <table className={`tier-edge table ${styles.compact}`}>
                  <caption className="visually-hidden">
                    The countries whose weight differs most between {a.label} and{" "}
                    {b.label}.
                  </caption>
                  <thead>
                    <tr>
                      <SortHead label="Country" column="code" sort={countrySort} />
                      <SortHead label={a.label} column="a" sort={countrySort} numeric />
                      <SortHead label={b.label} column="b" sort={countrySort} numeric />
                      <SortHead
                        label="Diff (A − B)"
                        column="delta"
                        sort={countrySort}
                        numeric
                      />
                    </tr>
                  </thead>
                  <tbody>
                    {countries.map((row) => (
                      <tr key={row.code} data-tier={row.tier}>
                        <th scope="row">
                          <span className="country-tag">
                            <span aria-hidden="true">{flagEmoji(row.code)}</span>{" "}
                            {row.code}
                          </span>
                        </th>
                        <td className="num">{formatShare(row.weightA)}</td>
                        <td className="num">{formatShare(row.weightB)}</td>
                        <td className="num">
                          <Delta value={row.delta} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </div>
          </details>
        ) : null}
      </div>
    </section>
  );
}
