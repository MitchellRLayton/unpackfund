import type { CompanySizes, Ledger, SizeBand } from "./types";

export const SIZE_BANDS: readonly SizeBand[] = [
  "giant",
  "large",
  "mid",
  "small",
  "micro",
];

export const SIZE_BAND_LABELS: Record<SizeBand, string> = {
  giant: "Giant",
  large: "Large",
  mid: "Mid",
  small: "Small",
  micro: "Micro",
};

/** Standardized five-hue segment classes defined in `app/globals.css`. */
export const SIZE_BAND_SEGMENT: Record<SizeBand, string> = {
  giant: "bar__seg--band-giant",
  large: "bar__seg--band-large",
  mid: "bar__seg--band-mid",
  small: "bar__seg--band-small",
  micro: "bar__seg--band-micro",
};

export interface SizeBandRow {
  band: SizeBand;
  label: string;
  /** Fraction of the whole portfolio (not renormalised). */
  weight: number;
  companies: number;
}

export interface SizeSplit {
  rows: SizeBandRow[];
  /** Sum of positive company weights placed into a size band. */
  placed: number;
  /** Positive-weight companies in the ledger without a size band in `sizes.caps`. */
  unsizedCompanies: number;
  /** Remaining portfolio weight outside companies (cash, unmapped bonds/positions, shorts). */
  otherUnplaced: number;
  /** Total share not drawn in the 5-band bar (`1 - placed`). */
  unplaced: number;
  placedCount: number;
}

/**
 * Sum resolved positive-weight ledger holdings across the five published size bands.
 *
 * Weights stay over the whole portfolio (never silently renormalised over placed weight),
 * and unplaced weight distinguishes unsized companies from cash/non-company exposure.
 */
export function computeSizeSplit(
  ledger: Pick<Ledger, "rows">,
  sizes: CompanySizes,
): SizeSplit {
  const totals: Record<SizeBand, { weight: number; companies: number }> = {
    giant: { weight: 0, companies: 0 },
    large: { weight: 0, companies: 0 },
    mid: { weight: 0, companies: 0 },
    small: { weight: 0, companies: 0 },
    micro: { weight: 0, companies: 0 },
  };

  let placed = 0;
  let unsizedCompanies = 0;
  let placedCount = 0;

  for (const row of ledger.rows) {
    if (row.weight <= 0) continue;
    const entry = sizes.caps[row.company_id];
    const bucket = entry ? totals[entry.band] : undefined;
    if (!bucket) {
      unsizedCompanies += row.weight;
      continue;
    }
    bucket.weight += row.weight;
    bucket.companies += 1;
    placed += row.weight;
    placedCount += 1;
  }

  const rows: SizeBandRow[] = SIZE_BANDS.map((band) => ({
    band,
    label: sizes.band_labels?.[band] ?? SIZE_BAND_LABELS[band],
    weight: totals[band].weight,
    companies: totals[band].companies,
  }));

  return {
    rows,
    placed,
    unsizedCompanies,
    otherUnplaced: Math.max(0, 1 - placed - unsizedCompanies),
    unplaced: Math.max(0, 1 - placed),
    placedCount,
  };
}
