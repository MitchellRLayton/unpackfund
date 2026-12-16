import { beforeEach, describe, expect, it, vi } from "vitest";

import { encodePortfolio } from "./fragment";
import type { Portfolio } from "./types";

/**
 * The App Router can change `window.location.hash` without firing `hashchange` or
 * `popstate`, so the store cannot rely on those events alone. Its cached snapshot must
 * notice the URL changed and re-read it, and `sync()` must notify subscribers.
 */

const A: Portfolio = {
  mode: "bp",
  entries: [{ kind: "fund", key: "VOO", amount: 10_000 }],
};
const B: Portfolio = {
  mode: "bp",
  entries: [{ kind: "fund", key: "VTI", amount: 10_000 }],
};

async function freshStore() {
  vi.resetModules();
  return import("./fragment-store");
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("the fragment store follows history changes", () => {
  it("re-reads the snapshot when the fragment changes without an event", async () => {
    window.history.replaceState(null, "", `/#${encodePortfolio(A)}`);
    const store = await freshStore();
    const first = store.getSnapshot();
    expect(first.portfolio).toEqual(A);
    expect(store.getSnapshot()).toBe(first);

    window.history.replaceState(null, "", `/#${encodePortfolio(B)}`);
    const second = store.getSnapshot();
    expect(second.portfolio).toEqual(B);
    expect(second).not.toBe(first);
  });

  it("sync() notifies subscribers only when the fragment actually changed", async () => {
    window.history.replaceState(null, "", `/#${encodePortfolio(A)}`);
    const store = await freshStore();
    store.getSnapshot();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    window.history.replaceState(null, "", `/#${encodePortfolio(B)}`);
    store.sync();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().portfolio).toEqual(B);

    store.sync();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
