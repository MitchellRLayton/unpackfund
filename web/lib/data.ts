/**
 * Loading a release: pointer → `releases/{as_of}/…`, in that order, always.
 *
 * The app never constructs a release path from a date it decided itself; it
 * reads the pointer's `as_of` and follows it (`data-contract-and-release` §4). That
 * is what makes a pointer move atomic: the release is fully published and verified
 * before anything reads it, and a rollback is a copy rather than an edit.
 *
 * What the pointer publishes changed on day 5. It used to be the inventory — one
 * entry per fund with its hash — which meant every visitor downloaded 8,533 entries
 * (1.29 MB raw, 0.42 MB gzipped) before verifying a single fund. It is now a
 * descriptor of about 1.5 KB, and the objects it names are fetched as needed:
 *
 *     tickers.json          the builder's ticker list          (~25 KB gzipped)
 *     index/{L}.json        bytes + sha256 for funds starting L (per portfolio)
 *     catalogue.json        names, for search                  (lazy, /c/ only)
 *     companies/{id}.json   who holds one company              (lazy, per company)
 *     companies/s/{s}.json  the same records packed by company key, when the release
 *                           publishes them (presence is the switch, Phase 1)
 *
 * Every fund is still hash-checked before it is used, against the shard that names
 * it. The cost is one small request; the benefit is that a truncated or
 * half-written object fails loudly here instead of becoming a plausible wrong
 * number on screen.
 */

import { applyExposure } from "./exposure";
import {
  RELEASE_SCHEMA_VERSION,
  SCHEMA_VERSION,
  type Catalogue,
  type CatalogueRow,
  type FundAliases,
  type BenchmarkRollup,
  type CompanyIndex,
  type CompanyCountries,
  type CompanyCountryMaps,
  type CompanyShard,
  type CompanyShardDocument,
  type CompanyShardIndex,
  type CompanySizes,
  type FundDocument,
  type FundIndexShard,
  type ReleaseDescriptor,
  type SecuritiesRow,
  type SecuritiesShard,
  type TickerList,
} from "./types";

/**
 * Where the pointer lives.
 *
 * `latest/release.json` since 2026-10-30: the pointer's name carries its schema, so
 * day 4's `latest/manifest.json` (a 1.29 MB inventory) and this descriptor are never
 * confused for one another. Production is promoted deliberately by the pipeline
 * (`release upload --allow-live`), so the app reads the live pointer and a preview
 * build overrides it:
 *
 *     NEXT_PUBLIC_POINTER_PATH=staging/latest/release.json pnpm build
 *
 * A default of `staging/` in a production build is worse than wrong data: it makes
 * the live site render a rehearsal pointer that a later staging upload can move.
 */
export const DATA_BASE = (
  process.env.NEXT_PUBLIC_DATA_BASE ?? "https://data.unpackfund.com"
).replace(/\/$/, "");
export const POINTER_PATH = process.env.NEXT_PUBLIC_POINTER_PATH ?? "latest/release.json";

export const POINTER_URL = `${DATA_BASE}/${POINTER_PATH}`;

export type DataErrorKind = "network" | "status" | "schema" | "hash" | "missing-fund";

export class DataError extends Error {
  readonly kind: DataErrorKind;
  readonly detail: string;

  constructor(kind: DataErrorKind, message: string, detail = "") {
    super(message);
    this.name = "DataError";
    this.kind = kind;
    this.detail = detail;
  }
}

export type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function getJson(url: string, fetchImpl: FetchImpl): Promise<unknown> {
  let response: Response;
  try {
    // `no-cache` asks intermediaries for a fresh copy: a cached 404 from before
    // an upload would otherwise be indistinguishable from a missing release.
    response = await fetchImpl(url, { cache: "no-cache" });
  } catch (error) {
    throw new DataError(
      "network",
      "Could not reach the data host.",
      `${url}: ${describe(error)} — this is either offline or a blocked request, not a missing fund.`,
    );
  }
  if (!response.ok) {
    throw new DataError(
      "status",
      response.status === 404
        ? "That release is not published yet."
        : "The data host returned an error.",
      `${url} answered ${response.status}.`,
    );
  }
  try {
    return await response.json();
  } catch (error) {
    throw new DataError(
      "schema",
      "The data host returned something that is not JSON.",
      `${url}: ${describe(error)}`,
    );
  }
}

function assertRelease(value: unknown): ReleaseDescriptor {
  const release = value as ReleaseDescriptor;
  const objects = release?.objects;
  if (
    !release ||
    typeof release !== "object" ||
    release.schema_version !== RELEASE_SCHEMA_VERSION ||
    release.kind !== "release" ||
    typeof release.as_of !== "string" ||
    !objects ||
    typeof objects.tickers?.path !== "string" ||
    typeof objects.catalogue?.path !== "string" ||
    typeof objects.fund_index?.prefix !== "string" ||
    !Array.isArray(objects.fund_index.shards)
  ) {
    throw new DataError(
      "schema",
      "The pointer does not describe a release this app understands.",
      `Expected a schema_version ${RELEASE_SCHEMA_VERSION} release descriptor with as_of and objects{}.`,
    );
  }
  return release;
}

function assertFund(value: unknown, ticker: string): FundDocument {
  const fund = value as FundDocument;
  if (
    !fund ||
    typeof fund !== "object" ||
    fund.schema_version !== SCHEMA_VERSION ||
    typeof fund.ticker !== "string" ||
    !Array.isArray(fund.holdings)
  ) {
    throw new DataError(
      "schema",
      `The ${ticker} artifact is not the shape this app expects.`,
      `Expected schema_version ${SCHEMA_VERSION} with holdings[].`,
    );
  }
  return fund;
}

export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-256", view as unknown as ArrayBuffer);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function loadRelease(
  fetchImpl: FetchImpl = fetch,
): Promise<ReleaseDescriptor> {
  return assertRelease(await getJson(POINTER_URL, fetchImpl));
}

/** `releases/{as_of}/…`, the only way a release path is ever built. */
export function releaseUrl(release: ReleaseDescriptor, path: string): string {
  return `${DATA_BASE}/releases/${encodeURIComponent(release.as_of)}/${path}`;
}

/**
 * Whether this release carries the symbol object at all.
 *
 * A release built before stocks were published can answer every question about funds
 * and none about stocks. The distinction matters in the builder: "AMZN is not in
 * release X" is a claim about the symbol, and a release that never included a symbols
 * file has not been asked the question.
 */
export function publishesSecurities(release: ReleaseDescriptor): boolean {
  return Boolean(release.objects.securities);
}

/** The shard a ticker is verified against: its first character, or `_`. */
export function shardFor(ticker: string): string {
  const first = ticker.slice(0, 1).toUpperCase();
  return first >= "A" && first <= "Z" ? first : "_";
}

/**
 * How many shards a release that packs its company records publishes.
 *
 * 512 is the plan's number, not a tuning knob: at ≈19,800 companies of ≈1.4 kB each the
 * average shard is ≈78 kB raw and the largest ≈192 kB at the 2026-11-27 release, which
 * is one Class B read for a company page. Half as many shards would double each one;
 * twice as many would add ≈16,000 writes a period for little gain (R2 Class A reduction
 * plan §5 Phase 1).
 */
export const COMPANY_SHARD_COUNT = 512;

/**
 * Where the packed shards live inside a release. Fixed by the release contract, not read
 * from the index: the value the index states is checked against this, so a release cannot
 * point the reader at an arbitrary prefix.
 */
export const COMPANY_SHARD_PREFIX = "companies/s/";

/**
 * The shard a company id packs into: the pipeline's
 * `int.from_bytes(sha256(id).digest()[-2:], "big") % 512`.
 *
 * Only the low 16 bits of the digest can change the remainder, because 512 is a power
 * of two, so the last four hex digits carry the whole answer and the rest of the digest
 * need not be read. Reading the *tail* rather than the head is what makes the two
 * implementations agree: the pipeline takes the last two bytes in Python, and this
 * takes the last four hex digits — the same number — then prints it as three lowercase
 * hex digits, zero-padded. `data.test.ts` pins the pairs both sides were checked
 * against, so a drift fails there rather than on every company page.
 */
export async function companyShardFor(companyId: string): Promise<string> {
  const digest = await sha256Hex(new TextEncoder().encode(companyId));
  return (parseInt(digest.slice(-4), 16) % COMPANY_SHARD_COUNT)
    .toString(16)
    .padStart(3, "0");
}

async function fetchBytes(
  url: string,
  what: string,
  fetchImpl: FetchImpl,
): Promise<Uint8Array> {
  let response: Response;
  try {
    // Release objects are content-addressed under `releases/<as_of>/` and served with
    // `immutable`, so let the browser HTTP cache reuse them across reloads/routes.
    response = await fetchImpl(url);
  } catch (error) {
    throw new DataError(
      "network",
      "Could not reach the data host.",
      `${url}: ${describe(error)} — this is either offline or a blocked request, not a missing ${what}.`,
    );
  }
  if (!response.ok) {
    throw new DataError(
      "status",
      response.status === 404
        ? `That ${what} is not published yet.`
        : "The data host returned an error.",
      `${url} answered ${response.status}.`,
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}

function parseJson(bytes: Uint8Array, what: string): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    throw new DataError("schema", `The ${what} is not valid JSON.`, describe(error));
  }
}

/** Fetch one object and check it against the hash the descriptor publishes. */
async function loadDescribed<T>(
  release: ReleaseDescriptor,
  descriptor: { path: string; bytes: number; sha256: string },
  what: string,
  fetchImpl: FetchImpl,
): Promise<T> {
  const url = releaseUrl(release, descriptor.path);
  const bytes = await fetchBytes(url, what, fetchImpl);
  const digest = await sha256Hex(bytes);
  if (digest !== descriptor.sha256) {
    throw new DataError(
      "hash",
      `The ${what} did not match the hash the release publishes, so it was not used.`,
      `expected ${descriptor.sha256.slice(0, 12)}…, received ${digest.slice(0, 12)}… (${bytes.byteLength} B, release says ${descriptor.bytes} B).`,
    );
  }
  return parseJson(bytes, what) as T;
}

export async function loadTickers(
  release: ReleaseDescriptor,
  fetchImpl: FetchImpl = fetch,
): Promise<string[]> {
  const document = await loadDescribed<TickerList>(
    release,
    release.objects.tickers,
    "ticker list",
    fetchImpl,
  );
  if (!document || document.as_of !== release.as_of || !Array.isArray(document.tickers)) {
    throw new DataError(
      "schema",
      "The ticker list does not belong to this release.",
      `as_of ${document?.as_of ?? "missing"}, release ${release.as_of}.`,
    );
  }
  return document.tickers;
}

/**
 * Shards are cached per release: a five-fund portfolio touches one or two, and
 * adding a sixth fund with a familiar first letter must not re-fetch.
 */
const shardCache = new Map<string, Promise<FundIndexShard>>();
/**
 * Packed company shards are cached per release for the same reason: one company page
 * needs one shard, and a second company that lands in it must not download it again.
 */
const companyShardCache = new Map<string, Promise<CompanyShardDocument>>();
/**
 * The shard index is cached per release like the shards it describes: it is one small
 * immutable object, and a company drawer that opens twice must not fetch it twice.
 */
const companyShardIndexCache = new Map<string, Promise<CompanyShardIndex>>();
const companySizesCache = new Map<string, Promise<CompanySizes | null>>();

async function loadShard(
  release: ReleaseDescriptor,
  letter: string,
  fetchImpl: FetchImpl,
): Promise<FundIndexShard> {
  const key = `${release.as_of}:${letter}`;
  const cached = shardCache.get(key);
  if (cached) return cached;

  const path = `${release.objects.fund_index.prefix}${letter}.json`;
  const pending = (async () => {
    const bytes = await fetchBytes(releaseUrl(release, path), "fund index", fetchImpl);
    const document = parseJson(bytes, "fund index") as FundIndexShard;
    if (
      !document ||
      document.as_of !== release.as_of ||
      typeof document.funds !== "object"
    ) {
      throw new DataError(
        "schema",
        "The fund index does not belong to this release.",
        `${path}: as_of ${document?.as_of ?? "missing"}, release ${release.as_of}.`,
      );
    }
    return document;
  })();
  shardCache.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    // A failed shard must not be remembered: the next attempt gets a fresh fetch.
    shardCache.delete(key);
    throw error;
  }
}

/**
 * Drop cached shards; tests use it, and a release change invalidates them anyway.
 *
 * Both families are cleared: the fund index shards and the packed company shards. They
 * are keyed by release, so one served response outlives a test that expects another.
 */
export function clearShardCache(): void {
  shardCache.clear();
  companyShardCache.clear();
  companyShardIndexCache.clear();
  companySizesCache.clear();
}

export async function loadFund(
  release: ReleaseDescriptor,
  ticker: string,
  fetchImpl: FetchImpl = fetch,
): Promise<FundDocument> {
  const shard = await loadShard(release, shardFor(ticker), fetchImpl);
  const entry = shard.funds[ticker];
  if (!entry) {
    throw new DataError(
      "missing-fund",
      `${ticker} is not in this release.`,
      `Release ${release.as_of} publishes ${release.fund_count} funds; ${ticker} is not one of them.`,
    );
  }

  const url = releaseUrl(release, `funds/${ticker}.json`);
  const bytes = await fetchBytes(url, ticker, fetchImpl);
  const digest = await sha256Hex(bytes);
  if (digest !== entry.sha256) {
    throw new DataError(
      "hash",
      `${ticker} did not match its published hash, so it was not used.`,
      `expected ${entry.sha256.slice(0, 12)}…, received ${digest.slice(0, 12)}… (${bytes.byteLength} B, release says ${entry.bytes} B).`,
    );
  }
  return applyExposure(assertFund(parseJson(bytes, `${ticker} artifact`), ticker));
}

/** Load several funds, keeping the portfolio's order. */
/**
 * One benchmark's compact rollup, hash-checked like every other object.
 *
 * `undefined` when this release pre-rolled none: the descriptor's absence of the
 * ticker is a fact about the release, not an error, and the caller falls back to the
 * benchmark's fund document. A release that *does* describe it and then serves bytes
 * matching neither the hash nor the shape is an error — the comparison column would
 * otherwise be built from a file nobody verified.
 */
export async function loadBenchmark(
  release: ReleaseDescriptor,
  ticker: string,
  fetchImpl: FetchImpl = fetch,
): Promise<BenchmarkRollup | null> {
  const entry = release.objects.benchmarks?.files?.[ticker];
  if (!entry) return null;
  const document = await loadDescribed<BenchmarkRollup>(
    release,
    entry,
    "benchmark",
    fetchImpl,
  );
  if (
    !document ||
    document.kind !== "benchmark" ||
    document.ticker !== ticker ||
    !document.weights ||
    typeof document.weights !== "object" ||
    Array.isArray(document.weights)
  ) {
    throw new DataError(
      "schema",
      "That benchmark record does not belong to this release.",
      `${entry.path}: kind ${document?.kind ?? "missing"}, ticker ${document?.ticker ?? "missing"}, release asks for ${ticker}.`,
    );
  }
  return document;
}

export async function loadFunds(
  release: ReleaseDescriptor,
  tickers: string[],
  fetchImpl: FetchImpl = fetch,
): Promise<FundDocument[]> {
  return Promise.all(tickers.map((ticker) => loadFund(release, ticker, fetchImpl)));
}

/** `catalogue.json`: a label for every fund in the release. Lazy — search only. */
export async function loadCatalogue(
  release: ReleaseDescriptor,
  fetchImpl: FetchImpl = fetch,
): Promise<Catalogue> {
  const document = await loadDescribed<Catalogue>(
    release,
    release.objects.catalogue,
    "catalogue",
    fetchImpl,
  );
  if (
    !document ||
    document.as_of !== release.as_of ||
    typeof document.funds !== "object"
  ) {
    throw new DataError(
      "schema",
      "The catalogue does not belong to this release.",
      `as_of ${document?.as_of ?? "missing"}, release ${release.as_of}.`,
    );
  }
  return document;
}

/** `companies/index.json`: every company in the release, for search. */
export async function loadCompanyIndex(
  release: ReleaseDescriptor,
  fetchImpl: FetchImpl = fetch,
): Promise<CompanyIndex> {
  const document = await loadDescribed<CompanyIndex>(
    release,
    release.objects.companies.index,
    "company index",
    fetchImpl,
  );
  if (
    !document ||
    document.as_of !== release.as_of ||
    !Array.isArray(document.companies)
  ) {
    throw new DataError(
      "schema",
      "The company index does not belong to this release.",
      `as_of ${document?.as_of ?? "missing"}, release ${release.as_of}.`,
    );
  }
  return document;
}

/**
 * Which funds hold one company, and how much — from either release layout.
 *
 * A release that publishes `objects.companies.shards` packs its company records into
 * `companies/s/{shard}.json`, and this reads the company's entry out of its shard after
 * holding the bytes to the hash the descriptor publishes. A release without the key is
 * read from its own `companies/{id}.json` exactly as before, with its identity fields
 * checked instead: the descriptor cannot enumerate thousands of per-company files but
 * now does enumerate 512 shards, which is why only the packed path has a hash. The
 * switch is the key's presence, not a version (`data-contract-and-release` §8), so the
 * app and the data ship in either order and a rollback is a pointer change.
 *
 * A company id absent from the shard its key names is a broken release, not an unknown
 * company: the validator requires every id in `companies/index.json` to be in exactly
 * one shard, at the shard its key computes. The client says "not in this release" and
 * names the id and shard in the detail rather than rendering an empty ledger.
 */
export async function loadCompany(
  release: ReleaseDescriptor,
  companyId: string,
  fetchImpl: FetchImpl = fetch,
): Promise<CompanyShard> {
  if (release.objects.companies.shards) {
    return loadPackedCompany(release, companyId, fetchImpl);
  }

  const path = `${release.objects.companies.prefix}${encodeURIComponent(companyId)}.json`;
  const bytes = await fetchBytes(releaseUrl(release, path), "company", fetchImpl);
  const document = parseJson(bytes, "company") as CompanyShard;
  if (
    !document ||
    document.as_of !== release.as_of ||
    document.company_id !== companyId ||
    !Array.isArray(document.funds)
  ) {
    throw new DataError(
      "schema",
      "That company record does not belong to this release.",
      `${path}: as_of ${document?.as_of ?? "missing"}, release ${release.as_of}.`,
    );
  }
  return document;
}

/**
 * `companies/shards.json`: the shard index, hash-checked before a single shard is read.
 *
 * The pointer carries only this object's hash, so the index is held to the same rule
 * every other described object follows: bytes that disagree with the pointer are not the
 * release's bytes. `kind`, `schema_version`, `as_of`, `prefix` and `count` are checked as
 * well, because the hash binds the bytes to the release but says nothing about whether
 * they describe the layout this reader understands.
 */
async function loadCompanyShardIndex(
  release: ReleaseDescriptor,
  fetchImpl: FetchImpl,
): Promise<CompanyShardIndex> {
  const key = release.as_of;
  const cached = companyShardIndexCache.get(key);
  if (cached) return cached;

  const descriptor = release.objects.companies.shards;
  if (!descriptor) {
    throw new DataError(
      "missing-fund",
      "That company record is not in this release.",
      `release ${release.as_of} does not publish a shard index.`,
    );
  }
  const pending = (async () => {
    const document = await loadDescribed<CompanyShardIndex>(
      release,
      descriptor,
      "company shard index",
      fetchImpl,
    );
    if (
      !document ||
      document.kind !== "company_shard_index" ||
      document.schema_version !== 1 ||
      document.as_of !== release.as_of ||
      document.prefix !== COMPANY_SHARD_PREFIX ||
      document.count !== COMPANY_SHARD_COUNT ||
      typeof document.files !== "object" ||
      document.files === null ||
      Array.isArray(document.files)
    ) {
      throw new DataError(
        "schema",
        "The company shard index does not belong to this release.",
        `${descriptor.path}: kind ${document?.kind ?? "missing"}, as_of ${document?.as_of ?? "missing"}, release ${release.as_of}.`,
      );
    }
    return document;
  })();
  companyShardIndexCache.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    companyShardIndexCache.delete(key);
    throw error;
  }
}

/**
 * One packed company shard, hash-checked against the index before it is parsed.
 *
 * The index enumerates the shards and their hashes, so a shard is held to the same rule
 * every other object follows: a digest that disagrees means the bytes are not the
 * release's bytes, and nothing is read out of them. The `kind`, the stamp and the shard
 * key are checked as well — the hash binds the bytes to the release, but naming the
 * wrong shard or carrying another release's stamp is still a refusal.
 */
async function loadCompanyShardDocument(
  release: ReleaseDescriptor,
  prefix: string,
  shard: string,
  file: { bytes: number; sha256: string },
  fetchImpl: FetchImpl,
): Promise<CompanyShardDocument> {
  const key = `${release.as_of}:${shard}`;
  const cached = companyShardCache.get(key);
  if (cached) return cached;

  const path = `${prefix}${shard}.json`;
  const pending = (async () => {
    const bytes = await fetchBytes(releaseUrl(release, path), "company shard", fetchImpl);
    const digest = await sha256Hex(bytes);
    if (digest !== file.sha256) {
      throw new DataError(
        "hash",
        "The company shard did not match the hash the release publishes, so it was not used.",
        `expected ${file.sha256.slice(0, 12)}…, received ${digest.slice(0, 12)}… (${bytes.byteLength} B, release says ${file.bytes} B).`,
      );
    }
    const document = parseJson(bytes, "company shard") as CompanyShardDocument;
    if (
      !document ||
      document.kind !== "company_shard" ||
      document.schema_version !== 1 ||
      document.as_of !== release.as_of ||
      document.shard !== shard
    ) {
      throw new DataError(
        "schema",
        "That company record does not belong to this release.",
        `${path}: kind ${document?.kind ?? "missing"}, schema_version ${document?.schema_version ?? "missing"}, as_of ${document?.as_of ?? "missing"}, shard ${document?.shard ?? "missing"}; release ${release.as_of}, shard ${shard}.`,
      );
    }
    return document;
  })();
  companyShardCache.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    // A failed shard must not be remembered: the next attempt gets a fresh fetch.
    companyShardCache.delete(key);
    throw error;
  }
}

/** Read one company out of a release that packs its records into shards. */
async function loadPackedCompany(
  release: ReleaseDescriptor,
  companyId: string,
  fetchImpl: FetchImpl,
): Promise<CompanyShard> {
  const index = await loadCompanyShardIndex(release, fetchImpl);
  const shard = await companyShardFor(companyId);
  const file = index.files[shard];
  if (!file) {
    throw new DataError(
      "missing-fund",
      "That company record is not in this release.",
      `${companyId} packs into shard ${shard}, which release ${release.as_of} does not publish (${Object.keys(index.files).length} of ${index.count} shards are described).`,
    );
  }
  const document = await loadCompanyShardDocument(
    release,
    index.prefix,
    shard,
    file,
    fetchImpl,
  );
  const entry = document.companies?.[companyId];
  if (!entry) {
    throw new DataError(
      "missing-fund",
      "That company record is not in this release.",
      `${companyId} packs into shard ${shard}, which release ${release.as_of} publishes, but the shard does not list it.`,
    );
  }
  return {
    as_of: document.as_of,
    company_id: companyId,
    name: entry.name,
    ticker: entry.ticker ?? null,
    ...(entry.country ? { country: entry.country } : {}),
    funds: entry.funds,
  };
}

/**
 * `companies/countries.json`: the country code per company, hash-checked.
 *
 * `{}` when the descriptor does not name the object — that is every release published
 * before `2026-11-02.6`, and its absence is a valid release, not an error: the ledger
 * then shows no country tag, no edge, and no caption sentence, and fetches nothing
 * (`data-contract-and-release` §8).
 *
 * When the object is named, it is fetched through the same descriptor-checked path as
 * every other release object, so the bytes are verified against the descriptor's
 * `sha256` before a single code is read. A country is a claim about a company; a claim
 * assembled from bytes nobody verified is worse than no tag at all.
 *
 * The `kind` is checked rather than `as_of`: the descriptor's hash already binds these
 * bytes to this release, so an `as_of` comparison would add no protection and would
 * refuse a valid object whose stamp is spelled differently. Values are returned as
 * published — the browser does not validate, normalise, vote, or infer a code, because
 * the rule that decided one lives in the pipeline and only there
 * (`lookthrough-math-and-qa` §2). No cache: one fetch per ledger page, and a copy would
 * be a second thing to invalidate.
 */
export async function loadCompanyCountries(
  release: ReleaseDescriptor,
  fetchImpl: FetchImpl = fetch,
): Promise<CompanyCountryMaps> {
  const descriptor = release.objects.companies?.countries;
  if (!descriptor) return { companies: {}, contested: {} };
  const document = await loadDescribed<CompanyCountries>(
    release,
    descriptor,
    "company countries",
    fetchImpl,
  );
  if (
    !document ||
    document.kind !== "company_countries" ||
    typeof document.companies !== "object" ||
    document.companies === null ||
    Array.isArray(document.companies)
  ) {
    throw new DataError(
      "schema",
      "The company countries are not the object this app expects.",
      `${descriptor.path}: kind ${document?.kind ?? "missing"}, release ${release.as_of}.`,
    );
  }
  // The contested map is optional by presence: a release published before 2026-11-05
  // has no second answer, and `{}` is the honest reading of that — the Markets bar then
  // places only what the decided map covers, exactly as it did before the field existed.
  const contested = document.contested;
  return {
    companies: document.companies,
    contested:
      contested && typeof contested === "object" && !Array.isArray(contested)
        ? contested
        : {},
  };
}

/**
 * `companies/sizes.json`: zone-percentile size buckets per company.
 *
 * Optional by descriptor or presence (HTTP 404 returns `null` cleanly rather than
 * failing the Markets lens or Compare page on older releases). Cached per release.
 */
export async function loadCompanySizes(
  release: ReleaseDescriptor,
  fetchImpl: FetchImpl = fetch,
): Promise<CompanySizes | null> {
  const key = release.as_of;
  const cached = companySizesCache.get(key);
  if (cached && fetchImpl === fetch) return cached;

  const descriptor = release.objects.companies?.sizes;
  const load = (async (): Promise<CompanySizes | null> => {
    let document: CompanySizes;
    if (descriptor) {
      document = await loadDescribed<CompanySizes>(
        release,
        descriptor,
        "company sizes",
        fetchImpl,
      );
    } else {
      const prefix = release.objects.companies?.prefix ?? "companies/";
      const url = releaseUrl(release, `${prefix}sizes.json`);
      let bytes: Uint8Array;
      try {
        bytes = await fetchBytes(url, "company sizes", fetchImpl);
      } catch (error) {
        if (
          error instanceof DataError &&
          error.kind === "status" &&
          error.detail.includes("answered 404")
        ) {
          return null;
        }
        throw error;
      }
      document = parseJson(bytes, "company sizes") as CompanySizes;
    }
    if (
      !document ||
      document.kind !== "sizes" ||
      document.schema_version !== 2 ||
      document.as_of !== release.as_of ||
      typeof document.caps !== "object" ||
      document.caps === null ||
      Array.isArray(document.caps)
    ) {
      throw new DataError(
        "schema",
        "The company size table is not the shape this app expects.",
        `kind ${document?.kind ?? "missing"}, schema_version ${document?.schema_version ?? "missing"}, as_of ${document?.as_of ?? "missing"}.`,
      );
    }
    return document;
  })();

  if (fetchImpl === fetch) {
    companySizesCache.set(key, load);
    try {
      return await load;
    } catch (error) {
      companySizesCache.delete(key);
      throw error;
    }
  }
  return load;
}

/**
 * `aliases.json`: share-class ticker → published ticker. Lazy, and only on a miss.
 *
 * The happy path must not pay for this object: a visitor who types a published
 * ticker never fetches it, and one who types the class they actually hold pays
 * roughly 60 KB to be told which page their fund is on.
 */
export async function loadAliases(
  release: ReleaseDescriptor,
  fetchImpl: FetchImpl = fetch,
): Promise<FundAliases> {
  if (!release.objects.aliases) {
    throw new DataError(
      "schema",
      "This release does not publish share-class tickers.",
      "A release built before the alias map existed cannot resolve a class ticker.",
    );
  }
  const document = await loadDescribed<FundAliases>(
    release,
    release.objects.aliases.object,
    "aliases",
    fetchImpl,
  );
  if (
    !document ||
    document.as_of !== release.as_of ||
    typeof document.targets !== "object"
  ) {
    throw new DataError(
      "schema",
      "The alias map does not belong to this release.",
      `as_of ${document?.as_of ?? "missing"}, release ${release.as_of}.`,
    );
  }
  return document;
}

const aliasCache = new Map<string, Promise<FundAliases | null>>();

/**
 * The published ticker a share-class ticker belongs to, or `null`.
 *
 * Cached per release and never rejected: a missing or unreadable alias map means
 * "cannot resolve", which the caller reports as an unknown ticker — the same
 * answer it gave before this object existed. In-flight promises are shared so two
 * submits in quick succession cost one fetch.
 */
export async function resolveAlias(
  release: ReleaseDescriptor,
  ticker: string,
  fetchImpl: FetchImpl = fetch,
): Promise<string | null> {
  const key = `${release.as_of}:${release.objects.aliases?.object?.path ?? ""}`;
  let pending = aliasCache.get(key);
  if (!pending) {
    pending = loadAliases(release, fetchImpl).catch(() => null);
    aliasCache.set(key, pending);
  }
  const aliases = await pending;
  return aliases?.targets[ticker] ?? null;
}

/** The catalogue row for a ticker, or `null` when the release does not list it. */
export function catalogueRow(
  catalogue: Catalogue | null,
  ticker: string,
): CatalogueRow | null {
  return catalogue?.funds[ticker] ?? null;
}

/**
 * `securities/{L}.json` — one shard of typed stock symbols, hash-verified.
 *
 * Failure here is a refusal, never a guess: without the descriptor's object the
 * release predates ADR-0014 and the builder says "stocks are not in this release";
 * with it, the bytes must match the hash the descriptor names.
 */
export async function loadSecuritiesShard(
  release: ReleaseDescriptor,
  letter: string,
  fetchImpl: FetchImpl = fetch,
): Promise<SecuritiesShard> {
  const object = release.objects.securities;
  if (!object) {
    throw new DataError(
      "missing-fund",
      "This release does not carry stock symbols.",
      `Release ${release.as_of} has no objects.securities; stocks need a newer release.`,
    );
  }
  const descriptor = object.shards[letter];
  if (!descriptor) {
    throw new DataError(
      "missing-fund",
      "No stock symbols start with that letter in this release.",
      `Release ${release.as_of} has shards ${Object.keys(object.shards).join(", ")}.`,
    );
  }
  const document = await loadDescribed<SecuritiesShard>(
    release,
    descriptor,
    `${letter} stock symbols`,
    fetchImpl,
  );
  if (!document || document.as_of !== release.as_of || !document.securities) {
    throw new DataError(
      "schema",
      "The stock symbols do not belong to this release.",
      `as_of ${document?.as_of ?? "missing"}, release ${release.as_of}.`,
    );
  }
  return document;
}

/**
 * Resolve typed symbols to their published rows, fetching only the shards needed.
 *
 * A symbol that is absent from its shard comes back missing rather than as an error:
 * the caller turns that into "not in this release", which is a different sentence
 * from "that symbol is a fund".
 */
export async function loadSecurities(
  release: ReleaseDescriptor,
  symbols: string[],
  fetchImpl: FetchImpl = fetch,
): Promise<Map<string, SecuritiesRow>> {
  const letters = new Set(symbols.map((symbol) => shardFor(symbol)));
  const rows = new Map<string, SecuritiesRow>();
  await Promise.all(
    [...letters].map(async (letter) => {
      try {
        const shard = await loadSecuritiesShard(release, letter, fetchImpl);
        for (const [symbol, row] of Object.entries(shard.securities)) {
          rows.set(symbol, row);
        }
      } catch (error) {
        // One letter's shard failing must not hide the others: the caller decides
        // whether the symbol it wanted was in it.
        if (!(error instanceof DataError)) throw error;
      }
    }),
  );
  return rows;
}
