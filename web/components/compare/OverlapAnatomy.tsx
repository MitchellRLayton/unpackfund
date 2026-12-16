"use client";

import { MARKET_BUCKETS } from "@/components/lenses/lens-math";
import { TableScroll } from "@/components/TableScroll";
import { formatCount, formatPct1, formatShare } from "@/lib/format";

import styles from "./compare.module.css";
import type { CompareProfile, FundPair, SharedPlacement } from "./compare-metrics";
import {
  BarRow,
  DeltaCell,
  NEGLIGIBLE,
  ScaleRow,
  StackedBar,
  Swatch,
  TIER_SEGMENT,
} from "./compare-ui";
import {
  LinkedLegend,
  linkedRow,
  Readout,
  RowKey,
  useLinked,
} from "@/components/charts/linked";
import { SortHead, useColumnSort } from "@/components/charts/SortHead";

type Part = "shared" | "tilt" | "alone";

interface PartRow {
  part: Part;
  order: number;
  label: string;
  a: number;
  b: number;
  companies: string;
  /** The legend and row swatch, which stands for both sides at once. */
  swatch: string;
}

type PartColumn = "part" | "a" | "b" | "delta";
type PairColumn = "pair" | "a" | "b" | "overlap" | "companies";

/** More pairs than this arrive folded, so the panel keeps its length. */
const PAIRS_OPEN = 12;

/** Where the shared weight sits: markets as a bar of that weight, sizes in words. */
function Shared({
  placement,
  profile,
}: {
  placement: SharedPlacement;
  profile: CompareProfile;
}) {
  const { markets, sizes } = placement;
  const total = profile.overlapPct;
  const { bandLabels } = profile;
  const marketWords = markets
    ? MARKET_BUCKETS.map(
        (tier) =>
          `${tier} ${formatShare(markets.byTier[tier])} (${formatPct1(markets.byTier[tier] / total)} of it)`,
      )
    : [];

  return (
    <div className={styles.sharedBox}>
      <h3 className={styles.subhead}>
        Where the {formatShare(total)} shared weight sits
      </h3>
      {markets ? (
        <div className="stack stack--tight">
          <StackedBar
            description={`Shared weight by market: ${marketWords.join(", ")}`}
            segments={MARKET_BUCKETS.map((tier) => ({
              key: tier,
              weight: markets.byTier[tier],
              className: TIER_SEGMENT[tier],
            }))}
            total={total}
          />
          <p className="small">
            {marketWords.join(" · ")}
            {markets.unplaced > NEGLIGIBLE
              ? ` · no classified country ${formatShare(markets.unplaced)}`
              : ""}
          </p>
        </div>
      ) : null}
      {sizes ? (
        <p className="small">
          {bandLabels.giant} + {bandLabels.large} {formatShare(sizes.giantLarge)} (
          {formatPct1(sizes.giantLarge / total)} of it) · {bandLabels.mid}–
          {bandLabels.micro} {formatShare(sizes.midMicro)} (
          {formatPct1(sizes.midMicro / total)} of it)
          {sizes.unplaced > NEGLIGIBLE
            ? ` · unsized companies ${formatShare(sizes.unplaced)}`
            : ""}
        </p>
      ) : null}
    </div>
  );
}

/** Every fund of one mix against every fund of the other, each taken whole. */
function Pairs({ pairs, profile }: { pairs: FundPair[]; profile: CompareProfile }) {
  const sort = useColumnSort<PairColumn>();
  const rows = sort.order(pairs, {
    pair: (x, y) => `${x.a} ${x.b}`.localeCompare(`${y.a} ${y.b}`),
    a: (x, y) => x.weightA - y.weightA,
    b: (x, y) => x.weightB - y.weightB,
    overlap: (x, y) => x.overlap - y.overlap,
    companies: (x, y) => x.sharedCompanies - y.sharedCompanies,
  });

  return (
    <details className={styles.disclosure} open={pairs.length <= PAIRS_OPEN}>
      <summary>Fund against fund ({formatCount(pairs.length)} pairs)</summary>
      <div className={`${styles.disclosureBody} stack stack--tight`}>
        <p className="small muted">
          Each pair compares the two funds whole, whatever their weight in a mix, so these
          figures do not add up to the overlap above.
        </p>
        <TableScroll label="Fund against fund">
          <table className={`table ${styles.compact}`}>
            <caption className="visually-hidden">
              Overlap between each fund of {profile.a.label} and each fund of{" "}
              {profile.b.label}.
            </caption>
            <thead>
              <tr>
                <SortHead label="Pair" column="pair" sort={sort} />
                <SortHead
                  label={`In ${profile.a.label}`}
                  column="a"
                  sort={sort}
                  numeric
                />
                <SortHead
                  label={`In ${profile.b.label}`}
                  column="b"
                  sort={sort}
                  numeric
                />
                <SortHead label="Pair overlap" column="overlap" sort={sort} numeric />
                <SortHead
                  label="Shared companies"
                  column="companies"
                  sort={sort}
                  numeric
                />
              </tr>
            </thead>
            <tbody>
              {rows.map((pair) => (
                <tr key={`${pair.a} ${pair.b}`}>
                  <th scope="row">
                    {pair.a} <span aria-hidden="true">↔</span>
                    <span className="visually-hidden">and</span> {pair.b}
                  </th>
                  <td className="num">{formatPct1(pair.weightA)}</td>
                  <td className="num">{formatPct1(pair.weightB)}</td>
                  <td className="num">
                    <RowKey>
                      <span
                        className={styles.dot}
                        style={{ background: pair.band.token }}
                        aria-hidden="true"
                      />
                      {formatShare(pair.overlap)}
                      <span className="visually-hidden">, {pair.band.label}</span>
                    </RowKey>
                  </td>
                  <td className="num">{formatCount(pair.sharedCompanies)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </div>
    </details>
  );
}

/**
 * Each mix's traced weight in three parts: what both hold, extra weight in companies both
 * hold, and companies the other does not hold at all.
 *
 * Both bars are drawn on the whole mix, so the shared segment is the same length in each,
 * which is what makes it one number. The three parts sum to the mix's traced weight
 * (`overlap + onlyA`), and the rest of the track is what was not traced to a company.
 */
export function OverlapAnatomy({ profile }: { profile: CompareProfile }) {
  const link = useLinked<Part>();
  const sort = useColumnSort<PartColumn>();
  const { a, b, overlapPct, onlyA, onlyB, overlapBand, parts, sharedPlacement } = profile;
  const longA = overlapPct + onlyA;
  const longB = overlapPct + onlyB;
  const hasShorts = parts.shortA < -NEGLIGIBLE || parts.shortB < -NEGLIGIBLE;
  const barScale = Math.max(1, longA, longB);
  const untraced =
    barScale <= 1 + NEGLIGIBLE && (1 - longA > NEGLIGIBLE || 1 - longB > NEGLIGIBLE);
  const shortSummaries = [
    parts.shortA < -NEGLIGIBLE ? `${a.label} ${formatShare(parts.shortA)}` : null,
    parts.shortB < -NEGLIGIBLE ? `${b.label} ${formatShare(parts.shortB)}` : null,
  ].filter((item): item is string => item !== null);

  const partRows: PartRow[] = [
    {
      part: "shared",
      order: 0,
      label: "Shared weight (overlap)",
      a: overlapPct,
      b: overlapPct,
      companies: `${formatCount(profile.sharedCount)} in both`,
      swatch: styles.partShared ?? "",
    },
    {
      part: "tilt",
      order: 1,
      label: "Extra weight in shared companies",
      a: parts.tiltA,
      b: parts.tiltB,
      companies: `${formatCount(parts.tiltACount)} higher in ${a.label} · ${formatCount(parts.tiltBCount)} higher in ${b.label}`,
      swatch: styles.swatchTilt ?? "",
    },
    {
      part: "alone",
      order: 2,
      label: "Companies only one mix holds",
      a: parts.aloneA,
      b: parts.aloneB,
      companies: `${formatCount(profile.onlyACount)} only in ${a.label} · ${formatCount(profile.onlyBCount)} only in ${b.label}`,
      swatch: styles.swatchOnly ?? "",
    },
  ];
  const lit = partRows.find((row) => row.part === link.active) ?? null;
  const rows = sort.order(partRows, {
    part: (x, y) => x.order - y.order,
    a: (x, y) => x.a - y.a,
    b: (x, y) => x.b - y.b,
    delta: (x, y) => x.a - x.b - (y.a - y.b),
  });

  const bar = (side: "a" | "b") => {
    const mix = side === "a" ? a : b;
    const other = side === "a" ? b : a;
    const tilt = side === "a" ? parts.tiltA : parts.tiltB;
    const alone = side === "a" ? parts.aloneA : parts.aloneB;
    return (
      <BarRow<Part>
        label={mix.label}
        description={`${mix.label}: ${formatShare(overlapPct)} shared with ${other.label}, ${formatShare(tilt)} extra weight in shared companies, ${formatShare(alone)} in companies ${other.label} does not hold`}
        segments={[
          { key: "shared", weight: overlapPct, className: styles.partShared },
          {
            key: "tilt",
            weight: tilt,
            className: side === "a" ? styles.partTiltA : styles.partTiltB,
          },
          {
            key: "alone",
            weight: alone,
            className: side === "a" ? styles.partOnlyA : styles.partOnlyB,
          },
        ]}
        total={barScale}
        link={link}
      />
    );
  };

  return (
    <section className="panel" aria-labelledby="compare-anatomy-title">
      <div className="panel__head">
        <div className={styles.panelHeadGroup}>
          <h2 id="compare-anatomy-title" className="panel__title">
            Overlap anatomy
          </h2>
          <span className={`small ${styles.mixSide}`}>
            <span
              className={styles.dot}
              style={{ background: overlapBand.token }}
              aria-hidden="true"
            />
            {overlapBand.label} · {overlapBand.gloss.toLowerCase()}
          </span>
        </div>
        <span className="chip">
          {formatCount(profile.sharedCount)} shared · {formatCount(profile.unionCount)}{" "}
          total
        </span>
      </div>

      <div className="panel__body stack">
        <div className={styles.bars}>
          {bar("a")}
          {bar("b")}
          <ScaleRow max={barScale} />
        </div>

        <LinkedLegend
          label="Parts of each mix"
          items={partRows.map((row) => ({
            key: row.part,
            label: row.label,
            swatch: row.swatch,
          }))}
          link={link}
        />

        <Readout>
          {lit
            ? `${lit.label}: ${a.label} ${formatShare(lit.a)} · ${b.label} ${formatShare(lit.b)}`
            : "Select a part to light it in both bars and in the table."}
        </Readout>

        {sharedPlacement ? (
          <Shared placement={sharedPlacement} profile={profile} />
        ) : null}

        <TableScroll label="Overlap breakdown">
          <table className={`table ${styles.compact} ${styles.anatomy}`}>
            <caption className="visually-hidden">
              The shared weight, each mix&apos;s extra weight in shared companies, and the
              companies only one mix holds.
            </caption>
            <thead>
              <tr>
                <SortHead label="Part" column="part" sort={sort} />
                <SortHead label={a.label} column="a" sort={sort} numeric />
                <SortHead label={b.label} column="b" sort={sort} numeric />
                <SortHead label="Diff" column="delta" sort={sort} numeric />
                <th scope="col" className="num">
                  Companies
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.part} {...linkedRow(link, row.part)}>
                  <th scope="row">
                    <RowKey>
                      <Swatch className={row.swatch} />
                      {row.label}
                    </RowKey>
                  </th>
                  <td className="num">{formatShare(row.a)}</td>
                  <td className="num">{formatShare(row.b)}</td>
                  <DeltaCell a={row.a} b={row.b} />
                  <td className="num">{row.companies}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">
                  {hasShorts ? "Traced to a company (long)" : "Traced to a company"}
                </th>
                <td className="num">{formatShare(longA)}</td>
                <td className="num">{formatShare(longB)}</td>
                <DeltaCell a={longA} b={longB} />
                <td className="num">{formatCount(profile.unionCount)} in either</td>
              </tr>
            </tfoot>
          </table>
        </TableScroll>

        <p className="small muted">
          Extra weight is what a mix holds in a shared company beyond the other&apos;s.
          {untraced ? " The empty end of a bar is weight not traced to a company." : ""}
          {hasShorts
            ? ` Overlap counts long positions only; short company positions (${shortSummaries.join(", ")}) are excluded here and netted into Covered above (${a.label} ${formatShare(a.coverage)}, ${b.label} ${formatShare(b.coverage)}).`
            : ""}
        </p>

        {profile.fundPairs.length > 0 ? (
          <Pairs pairs={profile.fundPairs} profile={profile} />
        ) : null}
      </div>
    </section>
  );
}
