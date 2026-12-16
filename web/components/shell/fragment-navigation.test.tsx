import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encodeComparison, encodePortfolio, fundWeights } from "@/lib/fragment";
import type { Portfolio } from "@/lib/types";
import { encodeView } from "@/lib/view-fragment";

const mocks = vi.hoisted(() => ({
  pathname: "/funds/",
  push: vi.fn(),
  hits: [] as Array<{
    kind: "company";
    id: string;
    label: string;
    detail: string;
    href: string;
    score: number;
  }>,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("./SearchPalette", () => ({ SearchPalette: () => null }));
vi.mock("@/lib/use-release", () => ({
  useKnownRelease: () => ({ as_of: "2026-12-16.1" }),
  useRelease: () => ({ status: "ready", data: {}, error: null }),
  useCatalogue: () => ({ status: "ready", data: { funds: {} }, error: null }),
  useCompanyIndex: () => ({ status: "ready", data: { companies: [] }, error: null }),
}));
vi.mock("@/lib/search", () => ({ searchAll: () => mocks.hits }));

const PORTFOLIO: Portfolio = {
  mode: "bp",
  entries: [{ kind: "fund", key: "VOO", amount: 10_000 }],
};
const APPLE = {
  kind: "company" as const,
  id: "c_0000320193",
  label: "Apple Inc",
  detail: "AAPL",
  href: "/c/#c_0000320193",
  score: 1000,
};

beforeEach(() => {
  mocks.push.mockReset();
  mocks.pathname = "/funds/";
  mocks.hits = [];
  window.history.replaceState(null, "", "/");
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});

afterEach(() => {
  cleanup();
  document.getElementById("main")?.remove();
});

describe("fragment navigation", () => {
  it("SkipLink focuses main without changing the fragment", async () => {
    window.history.replaceState(null, "", "/#v3.keep-this-fragment");
    const { SkipLink } = await import("./SkipLink");
    const main = document.createElement("main");
    main.id = "main";
    const scroll = vi.fn();
    main.scrollIntoView = scroll;
    document.body.appendChild(main);

    render(<SkipLink />);
    fireEvent.click(screen.getByRole("link", { name: "Skip to content" }));

    expect(window.location.hash).toBe("#v3.keep-this-fragment");
    expect(main.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(main);
    expect(scroll).toHaveBeenCalled();
  });

  it("keeps the portfolio in the Sidebar's Compare, Portfolio and Companies links", async () => {
    vi.resetModules();
    window.history.replaceState(null, "", `/#${encodePortfolio(PORTFOLIO)}`);
    mocks.pathname = "/funds/";
    const { Sidebar } = await import("./Sidebar");
    const { container } = render(<Sidebar />);
    const href = (label: string) =>
      container.querySelector(`a[aria-label="${label}"]`)?.getAttribute("href");

    expect(href("Compare")).toBe(
      `/compare/#${encodeComparison(fundWeights(PORTFOLIO), [])}`,
    );
    expect(href("Portfolio")).toBe(
      `/#${encodeView({ portfolio: PORTFOLIO, lens: "companies" })}`,
    );
    expect(href("Companies")).toBe(`/c/#${encodePortfolio(PORTFOLIO)}`);
  });

  it("leaves the current section's Sidebar link bare", async () => {
    vi.resetModules();
    window.history.replaceState(null, "", `/#${encodePortfolio(PORTFOLIO)}`);
    mocks.pathname = "/compare/";
    const { Sidebar } = await import("./Sidebar");
    const { container } = render(<Sidebar />);
    const href = (label: string) =>
      container.querySelector(`a[aria-label="${label}"]`)?.getAttribute("href");

    expect(href("Compare")).not.toContain("#");
    expect(href("Portfolio")).toBe(
      `/#${encodeView({ portfolio: PORTFOLIO, lens: "companies" })}`,
    );
  });

  it("keeps the portfolio in Portfolio while on the X-Ray route", async () => {
    vi.resetModules();
    window.history.replaceState(null, "", `/#${encodePortfolio(PORTFOLIO)}`);
    mocks.pathname = "/x/";
    const { Sidebar } = await import("./Sidebar");
    const { container } = render(<Sidebar />);
    const href = (label: string) =>
      container.querySelector(`a[aria-label="${label}"]`)?.getAttribute("href");

    // /x/ is in Portfolio's nav section but is not Portfolio's destination; clicking
    // Portfolio navigates to /, so the link must carry the portfolio there.
    expect(href("Portfolio")).toBe(
      `/#${encodeView({ portfolio: PORTFOLIO, lens: "companies" })}`,
    );
  });

  it("opens a company search hit with the portfolio in the fragment", async () => {
    vi.resetModules();
    window.history.replaceState(null, "", `/#${encodePortfolio(PORTFOLIO)}`);
    mocks.pathname = "/funds/";
    mocks.hits = [APPLE];
    const { SearchDialog } = await import("./SearchDialog");
    render(<SearchDialog open onOpenChange={() => {}} />);

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "apple" } });
    fireEvent.click(screen.getByRole("option"));

    expect(mocks.push).toHaveBeenCalledWith(
      `/c/#${encodeView({ portfolio: PORTFOLIO, companyId: APPLE.id })}`,
    );
  });

  it("writes a company search hit straight into the fragment on /c/", async () => {
    vi.resetModules();
    window.history.replaceState(null, "", `/c/#${encodePortfolio(PORTFOLIO)}`);
    mocks.pathname = "/c/";
    mocks.hits = [APPLE];
    const { SearchDialog } = await import("./SearchDialog");
    render(<SearchDialog open onOpenChange={() => {}} />);

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "apple" } });
    fireEvent.click(screen.getByRole("option"));

    expect(mocks.push).not.toHaveBeenCalled();
    expect(window.location.hash).toBe(
      `#${encodeView({ portfolio: PORTFOLIO, companyId: APPLE.id })}`,
    );
  });
});
