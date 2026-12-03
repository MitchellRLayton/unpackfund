"use client";

/**
 * Sortable columns for `/compare`'s short tables, on the lenses' own sort arithmetic and
 * the same `th[aria-sort]` + `.table__sort` contract.
 *
 * A table starts in the order the page computed it, with no column marked, so nothing
 * moves until a visitor asks.
 */

import { useState, type ReactNode } from "react";

import {
  nextSort,
  sortBy,
  type SortDirection,
  type SortState,
} from "@/components/lenses/lens-math";

export interface ColumnSort<K extends string> {
  state: SortState<K> | null;
  choose: (key: K, first: SortDirection) => void;
  /** A sorted copy; ties keep the order the rows arrived in. */
  order: <T>(rows: readonly T[], compare: Record<K, (a: T, b: T) => number>) => T[];
}

export function useColumnSort<K extends string>(): ColumnSort<K> {
  const [state, setState] = useState<SortState<K> | null>(null);
  return {
    state,
    choose: (key, first) =>
      setState((current) =>
        current ? nextSort(current, key, first) : { key, direction: first },
      ),
    order: (rows, compare) => (state ? sortBy(rows, state, compare) : [...rows]),
  };
}

export function SortHead<K extends string>({
  label,
  column,
  sort,
  numeric = false,
  tip,
}: {
  label: ReactNode;
  column: K;
  sort: ColumnSort<K>;
  numeric?: boolean;
  /** An info button, placed beside the sort button and never inside it. */
  tip?: ReactNode;
}) {
  const active = sort.state?.key === column ? sort.state.direction : null;
  return (
    <th scope="col" className={numeric ? "num" : undefined} aria-sort={active ?? "none"}>
      <button
        type="button"
        className="table__sort"
        // Numbers are most useful largest first; names read from the top of the list.
        onClick={() => sort.choose(column, numeric ? "descending" : "ascending")}
      >
        {label}
      </button>
      {tip}
    </th>
  );
}
