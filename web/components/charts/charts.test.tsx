import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  LinkedLegend,
  linkedRow,
  Readout,
  RowKey,
  StackedBar,
  Swatch,
  useLinked,
} from "./linked";
import { SortHead, useColumnSort } from "./SortHead";

afterEach(cleanup);

type Bucket = "alpha" | "beta" | "gamma";

const ITEMS: ReadonlyArray<{
  key: Bucket;
  label: string;
  swatch: string;
  weight: number;
  count: number;
}> = [
  { key: "alpha", label: "Alpha", swatch: "bar__seg--us", weight: 0.6, count: 10 },
  { key: "beta", label: "Beta", swatch: "bar__seg--dm", weight: 0.3, count: 25 },
  { key: "gamma", label: "Gamma", swatch: "bar__seg--em", weight: 0.1, count: 5 },
];

function ChartHarness() {
  const link = useLinked<Bucket>();
  const sort = useColumnSort<"key" | "weight" | "count">();
  const lit = ITEMS.find((item) => item.key === link.active) ?? null;
  const rows = sort.order(ITEMS, {
    key: (a, b) => a.label.localeCompare(b.label),
    weight: (a, b) => a.weight - b.weight,
    count: (a, b) => a.count - b.count,
  });

  return (
    <div>
      <StackedBar
        description="Test split"
        segments={ITEMS.map((item) => ({
          key: item.key,
          weight: item.weight,
          className: item.swatch,
        }))}
        total={1}
        link={link}
      />
      <LinkedLegend
        label="Test legend"
        items={ITEMS.map((item) => ({
          key: item.key,
          label: item.label,
          swatch: item.swatch,
          tip: (
            <button type="button" aria-label={`About ${item.label}`}>
              ?
            </button>
          ),
        }))}
        link={link}
      />
      <Readout>{lit ? `Lit: ${lit.label}` : "Idle readout"}</Readout>
      <table>
        <thead>
          <tr>
            <SortHead label="Name" column="key" sort={sort} rowSpan={2} />
            <SortHead label="Weight" column="weight" sort={sort} numeric />
            <SortHead label="Count" column="count" sort={sort} numeric />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} {...linkedRow(link, row.key)}>
              <th scope="row">
                <RowKey>
                  <Swatch className={row.swatch} />
                  {row.label}
                </RowKey>
              </th>
              <td>{row.weight}</td>
              <td>{row.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" onClick={sort.reset}>
        Reset sort
      </button>
    </div>
  );
}

describe("shared linked charts and SortHead", () => {
  it("lights bar segments, legend button, readout, and row together across hover, focus, and click pin", () => {
    const { container } = render(<ChartHarness />);
    const alphaBtn = screen.getByRole("button", { name: "Alpha" });
    const betaSeg = container.querySelector('.bar__seg[data-key="beta"]') as HTMLElement;

    expect(screen.getByText("Idle readout")).toBeTruthy();

    fireEvent.focus(alphaBtn);
    expect(container.querySelectorAll('.bar__seg[data-lit="true"]')).toHaveLength(1);
    expect(container.querySelectorAll('.bar__seg[data-dim="true"]')).toHaveLength(2);
    expect(container.querySelectorAll('tbody tr[data-lit="true"]')).toHaveLength(1);
    expect(screen.getByText("Lit: Alpha")).toBeTruthy();

    fireEvent.blur(alphaBtn);
    expect(container.querySelectorAll('[data-lit="true"]')).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Beta" }));
    expect(
      screen.getByRole("button", { name: "Beta" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(betaSeg.getAttribute("data-lit")).toBe("true");

    fireEvent.mouseEnter(betaSeg);
    fireEvent.click(betaSeg);
    expect(
      screen.getByRole("button", { name: "Beta" }).getAttribute("aria-pressed"),
    ).toBe("false");
    expect(container.querySelectorAll('[data-lit="true"]')).toHaveLength(0);
  });

  it("keeps optional tip adjacent to button and toggles aria-sort / reset cleanly", () => {
    render(<ChartHarness />);
    const alphaBtn = screen.getByRole("button", { name: "Alpha" });
    const tipBtn = screen.getByRole("button", { name: "About Alpha" });
    expect(alphaBtn.contains(tipBtn)).toBe(false);

    const table = screen.getByRole("table");
    const countBtn = within(table).getByRole("button", { name: "Count" });
    const nameTh = within(table).getByRole("columnheader", { name: "Name" });
    expect(nameTh.getAttribute("rowspan")).toBe("2");
    expect(table.querySelectorAll('th[aria-sort="none"]')).toHaveLength(3);

    fireEvent.click(countBtn);
    expect(countBtn.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    const descOrder = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("th")?.textContent?.trim());
    expect(descOrder).toEqual(["Beta", "Alpha", "Gamma"]);

    fireEvent.click(countBtn);
    expect(countBtn.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    const ascOrder = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("th")?.textContent?.trim());
    expect(ascOrder).toEqual(["Gamma", "Alpha", "Beta"]);

    fireEvent.click(screen.getByRole("button", { name: "Reset sort" }));
    expect(table.querySelectorAll('th[aria-sort="none"]')).toHaveLength(3);
  });
});
