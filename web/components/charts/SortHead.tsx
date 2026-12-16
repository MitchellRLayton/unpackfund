"use client";

/**
 * Shared sortable column headers following the `th[aria-sort]` + `.table__sort` contract.
 *
 * A table starts in the order the page computed (`state === null`) with no column marked
 * unless an explicit initial state is provided, so rows never reshuffle until asked.
 */

import { useCallback, useState, type ReactNode } from "react";

import {
  nextSort,
  sortBy,
  type SortDirection,
  type SortState,
} from "@/components/lenses/lens-math";

export interface ColumnSort<K extends string> {
  state: SortState<K> | null;
  choose: (key: K, first: SortDirection) => void;
  reset: () => void;
  /** A sorted copy; ties keep the order the rows arrived in. */
  order: <T>(rows: readonly T[], compare: Record<K, (a: T, b: T) => number>) => T[];
}

/** Hook managing optional column sort state with stable fallback ordering. */
export function useColumnSort<K extends string>(
  initial: SortState<K> | null = null,
): ColumnSort<K> {
  const [state, setState] = useState<SortState<K> | null>(initial);
  const reset = useCallback(() => setState(initial), [initial]);
  return {
    state,
    choose: (key, first) =>
      setState((current) =>
        current ? nextSort(current, key, first) : { key, direction: first },
      ),
    reset,
    order: (rows, compare) => (state ? sortBy(rows, state, compare) : [...rows]),
  };
}

/** Clickable `<th scope="col" aria-sort>` header with optional adjacent InfoTip. */
export function SortHead<K extends string>({
  label,
  column,
  sort,
  numeric = false,
  first,
  rowSpan,
  tip,
}: {
  label: ReactNode;
  column: K;
  sort: ColumnSort<K>;
  numeric?: boolean;
  first?: SortDirection;
  rowSpan?: number;
  /** An info button, placed beside the sort button and never inside it. */
  tip?: ReactNode;
}) {
  const active = sort.state?.key === column ? sort.state.direction : null;
  const initialDirection: SortDirection = first ?? (numeric ? "descending" : "ascending");
  return (
    <th
      scope="col"
      rowSpan={rowSpan}
      className={numeric ? "num" : undefined}
      aria-sort={active ?? "none"}
    >
      <button
        type="button"
        className="table__sort"
        // Numbers are most useful largest first; names read from the top of the list.
        onClick={() => sort.choose(column, initialDirection)}
      >
        {label}
      </button>
      {tip}
    </th>
  );
}
