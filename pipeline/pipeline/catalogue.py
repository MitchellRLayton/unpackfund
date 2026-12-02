"""The objects a browser reads, as opposed to the ones a build writes.

Day 4 published 8,531 funds and a manifest that listed every one of them with its
hash: 1.29 MB raw, 0.42 MB gzipped, and the app downloaded all of it before it
could verify a single fund. The inventory is not the catalogue — the app needs a
ticker list, one hash per fund it actually loads, names for a search box, and the
funds that hold one company. So a release now publishes five small objects and one
large one:

    release.json            the pointer's body: header + where the rest lives (~1 KB)
    tickers.json            every published ticker, sorted (~25 KB gzipped)
    aliases.json            share-class ticker -> the published ticker for its series
    index/{L}.json          bytes + sha256 per fund, sharded by first character
    catalogue.json          ticker -> name, issuer, ETF flag, coverage, filed net assets
    companies/index.json    company_id -> name, ticker, holder count (search)
    companies/s/{shard}.json  company_id -> name, ticker, country, holders (reverse X-Ray);
                            up to 512 packed shards, three hex digits of sha256(id) mod 512
    companies/{id}.json     the same record, one file per company — the layout a release
                            carried before the shards, kept for the dual-read window
    companies/countries.json  company_id -> ISO country, for the ledger's country tag
    benchmarks/{T}.json     one configured benchmark's traced weights, pre-rolled
    manifest.json           the full file inventory, for audits and `release verify`

Two rules keep the shards honest:

- every shard carries the release's ``as_of``, so a cached object from an older
  release is detectable rather than plausible;
- the objects are derived from the fund documents in the same build, never from a
  side channel, so a company shard cannot name a fund the release does not publish.

``weight_bp`` in a company shard is the fund's *own* weight for that company, the
same integer basis points as the fund document — not a portfolio weight. The
look-through sum stays in the browser (math skill §1).

**Why companies are packed (2026-11-28).** One company record is ~1.4 kB, but there are
~19,800 of them, and R2 bills a Class A write the same for 1 kB and 1 MB: object count,
not bytes, is what a nightly release costs. Packing them into 512 shards takes a release
from ~29,700 objects to ~10,440 (ADR-0031), which is what keeps 31 nights inside the free
million. Presence of `objects.companies.shards` is the switch: a client that finds it
reads the shards; one that does not reads the per-company files, so the bundle can ship
before the data does (`data-contract-and-release` §8).

"""

from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
from collections.abc import Mapping
from typing import Any, Iterable, Sequence

from . import benchmarks as benchmarks_mod
from . import company_countries as company_countries_mod
from .artifact import canonical_bytes, company_rows, sha256_hex, shown_coverage_pct

#: Tickers that do not start with a letter share one shard.
SHARD_OTHER = "_"

#: A release larger than this many company shards is a bug, not a big universe.
MAX_COMPANIES = 200_000

#: The packed company layout's modulus. 512 shards put a release at ~10,440 objects a night
#: (ADR-0031): 256 would double the largest shard for no object saving, and 1,024 adds 512
#: writes a night (~16k a period) for a shard-size gain nothing needs.
COMPANY_SHARD_COUNT = 512

#: Where the packed shards live. The prefix is in the descriptor, so a client never guesses it.
COMPANY_SHARD_PREFIX = "companies/s/"

#: The packed shard body's own version. Separate from the fund document's `SCHEMA_VERSION`:
#: this object is a different shape with a different reader.
COMPANY_SHARD_SCHEMA_VERSION = 1

#: The object that names every packed shard and its hash. It is a *separate* described object
#: rather than 512 entries in `release.json`, because the pointer is fetched on every page load
#: and is served `no-cache`: inline hashes cost it ~77 kB raw / ~24 kB gzipped, which this buys
#: back for one more object a night (ADR-0031's 2026-11-28 amendment). The web reads it lazily,
#: only when a company drawer opens.
COMPANY_SHARD_INDEX = "companies/shards.json"

#: The shard index's own version, separate from a shard body's.
COMPANY_SHARD_INDEX_SCHEMA_VERSION = 1

#: How a release may publish company records. `files` is the pre-2026-11-28 layout, `shards`
#: is the packed one, and `both` is the one-release dual-write the rollout allows.
COMPANY_SHARD_LAYOUTS = ("files", "both", "shards")


def shard_for(ticker: str) -> str:
    """The index shard a ticker belongs to: its first character, or ``_``."""
    first = ticker[:1].upper()
    return first if "A" <= first <= "Z" else SHARD_OTHER


def tickers_object(as_of: str, tickers: Iterable[str]) -> dict[str, Any]:
    """Every published ticker, sorted — the builder's whole catalogue need."""
    return {"as_of": as_of, "tickers": sorted(tickers)}


def index_shards(as_of: str, files: Iterable[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """``funds/{TICKER}.json`` entries → ``index/{L}.json`` documents.

    The shard is what the app checks a fund against, so it carries exactly the two
    facts that check needs. Sharding by first character keeps a portfolio's cold
    load to one or two small requests instead of the whole inventory.
    """
    shards: dict[str, dict[str, Any]] = {}
    for entry in files:
        ticker = _ticker_from_path(entry["path"])
        if ticker is None:
            continue
        shard = shards.setdefault(
            shard_for(ticker), {"as_of": as_of, "funds": {}}
        )
        shard["funds"][ticker] = {"bytes": entry["bytes"], "sha256": entry["sha256"]}
    for document in shards.values():
        document["funds"] = dict(sorted(document["funds"].items()))
    return dict(sorted(shards.items()))


def catalogue_object(
    as_of: str, funds: Iterable[dict[str, Any]], *, etf_classifier: str
) -> dict[str, Any]:
    """Ticker → what a search result needs to show, in as few bytes as possible.

    Entries are arrays rather than objects because 8,531 of them is 470 KB instead
    of 940 KB, and the order is fixed: ``[name, issuer, etf, coverage_pct,
    net_assets]``. The app's ``loadCatalogue`` is the only reader, so a positional
    format with one documented order is cheaper than a self-describing one nobody
    reads.

    ``coverage_pct`` is the figure the fund's page states (``artifact.shown_coverage_pct``):
    for a fund with an ``exposure`` view (ADR-0032) it is the view's coverage, while the fund
    document's own ``coverage_pct`` stays the filed one.

    ``net_assets`` is the fund's own filed N-PORT figure in whole dollars, or
    ``null`` when the filing reports none — never a zero standing in for "unknown".
    It is the directory's only size order (operator's instruction, 2026-11-02), and
    it is the filing's own number rather than a vendor AUM: the release already
    parses it for every weight it publishes, so publishing it adds no source, no
    fetch and no second definition of "how big is this fund". The field is additive
    to the object: the validator still accepts a four-element row from a release
    built before it existed, and the web reader treats a missing element as null.

    ``etf_classifier`` rides at the top because the flag is a *test*, not a fact:
    ``name_rule_v1`` misses exchange-traded funds whose name reads like a mutual
    fund (VOO files as ``VANGUARD 500 INDEX FUND``), so a consumer that shows the
    label has to know which test it came from and that ADR-0007 C3 will replace it.
    """
    entries: dict[str, list[Any]] = {}
    for fund in funds:
        entries[fund["ticker"]] = [
            fund["name"],
            fund["issuer"],
            1 if fund.get("etf") else 0,
            fund["coverage_pct"],
            fund.get("net_assets"),
        ]
    return {
        "as_of": as_of,
        "etf_classifier": etf_classifier,
        "funds": dict(sorted(entries.items())),
    }


def alias_object(as_of: str, aliases: dict[str, str]) -> dict[str, Any]:
    """Share-class ticker → the published ticker of the same portfolio.

    The SEC fund ticker file lists 28,613 tickers across 12,265 series: a fund is a
    portfolio with many classes (VOO the ETF, VFIAX Admiral, VFINX Investor), and a
    release publishes one file per series. Without this map a visitor who types the
    class they actually own gets "not found", which is the one dead end the plan
    forbids. ``targets`` is alias → published, so a lookup is one dictionary read in
    the browser; the published ticker is never a key (it is its own page) and a
    target that is not published is a validator failure, not a redirect to nowhere.
    """
    return {"as_of": as_of, "targets": dict(sorted(aliases.items()))}


def company_objects(
    as_of: str,
    documents: Iterable[dict[str, Any]],
    countries: Mapping[str, str] | None = None,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    """Reverse X-Ray: one shard per company, plus a search index.

    ``company_id`` is the only identity that survives share classes (math §3), so
    the reverse lookup is keyed by it. A fund that reports the same company twice
    (two asset categories, say) is summed into one row, because "this fund holds
    2.1% of NVIDIA" is one fact.

    ``countries`` is the decision ``company_countries.decide`` reached from the
    filings; a company it could not decide simply has no key here. The shard carries
    it because the shard is the company's own record (`/c` reads it), and the compact
    ``companies/countries.json`` is the same value pre-rolled for the ledger — one
    decision, two renderings, and the validator checks the second against the first.
    """
    companies: dict[str, dict[str, Any]] = {}
    for document in documents:
        ticker = document["ticker"]
        for row in company_rows(document):
            company_id = row.get("company_id")
            if not company_id:
                continue
            weight_bp = int(row["weight_bp"])
            if weight_bp == 0:
                continue
            entry = companies.setdefault(
                company_id,
                {"name": row["name"], "ticker": row.get("ticker"), "name_weight": weight_bp, "funds": {}},
            )
            # The label comes from the row that carries the most weight, so the
            # name does not depend on which fund happened to be read first.
            if weight_bp > entry["name_weight"]:
                entry["name_weight"] = weight_bp
                entry["name"] = row["name"]
                entry["ticker"] = row.get("ticker")
            elif entry["ticker"] is None and row.get("ticker"):
                entry["ticker"] = row["ticker"]
            entry["funds"][ticker] = entry["funds"].get(ticker, 0) + weight_bp

    if len(companies) > MAX_COMPANIES:
        raise ValueError(f"{len(companies):,} companies exceeds the {MAX_COMPANIES:,} shard guard")

    index: list[list[Any]] = []
    shards: dict[str, dict[str, Any]] = {}
    for company_id in sorted(companies):
        entry = companies[company_id]
        holders = dict(sorted(entry["funds"].items(), key=lambda pair: (-pair[1], pair[0])))
        country = (countries or {}).get(company_id)
        shards[company_id] = {
            "as_of": as_of,
            "company_id": company_id,
            "name": entry["name"],
            "ticker": entry["ticker"],
            **({"country": country} if country else {}),
            "funds": [[ticker, weight] for ticker, weight in holders.items()],
        }
        index.append([company_id, entry["name"], entry["ticker"], len(holders)])

    return {"as_of": as_of, "companies": index}, shards


def company_shard_for(company_id: str) -> str:
    """The packed shard a company id belongs to: three hex digits of ``sha256(id) mod 512``.

    The same shape as `shard_for` above — one function decides the shard, and the writer and
    the validator both call it — but keyed by a digest rather than a first character: every
    ``c_`` id starts with the same letter, so a first-character shard would put all 19,800
    companies in one object. Only the low 16 bits matter for ``% 512``, which is why the
    digest's last two bytes are enough; the web reader implements the same rule with the
    last four hex digits (`web/lib/data.ts`).
    """
    digest = hashlib.sha256(company_id.encode("utf-8")).digest()
    return f"{int.from_bytes(digest[-2:], 'big') % COMPANY_SHARD_COUNT:03x}"


def compact_bytes(document: dict[str, Any]) -> bytes:
    """Compact bytes for a packed browser object: fixed key order, no whitespace, newline.

    Deliberately not ``artifact.canonical_bytes``: that one is indented because a fund
    document is diffed by humans, and indentation is ~2.5x the bytes for the same data.
    These objects are fetched by a browser and read by nothing, so their job is to be small
    (``companies/countries.json`` and ``benchmarks.canonical_bytes`` make the same call);
    byte stability comes from the fixed key order and the sorted maps, not the whitespace.
    """
    return (json.dumps(document, separators=(",", ":"), ensure_ascii=False) + "\n").encode("utf-8")


def pack_company_shards(
    as_of: str, shards: Mapping[str, dict[str, Any]]
) -> dict[str, dict[str, Any]]:
    """Per-company reverse-X-Ray documents → up to 512 packed company shards.

    ``shards`` is `company_objects`' second return value: one small document per company.
    The packed row drops the two fields that would repeat in every one (``as_of``,
    ``company_id``) because the shard carries them once. Ids, shard keys and holders are
    sorted, so two builds of one release produce identical bytes (invariant I5).
    """
    packed: dict[str, dict[str, Any]] = {}
    for company_id in sorted(shards):
        document = shards[company_id]
        key = company_shard_for(company_id)
        shard = packed.setdefault(
            key,
            {
                "schema_version": COMPANY_SHARD_SCHEMA_VERSION,
                "kind": "company_shard",
                "as_of": as_of,
                "shard": key,
                "companies": {},
            },
        )
        entry: dict[str, Any] = {"name": document["name"], "ticker": document["ticker"]}
        if document.get("country"):
            entry["country"] = document["country"]
        entry["funds"] = document["funds"]
        shard["companies"][company_id] = entry
    return dict(sorted(packed.items()))


def company_shard_index_object(
    as_of: str, shard_files: Mapping[str, dict[str, Any]]
) -> dict[str, Any]:
    """The shard index's body: every non-empty shard and the two facts a client verifies.

    Only non-empty shards are listed; the path is ``prefix + key + ".json"``, because the
    prefix is stated once. Both this object and each shard are fetched by a browser, so the
    body is compact (`compact_bytes`) and its own hash is what the pointer carries.
    """
    return {
        "schema_version": COMPANY_SHARD_INDEX_SCHEMA_VERSION,
        "kind": "company_shard_index",
        "as_of": as_of,
        "prefix": COMPANY_SHARD_PREFIX,
        "count": COMPANY_SHARD_COUNT,
        "files": dict(sorted(shard_files.items())),
    }


def release_object(
    *,
    header: dict[str, Any],
    objects: dict[str, Any],
) -> dict[str, Any]:
    """The document the pointer publishes: the header plus where everything is."""
    return {
        "schema_version": 2,
        "kind": "release",
        **header,
        "objects": objects,
    }


def object_entry(path: str, payload: bytes) -> dict[str, Any]:
    return {"path": path, "bytes": len(payload), "sha256": sha256_hex(payload)}


def encode(document: dict[str, Any]) -> bytes:
    return canonical_bytes(document)


def _ticker_from_path(path: str) -> str | None:
    if not path.startswith("funds/") or not path.endswith(".json"):
        return None
    return path[len("funds/") : -len(".json")]


def summarise(sizes: dict[str, int]) -> str:
    """One log line: how big the objects a browser reads turned out to be."""
    total = sum(sizes.values())
    biggest = max(sizes.items(), key=lambda pair: pair[1]) if sizes else ("none", 0)
    return (
        f"objects: {len(sizes)} file(s), {total / 1e3:.0f} kB "
        f"(largest {biggest[0]} {biggest[1] / 1e3:.0f} kB)"
    )


def gzip_ratio(payload: bytes) -> float:
    """Compressed size over raw, for the log line that says what a browser pays."""
    import gzip

    compressed = gzip.compress(payload, 6)
    return len(compressed) / max(len(payload), 1)


def write_release_objects(
    release_dir: Path | str,
    *,
    release: str,
    documents: list[dict],
    files: list[dict],
    header: dict,
    manifest_payload: bytes,
    aliases: dict[str, str] | None = None,
    etf_classifier: str = "",
    benchmarks: Iterable[str] = benchmarks_mod.BENCHMARK_TICKERS,
    securities_source: dict | None = None,
    mmf_aliases: Sequence[Mapping[str, str]] = (),
    countries: Mapping[str, str] | None = None,
    invalid_country_rows: int = 0,
    countries_fallback: Mapping[str, Any] | None = None,
    countries_contested: Mapping[str, str] | None = None,
    countries_overrides: Mapping[str, Any] | None = None,
    company_layout: str = "shards",
) -> dict:
    """Write the objects a browser reads and describe them in ``release.json``.

    Sizes are logged because they are the reason this exists: the day-4 manifest was
    1.29 MB (0.42 MB gzipped) and the app downloaded it before verifying one fund.
    """
    release_dir = Path(release_dir)
    sizes: dict[str, int] = {}

    def write(relative: str, document: dict) -> dict:
        body = encode(document)
        target = release_dir / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(body)
        sizes[relative] = len(body)
        return object_entry(relative, body)

    tickers = tickers_object(release, [document["ticker"] for document in documents])
    tickers_entry = write("tickers.json", tickers)

    shard_entries: dict[str, dict] = {}
    for shard, document in index_shards(release, files).items():
        shard_entries[shard] = write(f"index/{shard}.json", document)

    catalogue_entry = write(
        "catalogue.json",
        catalogue_object(
            release,
            [
                {
                    "ticker": document["ticker"],
                    "name": document["name"],
                    "issuer": document["issuer"],
                    "etf": document["etf"],
                    "coverage_pct": shown_coverage_pct(document),
                    # The fund document carries the size so a fund page can show it;
                    # the catalogue is a projection of the documents, never a second
                    # read of the filing (the validator gates that equality).
                    "net_assets": document.get("net_assets"),
                }
                for document in documents
            ],
            etf_classifier=etf_classifier,
        ),
    )

    alias_entries = aliases or {}
    alias_entry = write("aliases.json", alias_object(release, alias_entries))

    company_index, company_shards = company_objects(release, documents, countries)
    company_index_entry = write("companies/index.json", company_index)
    if company_layout not in COMPANY_SHARD_LAYOUTS:
        raise ValueError(
            f"company_layout {company_layout!r} is not one of {', '.join(COMPANY_SHARD_LAYOUTS)}"
        )
    # The legacy layout is written only inside the dual-read window (`files`/`both`). The
    # packed layout is what the nightly publishes, because object count — not bytes — is
    # what a release costs (ADR-0031).
    if company_layout in ("files", "both"):
        for company_id, document in company_shards.items():
            write(f"companies/{company_id}.json", document)
    shard_files: dict[str, dict[str, Any]] = {}
    if company_layout in ("shards", "both"):
        for key, document in pack_company_shards(release, company_shards).items():
            relative = f"{COMPANY_SHARD_PREFIX}{key}.json"
            body = compact_bytes(document)
            target = release_dir / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(body)
            sizes[relative] = len(body)
            shard_files[key] = {"bytes": len(body), "sha256": sha256_hex(body)}
    shard_index_entry: dict[str, Any] | None = None
    if shard_files:
        index_body = compact_bytes(company_shard_index_object(release, shard_files))
        index_target = release_dir / COMPANY_SHARD_INDEX
        index_target.parent.mkdir(parents=True, exist_ok=True)
        index_target.write_bytes(index_body)
        sizes[COMPANY_SHARD_INDEX] = len(index_body)
        shard_index_entry = {
            "path": COMPANY_SHARD_INDEX,
            "bytes": len(index_body),
            "sha256": sha256_hex(index_body),
        }
    company_files_written = len(company_shards) if company_layout in ("files", "both") else 0

    # The company→country map the ledger tags rows with (operator's instruction,
    # 2026-11-02). Optional by presence, like the benchmark: a release that decided no
    # countries publishes no object and the app shows no tag — the dual read, skill §8.
    # Compact encoder, not the fund document's indented one: it is fetched by a
    # browser and read by nothing (`benchmarks.canonical_bytes` makes the same call).
    countries_entry: dict | None = None
    if countries:
        countries_document = company_countries_mod.build_object(
            release,
            countries,
            company_total=len(company_shards),
            invalid_rows=invalid_country_rows,
            fallback=countries_fallback,
            contested_map=countries_contested,
            overrides=countries_overrides,
        )
        countries_body = company_countries_mod.canonical_bytes(countries_document)
        if len(countries_body) > company_countries_mod.MAX_COUNTRIES_BYTES:
            raise ValueError(
                f"companies/countries.json is {len(countries_body):,} B, over the "
                f"{company_countries_mod.MAX_COUNTRIES_BYTES:,} B ceiling — the object "
                "exists to be smaller than the company shards it summarises"
            )
        target = release_dir / "companies/countries.json"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(countries_body)
        sizes["companies/countries.json"] = len(countries_body)
        countries_entry = object_entry("companies/countries.json", countries_body)

    # Money-market aliases (AU-2, docs/platform/automation-spec.yaml T-AU-2.2): the
    # series that file N-MFP and never N-PORT. Optional by presence, like the benchmark,
    # so a release that has none keeps the shape every consumer already reads.
    mmf_entry: dict | None = None
    if mmf_aliases:
        mmf_body = encode({"schema_version": 1, "aliases": list(mmf_aliases)})
        target = release_dir / "mmf_aliases.json"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(mmf_body)
        sizes["mmf_aliases.json"] = len(mmf_body)
        mmf_entry = object_entry("mmf_aliases.json", mmf_body)

    # The compact benchmark (ADR-0015): one fund's weights pre-rolled to companies,
    # so `/x` fetches 43 kB instead of 1.58 MB for the table's comparison column.
    # Written with this module's compact encoder, not the fund document's indented
    # one — see `benchmarks.canonical_bytes` for why that is not a drift.
    benchmark_entries: dict[str, dict] = {}
    for ticker, document in sorted(
        benchmarks_mod.build_benchmark_documents(documents, benchmarks).items()
    ):
        relative = f"benchmarks/{ticker}.json"
        body = benchmarks_mod.canonical_bytes(document)
        target = release_dir / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(body)
        sizes[relative] = len(body)
        benchmark_entries[ticker] = object_entry(relative, body)

    # The typed-symbol object (ADR-0014). Built here rather than in build.py because
    # the ``l_``-twin refusal needs the release's own company index, which exists
    # only at this point — and a twin is exactly the case where one company would
    # otherwise be listed twice in the ledger.
    securities_entry: dict | None = None
    securities_sizes: dict[str, int] = {}
    if securities_source is not None:
        from . import securities as securities_module

        built_securities = securities_module.build(
            securities_source,
            fund_tickers=[document["ticker"] for document in documents],
            alias_tickers=list(alias_entries),
            twins=securities_module.twin_names(company_index["companies"]),
        )
        written = securities_module.write_release_objects(
            release_dir, release=release, securities=built_securities
        )
        securities_sizes = written["sizes"]
        sizes.update(securities_sizes)
        securities_entry = written["objects"]

    release_document = release_object(
        header={
            key: value
            for key, value in header.items()
            if key not in {"schema_version", "files"}
        },
        objects={
            "manifest": object_entry("manifest.json", manifest_payload),
            "tickers": tickers_entry,
            "catalogue": catalogue_entry,
            "fund_index": {
                "prefix": "index/",
                "shards": sorted(shard_entries),
                "funds": len(files),
            },
            "companies": {
                "index": company_index_entry,
                "prefix": "companies/",
                "count": len(company_shards),
                # Presence is the switch: a client that finds `shards` reads the shard index
                # and then a shard, and one that does not reads `companies/{id}.json` as it
                # always has (dual read, data-contract-and-release §8). This is a normal
                # described object (`path`, `bytes`, `sha256`), so the generic descriptor walk
                # verifies it before upload — the 512 per-shard hashes live inside it.
                **({"shards": shard_index_entry} if shard_index_entry else {}),
                **({"countries": countries_entry} if countries_entry else {}),
            },
            "aliases": {
                "object": alias_entry,
                "count": len(alias_entries),
            },
            # Both families are optional by presence: a release that pre-rolls no
            # benchmark, or ships no typed symbols, simply omits them, and the app
            # falls back to what it can always fetch (the contract's dual-read rule,
            # skill §8).
            **({"benchmarks": {"prefix": "benchmarks/", "files": benchmark_entries}}
               if benchmark_entries else {}),
            **({"securities": securities_entry}
               if securities_entry is not None else {}),
            **({"mmf_aliases": {"object": mmf_entry, "count": len(mmf_aliases)}}
               if mmf_entry is not None else {}),
        },
    )
    release_payload = encode(release_document)
    (release_dir / "release.json").write_bytes(release_payload)
    sizes["release.json"] = len(release_payload)

    total = sum(size for path, size in sizes.items() if path != "release.json")
    summary = (
        f"{len(sizes):,} object(s), {total / 1e6:.2f} MB — "
        f"tickers {sizes['tickers.json'] / 1e3:.0f} kB, catalogue {sizes['catalogue.json'] / 1e3:.0f} kB, "
        f"{len(shard_entries)} index shard(s), {len(company_shards):,} company record(s) in "
        f"{len(shard_files)} packed shard(s) + {company_files_written:,} per-company file(s) "
        f"({sum(size for path, size in sizes.items() if path.startswith('companies/')) / 1e6:.1f} MB), "
        f"{len(alias_entries):,} alias(es) ({sizes['aliases.json'] / 1e3:.0f} kB), "
        + "".join(
            f"benchmark {ticker} {sizes[f'benchmarks/{ticker}.json'] / 1e3:.0f} kB, "
            for ticker in benchmark_entries
        )
        + (
            f"countries {sizes['companies/countries.json'] / 1e3:.0f} kB "
            f"({len(countries):,} decided), "
            if countries_entry is not None
            else ""
        )
        + (
            f"{securities_entry['count']:,} symbol(s) in {len(securities_sizes)} "
            f"securities shard(s) ({securities_entry['bytes'] / 1e3:.0f} kB), "
            if securities_entry is not None
            else ""
        )
        + f"pointer {len(release_payload) / 1e3:.1f} kB"
    )
    return {
        "summary": summary,
        "sizes": dict(sorted(sizes.items())),
        "release_bytes": len(release_payload),
        "release_sha256": sha256_hex(release_payload),
    }


__all__ = [
    "COMPANY_SHARD_COUNT",
    "COMPANY_SHARD_INDEX",
    "COMPANY_SHARD_INDEX_SCHEMA_VERSION",
    "COMPANY_SHARD_LAYOUTS",
    "COMPANY_SHARD_PREFIX",
    "COMPANY_SHARD_SCHEMA_VERSION",
    "MAX_COMPANIES",
    "SHARD_OTHER",
    "alias_object",
    "catalogue_object",
    "compact_bytes",
    "company_objects",
    "company_shard_for",
    "company_shard_index_object",
    "encode",
    "gzip_ratio",
    "index_shards",
    "object_entry",
    "pack_company_shards",
    "release_object",
    "shard_for",
    "summarise",
    "tickers_object",
    "write_release_objects",
]

_ = math  # keep the import for future size maths without an unused-import warning
