// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DataError,
  POINTER_PATH,
  POINTER_URL,
  clearShardCache,
  COMPANY_SHARD_COUNT,
  companyShardFor,
  COMPANY_SHARD_PREFIX,
  loadAliases,
  loadBenchmark,
  loadCompany,
  loadCompanyCountries,
  loadFund,
  loadRelease,
  loadSecurities,
  loadSecuritiesShard,
  loadTickers,
  resolveAlias,
  releaseUrl,
  shardFor,
  sha256Hex,
} from "./data";
import { COMPANY_SHARD } from "./fixtures/company-shard";
import type {
  CompanyShard,
  CompanyShardDocument,
  CompanyShardIndex,
  FundDocument,
  FundIndexShard,
  ReleaseDescriptor,
  SecuritiesShard,
} from "./types";

const RELEASE: ReleaseDescriptor = {
  schema_version: 2,
  kind: "release",
  as_of: "2026-10-30.1",
  generated_at: "2026-10-30T00:00:00Z",
  pipeline_git_sha: "abc1234",
  fund_count: 2,
  etf_count: 3,
  etf_classifier: "name_rule_v1",
  company_count: 2,
  coverage_histogram: {},
  mapping_rungs: {},
  asset_cat_counts: {},
  objects: {
    manifest: { path: "manifest.json", bytes: 10, sha256: "a".repeat(64) },
    tickers: { path: "tickers.json", bytes: 10, sha256: "b".repeat(64) },
    catalogue: { path: "catalogue.json", bytes: 10, sha256: "c".repeat(64) },
    fund_index: { prefix: "index/", shards: ["A", "V"], funds: 2 },
    companies: {
      index: { path: "companies/index.json", bytes: 10, sha256: "d".repeat(64) },
      prefix: "companies/",
      count: 1,
    },
  },
};

const FUND: FundDocument = {
  schema_version: 1,
  ticker: "VOO",
  fund_id: "S000002839",
  name: "VANGUARD 500 INDEX FUND",
  issuer: "VANGUARD INDEX FUNDS",
  as_of: "2026-06-30",
  filed_at: "2026-08-28",
  lag_days: 59,
  source: "SEC N-PORT",
  source_url: "https://www.sec.gov/example",
  coverage_pct: 90.3,
  holdings: [
    { company_id: "c_1", name: "X", ticker: "X", asset_cat: "equity", weight_bp: 100 },
  ],
  metrics: { hhi: 0, hhi_pct2: 0, effective_n: 0, top10_pct: 0 },
  warnings: [],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function shardForFunds(
  entries: Record<string, FundDocument>,
): Promise<FundIndexShard> {
  const funds: FundIndexShard["funds"] = {};
  for (const [ticker, fund] of Object.entries(entries)) {
    const bytes = new TextEncoder().encode(JSON.stringify(fund));
    funds[ticker] = { bytes: bytes.byteLength, sha256: await sha256Hex(bytes) };
  }
  return { as_of: RELEASE.as_of, funds };
}

/** A fetch that serves a release directory out of a map, the way R2 would. */
function releaseHost(files: Record<string, unknown>): (url: string) => Promise<Response> {
  const prefix = `https://data.unpackfund.com/releases/${RELEASE.as_of}/`;
  return async (url: string) => {
    const path = url.startsWith(prefix) ? url.slice(prefix.length) : url;
    if (!(path in files)) return new Response("missing", { status: 404 });
    return jsonResponse(files[path]);
  };
}

beforeEach(() => {
  clearShardCache();
});

describe("the pointer a production build reads", () => {
  it("is the live one, not the rehearsal prefix", () => {
    // A production bundle that reads staging/ looks healthy — the rehearsal prefix
    // held a byte-identical copy — and then moves when someone uploads a rehearsal.
    // The name carries the schema: `manifest.json` was the day-4 inventory pointer.
    expect(POINTER_PATH).toBe("latest/release.json");
    expect(POINTER_URL).toBe("https://data.unpackfund.com/latest/release.json");
  });
});

describe("the release descriptor", () => {
  it("accepts a schema-v2 pointer", async () => {
    const release = await loadRelease(async () => jsonResponse(RELEASE));
    expect(release.as_of).toBe("2026-10-30.1");
    expect(release.objects.fund_index.shards).toEqual(["A", "V"]);
  });

  it("refuses the day-4 inventory, which is not a descriptor", async () => {
    // The old pointer was a manifest with files[]; reading it as a descriptor
    // would silently give a release with no tickers, so it is refused.
    await expect(
      loadRelease(async () =>
        jsonResponse({ ...RELEASE, schema_version: 1, kind: undefined }),
      ),
    ).rejects.toThrowError(/does not describe a release/);
  });

  it("distinguishes an unreachable host from a missing release", async () => {
    await expect(
      loadRelease(async () => {
        throw new TypeError("Failed to fetch");
      }),
    ).rejects.toMatchObject({ kind: "network" });
    await expect(loadRelease(async () => jsonResponse({}, 404))).rejects.toMatchObject({
      kind: "status",
    });
  });

  it("refuses a non-JSON body without pretending it was a release", async () => {
    await expect(
      loadRelease(async () => new Response("<html>blocked</html>", { status: 200 })),
    ).rejects.toMatchObject({ kind: "schema" });
  });

  it("builds a release URL from the descriptor's as_of", () => {
    expect(releaseUrl(RELEASE, "funds/VOO.json")).toBe(
      "https://data.unpackfund.com/releases/2026-10-30.1/funds/VOO.json",
    );
  });
});

describe("shardFor", () => {
  it("is the ticker's first letter, with one shard for the rest", () => {
    expect(shardFor("VOO")).toBe("V");
    expect(shardFor("avuv")).toBe("A");
    expect(shardFor("1234")).toBe("_");
    expect(shardFor("")).toBe("_");
  });
});

describe("companyShardFor", () => {
  // The pairs the pipeline and the app must agree on, computed in Python as
  // `int.from_bytes(sha256(id).digest()[-2:], "big") % 512` and printed as three hex
  // digits. They are hand-checked on both sides, so a drift in either implementation
  // fails here rather than making every company page 404 in production.
  it("pins the key the pipeline computes in Python", async () => {
    const pairs: Array<[string, string]> = [
      ["c_0000320193", "1f5"],
      ["c_0000102909", "01d"],
      ["l_0000abcdef012345", "0e2"],
      ["f_0123456789abcdef", "0da"],
      ["c_0000001750", "0e6"],
      ["c_0000789019", "182"],
    ];
    for (const [companyId, shard] of pairs) {
      expect(await companyShardFor(companyId)).toBe(shard);
    }
  });

  it("prints three lowercase hex digits inside the published count", async () => {
    expect(COMPANY_SHARD_COUNT).toBe(512);
    const shard = await companyShardFor("c_0000320193");
    expect(shard).toMatch(/^[0-9a-f]{3}$/);
    expect(parseInt(shard, 16)).toBeLessThan(COMPANY_SHARD_COUNT);
  });

  it("files every committed fixture company in the shard it names", async () => {
    // The fixture is a real shard body only if its header is where its contents pack;
    // this catches a fixture edited by hand without recomputing the header.
    for (const companyId of Object.keys(COMPANY_SHARD.companies)) {
      expect(await companyShardFor(companyId)).toBe(COMPANY_SHARD.shard);
    }
  });
});

describe("loadTickers", () => {
  it("verifies the hash the descriptor publishes", async () => {
    const body = { as_of: RELEASE.as_of, tickers: ["AVUV", "VOO"] };
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    const release: ReleaseDescriptor = {
      ...RELEASE,
      objects: {
        ...RELEASE.objects,
        tickers: {
          path: "tickers.json",
          bytes: bytes.byteLength,
          sha256: await sha256Hex(bytes),
        },
      },
    };
    const tickers = await loadTickers(release, releaseHost({ "tickers.json": body }));
    expect(tickers).toEqual(["AVUV", "VOO"]);
  });

  it("refuses a ticker list whose hash disagrees", async () => {
    await expect(
      loadTickers(
        RELEASE,
        releaseHost({ "tickers.json": { as_of: RELEASE.as_of, tickers: [] } }),
      ),
    ).rejects.toMatchObject({ kind: "hash" });
  });

  it("refuses a ticker list from another release", async () => {
    const body = { as_of: "2026-01-01.1", tickers: ["VOO"] };
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    const release: ReleaseDescriptor = {
      ...RELEASE,
      objects: {
        ...RELEASE.objects,
        tickers: {
          path: "tickers.json",
          bytes: bytes.byteLength,
          sha256: await sha256Hex(bytes),
        },
      },
    };
    await expect(
      loadTickers(release, releaseHost({ "tickers.json": body })),
    ).rejects.toMatchObject({ kind: "schema" });
  });
});

describe("loadFund", () => {
  it("verifies the fund against its index shard before use", async () => {
    const shard = await shardForFunds({ VOO: FUND });
    const fund = await loadFund(
      RELEASE,
      "VOO",
      releaseHost({ "index/V.json": shard, "funds/VOO.json": FUND }),
    );
    expect(fund.ticker).toBe("VOO");
    expect(fund.holdings).toHaveLength(1);
  });

  it("fetches one shard for several funds that share a first letter", async () => {
    const shard = await shardForFunds({ VOO: FUND });
    const calls: string[] = [];
    const host = releaseHost({ "index/V.json": shard, "funds/VOO.json": FUND });
    const counting = async (url: string) => {
      calls.push(url);
      return host(url);
    };
    await loadFund(RELEASE, "VOO", counting);
    await loadFund(RELEASE, "VOO", counting);
    expect(calls.filter((url) => url.endsWith("index/V.json"))).toHaveLength(1);
  });

  it("refuses a document whose hash disagrees with the shard", async () => {
    const shard: FundIndexShard = {
      as_of: RELEASE.as_of,
      funds: { VOO: { bytes: 10, sha256: "f".repeat(64) } },
    };
    await expect(
      loadFund(
        RELEASE,
        "VOO",
        releaseHost({ "index/V.json": shard, "funds/VOO.json": FUND }),
      ),
    ).rejects.toMatchObject({ kind: "hash" });
  });

  it("names the release when a ticker is not in it", async () => {
    const empty: FundIndexShard = { as_of: RELEASE.as_of, funds: {} };
    await expect(
      loadFund(RELEASE, "SPY", releaseHost({ "index/S.json": empty })),
    ).rejects.toMatchObject({ kind: "missing-fund" });
    try {
      await loadFund(RELEASE, "SPY", releaseHost({ "index/S.json": empty }));
    } catch (error) {
      expect(error).toBeInstanceOf(DataError);
      expect((error as DataError).message).toContain("SPY is not in this release");
      expect((error as DataError).detail).toContain("2 funds");
    }
  });

  it("reports a failed fetch as a network problem, not a missing fund", async () => {
    const shard = await shardForFunds({ VOO: FUND });
    await expect(
      loadFund(RELEASE, "VOO", async (url) => {
        if (url.endsWith("index/V.json")) return jsonResponse(shard);
        throw new TypeError("Failed to fetch");
      }),
    ).rejects.toMatchObject({ kind: "network" });
  });

  it("does not remember a failed shard", async () => {
    const shard = await shardForFunds({ VOO: FUND });
    let attempts = 0;
    const flaky = async (url: string) => {
      if (url.endsWith("index/V.json")) {
        if (attempts++ === 0) return new Response("nope", { status: 503 });
        return jsonResponse(shard);
      }
      return jsonResponse(FUND);
    };
    await expect(loadFund(RELEASE, "VOO", flaky)).rejects.toMatchObject({
      kind: "status",
    });
    await expect(loadFund(RELEASE, "VOO", flaky)).resolves.toMatchObject({
      ticker: "VOO",
    });
  });
});

describe("loadBenchmark", () => {
  const rollup = {
    schema_version: 1,
    kind: "benchmark",
    ticker: "VT",
    fund_id: "S000022482",
    name: "VANGUARD TOTAL WORLD STOCK INDEX FUND",
    as_of: "2026-07-31",
    filed_at: "2026-09-28",
    lag_days: 59,
    coverage_pct: 97.8,
    source_url: "https://www.sec.gov/example",
    weights: { c_0001045810: 406 },
  };

  async function withBenchmark(document: unknown): Promise<ReleaseDescriptor> {
    const bytes = new TextEncoder().encode(JSON.stringify(document));
    return {
      ...RELEASE,
      objects: {
        ...RELEASE.objects,
        benchmarks: {
          prefix: "benchmarks/",
          files: {
            VT: {
              path: "benchmarks/VT.json",
              bytes: bytes.byteLength,
              sha256: await sha256Hex(bytes),
            },
          },
        },
      },
    };
  }

  it("reads the pre-rolled weights, hash-checked", async () => {
    const release = await withBenchmark(rollup);
    const document = await loadBenchmark(
      release,
      "VT",
      releaseHost({ "benchmarks/VT.json": rollup }),
    );
    expect(document?.weights).toEqual({ c_0001045810: 406 });
  });

  it("returns null when the release pre-rolled nothing for that ticker", async () => {
    // The state every release published before this object was added is in: a fact
    // about the release, not an error, and the caller falls back to the fund document.
    expect(await loadBenchmark(RELEASE, "VT", releaseHost({}))).toBeNull();
  });

  it("refuses bytes that do not match the described hash", async () => {
    const release = await withBenchmark(rollup);
    const other = { ...rollup, weights: { c_0001045810: 1 } };
    await expect(
      loadBenchmark(release, "VT", releaseHost({ "benchmarks/VT.json": other })),
    ).rejects.toMatchObject({ kind: "hash" });
  });

  it("refuses a benchmark for a different ticker", async () => {
    const wrong = { ...rollup, ticker: "SPY" };
    const release = await withBenchmark(wrong);
    await expect(
      loadBenchmark(release, "VT", releaseHost({ "benchmarks/VT.json": wrong })),
    ).rejects.toMatchObject({ kind: "schema" });
  });
});

describe("loadCompanyCountries", () => {
  const countries = {
    schema_version: 1,
    kind: "company_countries",
    as_of: RELEASE.as_of,
    source: "SEC N-PORT invCountry",
    rule: "value-weighted majority; published only at >= 80% agreement",
    companies: { c_0000320193: "US", c_0000875320: "TW" },
    counts: { companies: 2, with_country: 2, us: 1, non_us: 1, undecided: 0 },
  };

  async function withCountries(document: unknown): Promise<ReleaseDescriptor> {
    const bytes = new TextEncoder().encode(JSON.stringify(document));
    return {
      ...RELEASE,
      objects: {
        ...RELEASE.objects,
        companies: {
          ...RELEASE.objects.companies,
          countries: {
            path: "companies/countries.json",
            bytes: bytes.byteLength,
            sha256: await sha256Hex(bytes),
          },
        },
      },
    };
  }

  it("returns an empty map, and fetches nothing, when the descriptor omits it", async () => {
    // Every release published before this object existed, and the first test of the
    // operator's rule that its absence costs nothing: no tag, no edge, no sentence,
    // **and no extra request**. A fetch here would be a 404 on every visit.
    let calls = 0;
    const map = await loadCompanyCountries(RELEASE, async () => {
      calls += 1;
      return jsonResponse({});
    });
    expect(map).toEqual({ companies: {}, contested: {} });
    expect(calls).toBe(0);
  });

  it("returns the published map when the descriptor names it", async () => {
    const release = await withCountries(countries);
    const map = await loadCompanyCountries(
      release,
      releaseHost({ "companies/countries.json": countries }),
    );
    expect(map).toEqual({
      companies: { c_0000320193: "US", c_0000875320: "TW" },
      // A release published before the contested map existed has no second answer,
      // and `{}` is the honest reading of that rather than a missing field.
      contested: {},
    });
  });

  it("returns the contested map beside the decided one, never merged into it", async () => {
    const withContested = {
      ...countries,
      contested_rule: "largest share of the money, at >= 40% of the vote",
      contested: { c_0001090727: "KY" },
    };
    const release = await withCountries(withContested);
    const map = await loadCompanyCountries(
      release,
      releaseHost({ "companies/countries.json": withContested }),
    );
    expect(map.companies).toEqual({ c_0000320193: "US", c_0000875320: "TW" });
    expect(map.contested).toEqual({ c_0001090727: "KY" });
  });

  it("refuses bytes that do not match the described hash", async () => {
    // A country is a claim about a company, so it is read only from bytes that hash to
    // what the descriptor published — the same rule every other release object follows.
    const release = await withCountries(countries);
    const other = { ...countries, companies: { c_0000320193: "IE" } };
    await expect(
      loadCompanyCountries(release, releaseHost({ "companies/countries.json": other })),
    ).rejects.toMatchObject({ kind: "hash" });
  });

  it("refuses an object that is not a country map", async () => {
    const wrongKind = { ...countries, kind: "catalogue" };
    const release = await withCountries(wrongKind);
    await expect(
      loadCompanyCountries(
        release,
        releaseHost({ "companies/countries.json": wrongKind }),
      ),
    ).rejects.toMatchObject({ kind: "schema" });
  });
});

describe("loadCompany", () => {
  const shard: CompanyShard = {
    as_of: RELEASE.as_of,
    company_id: "c_0001045810",
    name: "NVIDIA Corp.",
    ticker: "NVDA",
    funds: [["QQQ", 760]],
  };

  it("reads one company's holders", async () => {
    const company = await loadCompany(
      RELEASE,
      "c_0001045810",
      releaseHost({ "companies/c_0001045810.json": shard }),
    );
    expect(company.funds).toEqual([["QQQ", 760]]);
  });

  it("refuses a shard from another release", async () => {
    await expect(
      loadCompany(
        RELEASE,
        "c_0001045810",
        releaseHost({
          "companies/c_0001045810.json": { ...shard, as_of: "2026-01-01.1" },
        }),
      ),
    ).rejects.toMatchObject({ kind: "schema" });
  });

  it("refuses a shard for a different company", async () => {
    await expect(
      loadCompany(
        RELEASE,
        "c_0001045810",
        releaseHost({
          "companies/c_0001045810.json": { ...shard, company_id: "c_other" },
        }),
      ),
    ).rejects.toMatchObject({ kind: "schema" });
  });

  it("keeps the per-company read when the descriptor publishes no shards", async () => {
    // The dual read: a release that predates the packed layout is read exactly as it
    // was before Phase 1, from its own file, and never asks for a shard.
    const calls: string[] = [];
    const host = releaseHost({ "companies/c_0001045810.json": shard });
    const company = await loadCompany(RELEASE, "c_0001045810", async (url) => {
      calls.push(url);
      return host(url);
    });
    expect(company.company_id).toBe("c_0001045810");
    expect(calls).toEqual([
      "https://data.unpackfund.com/releases/2026-10-30.1/companies/c_0001045810.json",
    ]);
  });

  /**
   * A release that publishes a shard index and one packed company shard, both hashed from
   * the bytes the host serves — the shape the pipeline writes at Phase 1: the pointer
   * describes `companies/shards.json`, and the per-shard hashes live inside it.
   */
  async function withCompanyShard(
    document: CompanyShardDocument = COMPANY_SHARD,
    fileShard: string = document.shard,
    indexOverrides: Partial<CompanyShardIndex> = {},
  ) {
    const shardBytes = new TextEncoder().encode(JSON.stringify(document));
    const index: CompanyShardIndex = {
      schema_version: 1,
      kind: "company_shard_index",
      as_of: RELEASE.as_of,
      prefix: COMPANY_SHARD_PREFIX,
      count: COMPANY_SHARD_COUNT,
      files: {
        [fileShard]: {
          bytes: shardBytes.byteLength,
          sha256: await sha256Hex(shardBytes),
        },
      },
      ...indexOverrides,
    };
    const indexBytes = new TextEncoder().encode(JSON.stringify(index));
    const release: ReleaseDescriptor = {
      ...RELEASE,
      objects: {
        ...RELEASE.objects,
        companies: {
          ...RELEASE.objects.companies,
          shards: {
            path: "companies/shards.json",
            bytes: indexBytes.byteLength,
            sha256: await sha256Hex(indexBytes),
          },
        },
      },
    };
    return {
      release,
      index,
      host: releaseHost({
        "companies/shards.json": index,
        [`companies/s/${fileShard}.json`]: document,
      }),
    };
  }

  it("reads a company out of its packed shard, hash-checked", async () => {
    const { release, host } = await withCompanyShard();
    const company = await loadCompany(release, "c_0001792267", host);
    expect(company).toEqual({
      as_of: RELEASE.as_of,
      company_id: "c_0001792267",
      name: "Burning Rock Biotech Ltd.",
      ticker: "BNR",
      country: "KY",
      funds: [["PGJ", 3]],
    });
  });

  it("keeps a null ticker and omits a country the shard does not state", async () => {
    const { release, host } = await withCompanyShard();
    const company = await loadCompany(release, "f_03d632536ebfc151", host);
    expect(company.ticker).toBeNull();
    expect("country" in company).toBe(false);
  });

  it("costs one fetch for two companies that land in one shard", async () => {
    const { release, host } = await withCompanyShard();
    const calls: string[] = [];
    const counting = async (url: string) => {
      calls.push(url);
      return host(url);
    };
    const first = await loadCompany(release, "c_0001792267", counting);
    const second = await loadCompany(release, "c_0002122392", counting);
    expect(first.name).toBe("Burning Rock Biotech Ltd.");
    expect(second.name).toBe("Pelican Acquisition II Corp");
    expect(calls.filter((url) => url.endsWith("companies/s/0b8.json"))).toHaveLength(1);
  });

  it("refuses bytes that do not match the shard's published hash", async () => {
    // The index is genuine; only the shard's bytes are substituted.
    const { release, index } = await withCompanyShard();
    const tampered: CompanyShardDocument = {
      ...COMPANY_SHARD,
      companies: {
        ...COMPANY_SHARD.companies,
        c_0001792267: {
          name: "Something Else",
          ticker: "BNR",
          country: "KY",
          funds: [["PGJ", 3]],
        },
      },
    };
    await expect(
      loadCompany(
        release,
        "c_0001792267",
        releaseHost({
          "companies/shards.json": index,
          "companies/s/0b8.json": tampered,
        }),
      ),
    ).rejects.toMatchObject({ kind: "hash" });
  });

  it("refuses a packed shard stamped for another release", async () => {
    const stale: CompanyShardDocument = { ...COMPANY_SHARD, as_of: "2026-01-01.1" };
    const { release, host } = await withCompanyShard(stale);
    await expect(loadCompany(release, "c_0001792267", host)).rejects.toMatchObject({
      kind: "schema",
    });
  });

  it("refuses a packed shard whose key is not the one it was served for", async () => {
    const misplaced: CompanyShardDocument = { ...COMPANY_SHARD, shard: "1f5" };
    const { release, host } = await withCompanyShard(misplaced, COMPANY_SHARD.shard);
    await expect(loadCompany(release, "c_0001792267", host)).rejects.toMatchObject({
      kind: "schema",
    });
  });

  it("refuses an id that packs into a shard that does not list it", async () => {
    // `c_0000000780` packs into 0b8, the committed shard, but it is not in it. The
    // release's index lists companies it has no record for only if the release is
    // broken, so this is a client error that names the id and the shard, not a 404.
    const { release, host } = await withCompanyShard();
    await expect(loadCompany(release, "c_0000000780", host)).rejects.toMatchObject({
      kind: "missing-fund",
      detail: expect.stringContaining("c_0000000780"),
    });
    await expect(loadCompany(release, "c_0000000780", host)).rejects.toMatchObject({
      kind: "missing-fund",
      detail: expect.stringContaining("0b8"),
    });
  });

  it("refuses a shard index whose bytes disagree with the pointer", async () => {
    const { release, host } = await withCompanyShard();
    const tampered: ReleaseDescriptor = {
      ...release,
      objects: {
        ...release.objects,
        companies: {
          ...release.objects.companies,
          shards: {
            ...release.objects.companies.shards!,
            sha256: "0".repeat(64),
          },
        },
      },
    };
    await expect(loadCompany(tampered, "c_0001792267", host)).rejects.toMatchObject({
      kind: "hash",
    });
  });

  it("refuses an index that does not describe this release", async () => {
    const { release, host } = await withCompanyShard(COMPANY_SHARD, COMPANY_SHARD.shard, {
      as_of: "2026-01-01.1",
    });
    await expect(loadCompany(release, "c_0001792267", host)).rejects.toMatchObject({
      kind: "schema",
    });
  });

  it("refuses an index that describes no shards", async () => {
    const { release, host } = await withCompanyShard(COMPANY_SHARD, COMPANY_SHARD.shard, {
      files: {},
    });
    await expect(loadCompany(release, "c_0001792267", host)).rejects.toMatchObject({
      kind: "missing-fund",
    });
  });

  it("costs exactly an index fetch and a shard fetch on a first open", async () => {
    const { release, host } = await withCompanyShard();
    const calls: string[] = [];
    await loadCompany(release, "c_0001792267", async (url) => {
      calls.push(url);
      return host(url);
    });
    expect(calls).toEqual([
      expect.stringMatching(/companies\/shards\.json$/),
      expect.stringMatching(/companies\/s\/0b8\.json$/),
    ]);
  });

  it("does not remember a failed index fetch", async () => {
    // A transient failure must not disable company pages: the rejection is removed from
    // the cache, so the next open re-fetches.
    const { release } = await withCompanyShard();
    await expect(
      loadCompany(release, "c_0001792267", releaseHost({})),
    ).rejects.toBeTruthy();
    const { host } = await withCompanyShard();
    const company = await loadCompany(release, "c_0001792267", host);
    expect(company.name).toBe("Burning Rock Biotech Ltd.");
  });

  it("costs one index fetch for two companies, cached per release", async () => {
    const { release, host } = await withCompanyShard();
    const calls: string[] = [];
    const counting = async (url: string) => {
      calls.push(url);
      return host(url);
    };
    await loadCompany(release, "c_0001792267", counting);
    await loadCompany(release, "c_0002122392", counting);
    expect(calls.filter((url) => url.endsWith("companies/shards.json"))).toHaveLength(1);
  });

  it("refuses a company whose shard the descriptor does not publish", async () => {
    // AAPL's key is 1f5; this release describes only 0b8. The validator would never
    // publish that shape, and the client says "not in this release" rather than
    // requesting a shard that cannot exist.
    const { release, host } = await withCompanyShard();
    await expect(loadCompany(release, "c_0000320193", host)).rejects.toMatchObject({
      kind: "missing-fund",
      detail: expect.stringContaining("1f5"),
    });
  });

  it("does not remember a failed packed shard", async () => {
    const { release, host } = await withCompanyShard();
    let attempts = 0;
    const flaky = async (url: string) => {
      if (url.endsWith("companies/s/0b8.json") && attempts++ === 0) {
        return new Response("nope", { status: 503 });
      }
      return host(url);
    };
    await expect(loadCompany(release, "c_0001792267", flaky)).rejects.toMatchObject({
      kind: "status",
    });
    await expect(loadCompany(release, "c_0001792267", flaky)).resolves.toMatchObject({
      name: "Burning Rock Biotech Ltd.",
    });
    expect(attempts).toBe(2);
  });
});

const ALIASES = {
  as_of: "2026-10-30.1",
  targets: { VFIAX: "VOO", VFINX: "VOO" },
};

/** The descriptor and body the app hashes against; a stub must match both. */
async function aliasRelease(asOf = "2026-10-30.1", targets = ALIASES.targets) {
  const body = JSON.stringify({ as_of: asOf, targets });
  const bytes = new TextEncoder().encode(body);
  return {
    descriptor: {
      ...RELEASE,
      as_of: asOf,
      objects: {
        ...RELEASE.objects,
        aliases: {
          object: {
            path: "aliases.json",
            bytes: bytes.length,
            sha256: await sha256Hex(bytes),
          },
          count: Object.keys(targets).length,
        },
      },
    } as ReleaseDescriptor,
    fetchImpl: vi.fn(async () => new Response(body, { status: 200 })),
  };
}

describe("share-class aliases", () => {
  it("resolves a class ticker to the published one", async () => {
    const { descriptor, fetchImpl } = await aliasRelease();
    expect(await resolveAlias(descriptor, "VFIAX", fetchImpl)).toBe("VOO");
    // The map is fetched once per release, however many lookups happen.
    expect(await resolveAlias(descriptor, "VFINX", fetchImpl)).toBe("VOO");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("answers null for a ticker that is not a class of anything", async () => {
    const { descriptor, fetchImpl } = await aliasRelease("2026-10-31.1");
    expect(await resolveAlias(descriptor, "ZZZZ", fetchImpl)).toBeNull();
  });

  it("degrades to null when the release predates the alias map", async () => {
    const fetchImpl = vi.fn();
    expect(await resolveAlias(RELEASE, "VFIAX", fetchImpl)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects a map that belongs to another release", async () => {
    const body = JSON.stringify({ as_of: "2026-01-01.1", targets: {} });
    const bytes = new TextEncoder().encode(body);
    const { descriptor } = await aliasRelease();
    const stale: ReleaseDescriptor = {
      ...descriptor,
      objects: {
        ...descriptor.objects,
        aliases: {
          object: {
            path: "aliases.json",
            bytes: bytes.length,
            sha256: await sha256Hex(bytes),
          },
          count: 0,
        },
      },
    };
    await expect(
      loadAliases(
        stale,
        vi.fn(async () => new Response(body, { status: 200 })),
      ),
    ).rejects.toBeInstanceOf(DataError);
  });
});

describe("the typed-symbol object", () => {
  // The row is the one the live SEC file publishes for AMZN, so the fixture is the
  // real thing rather than a convenient shape (`securities.py` pins the same row
  // from the pipeline side).
  const AMZN: SecuritiesShard["securities"][string] = [
    "c_0001018724",
    "AMAZON COM INC",
    "Nasdaq",
    "ok",
  ];

  async function withShard(securities: SecuritiesShard["securities"]) {
    const body: SecuritiesShard = {
      as_of: RELEASE.as_of,
      source_url: "https://www.sec.gov/files/company_tickers_exchange.json",
      securities,
    };
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    const release: ReleaseDescriptor = {
      ...RELEASE,
      objects: {
        ...RELEASE.objects,
        securities: {
          prefix: "securities/",
          shards: {
            A: {
              path: "securities/A.json",
              bytes: bytes.byteLength,
              sha256: await sha256Hex(bytes),
            },
          },
          count: Object.keys(securities).length,
          statuses: { ok: 1 },
        },
      },
    };
    return { release, host: releaseHost({ "securities/A.json": body }) };
  }

  it("resolves a symbol to the company id the funds already use", async () => {
    const { release, host } = await withShard({ AMZN });
    const rows = await loadSecurities(release, ["AMZN"], host);
    expect(rows.get("AMZN")).toEqual(AMZN);
    expect(rows.get("AMZN")?.[0]).toBe("c_0001018724");
  });

  it("fetches only the shards the symbols need", async () => {
    const { release, host } = await withShard({ AMZN });
    const spy = vi.fn(host);
    await loadSecurities(release, ["AMZN", "AMZN"], spy);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("returns a missing symbol as missing, not as a failure", async () => {
    const { release, host } = await withShard({ AMZN });
    const rows = await loadSecurities(release, ["ZZZZ"], host);
    expect(rows.size).toBe(0);
  });

  it("refuses bytes that disagree with the published hash", async () => {
    const { release } = await withShard({ AMZN });
    const tampered: ReleaseDescriptor = {
      ...release,
      objects: {
        ...release.objects,
        securities: {
          ...release.objects.securities!,
          shards: {
            A: {
              path: "securities/A.json",
              bytes: 10,
              sha256: "0".repeat(64),
            },
          },
        },
      },
    };
    await expect(
      loadSecuritiesShard(
        tampered,
        "A",
        releaseHost({
          "securities/A.json": {
            as_of: RELEASE.as_of,
            source_url: "x",
            securities: { AMZN: AMZN },
          },
        }),
      ),
    ).rejects.toMatchObject({ kind: "hash" });
  });

  it("says the release predates stock symbols rather than blaming the symbol", async () => {
    await expect(loadSecuritiesShard(RELEASE, "A")).rejects.toMatchObject({
      kind: "missing-fund",
    });
  });
});

describe("HTTP cache directives (F24)", () => {
  it("uses no-cache on the mutable pointer, not on immutable release objects", async () => {
    const seen: Array<{ url: string; cache: RequestCache | undefined }> = [];
    const shard = await shardForFunds({ VOO: FUND });
    const host = releaseHost({ "index/V.json": shard, "funds/VOO.json": FUND });
    const spy = async (url: string, init?: RequestInit) => {
      seen.push({ url, cache: init?.cache });
      if (url === POINTER_URL) return jsonResponse(RELEASE);
      return host(url);
    };

    const release = await loadRelease(spy);
    await loadFund(release, "VOO", spy);

    const pointerCall = seen.find((c) => c.url === POINTER_URL);
    const immutableCalls = seen.filter((c) => c.url !== POINTER_URL);
    expect(pointerCall?.cache).toBe("no-cache");
    expect(immutableCalls.length).toBeGreaterThan(0);
    for (const call of immutableCalls) {
      expect(call.cache).toBeUndefined();
    }
  });
});
