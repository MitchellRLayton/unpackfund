"""The published per-fund JSON: shape, canonical bytes, hash.

Field order is fixed and hashing runs over the exact serialised bytes, so a
release diff that changes a number changes a hash and nothing else. Two runs on
the same filing must produce identical bytes — that is the determinism gate.
"""

from __future__ import annotations

import re

from . import weights
from .identifiers import UNNAMED_HOLDING, is_licensed, public_name
from .namespaces import is_security_id
from .classify import CATEGORY_ORDER

import hashlib
import json
import os
import time
from typing import Any

SCHEMA_VERSION = 1
SOURCE_NPORT = "SEC N-PORT"

#: The hard ceiling on one fund document. It was 200,000 B until 2026-10-30, when the
#: operator ruled that the 211 funds it excluded — VTI, VT, VXUS, DFAX among them — are
#: the ones most investors actually hold, so a wide release without them defeats the
#: point. 2 MB covers the largest observed document (DFAX, 1,594,655 B) with headroom.
#: The page cost is one gzipped fetch (~120 kB for VTI), not a per-scroll cost: a fund
#: page renders exactly one document.
MAX_FUND_BYTES = 2_000_000

#: Where a document stops being cheap. Not a gate — the validator reports the count so
#: a release cannot quietly become 8,000 large pages.
LARGE_FUND_BYTES = 500_000


def canonical_bytes(document: dict[str, Any]) -> bytes:
    """Stable serialisation: fixed key order, 2-space indent, trailing newline."""
    return (json.dumps(document, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def sha256_hex(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def utc_now_iso() -> str:
    """``generated_at``, overridable with SOURCE_DATE_EPOCH for reproducible builds."""
    epoch = os.environ.get("SOURCE_DATE_EPOCH")
    if epoch:
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(int(epoch)))
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def category_fields(holdings: list[dict[str, Any]]) -> dict[str, Any]:
    """The two ADR-0016 objects for a published vector, derived from its rows.

    One implementation for the filed vector and the composed one: both are lists of
    published rows, and the split of a document is a function of exactly what it
    publishes. Two implementations here would be a number that can disagree with itself.
    """
    rows = [
        (row["asset_cat"], row["weight_bp"], bool(row.get("company_id")))
        for row in holdings
    ]
    return {
        "categories": weights.category_totals(rows),
        "coverage_by_cat": weights.category_coverage(rows),
    }


def _identified(row: dict[str, Any]) -> bool:
    """A row is identified when it resolved to a company *or* to any other identity.

    ``identified`` is the wider of the two: a security's own identifier names what the
    row *is* even when no company can be attached — a Treasury line, a fund share, a
    cash sweep. Attribution implies identification, so a row carrying ``company_id``
    counts as identified whether or not the flag was set; the reverse direction is the
    whole point of the field, and the validator refuses a release where it is reversed.
    """
    return bool(row.get("company_id")) or bool(row.get("identified"))


def published_row(row: dict[str, Any]) -> dict[str, Any]:
    """A row as the contract publishes it: the caller's keys, plus the flag.

    A composed vector arrives from the flattener as plain dictionaries that predate the
    field, and the row shape is the *document's* contract — not each producer's — so the
    document layer states it once, here, rather than asking every caller to remember it.

    An absent flag derives from attribution, which can only *lower* the published
    identification: a composed row whose security was named in the child vector reads as
    unidentified here, never the other way round. Understating is the only safe
    direction for a number that is checked against its own rows.
    """
    if "identified" in row:
        return row
    published: dict[str, Any] = {}
    for key, value in row.items():
        published[key] = value
        if key == "weight_bp":
            published["identified"] = bool(row.get("company_id"))
    if "identified" not in published:
        published["identified"] = bool(row.get("company_id"))
    return published


def identified_fields(
    holdings: list[dict[str, Any]],
    *,
    identified_pct: float | None = None,
    identified_by_cat: dict[str, float | None] | None = None,
) -> dict[str, Any]:
    """The two identification objects for a published vector (contract §1, additive).

    ``coverage_pct`` counts the weight that resolved to a *company*; this counts the
    weight that resolved to *anything* — a company, a named security, a fund share.
    Measured on the wide release, 88.6 % of gross is identified against 62.5 % covered,
    so the site understated what it knows by 26 points.

    The derivation is the coverage derivation, not a second definition of it: the same
    rows, the same gross denominator (``Σ|weight_bp|``, both sides of a short), the same
    one-decimal rounding, and the same ``None``-for-no-weight rule — ``by_cat`` is
    literally ``weights.category_coverage`` reading the identified flag instead of the
    company flag, so the two splits cannot round differently. A caller that measures the
    split from a wider source may pass either value in; the validator compares what the
    document claims against these rows, so a document cannot publish an identity its own
    vector does not carry.
    """
    by_cat = weights.category_coverage(
        [(row["asset_cat"], row["weight_bp"], _identified(row)) for row in holdings]
    )
    if identified_by_cat is not None:
        # The contract's six keys, in ``classify.CATEGORY_ORDER`` order, whatever order
        # the caller's dict arrived in: key order is the published byte order.
        by_cat = {name: identified_by_cat.get(name, by_cat[name]) for name in CATEGORY_ORDER}
    if identified_pct is None:
        gross = sum(abs(row["weight_bp"]) for row in holdings)
        found = sum(abs(row["weight_bp"]) for row in holdings if _identified(row))
        identified_pct = round(100 * found / gross, 1) if gross else 0.0
    return {"identified_pct": identified_pct, "identified_by_cat": by_cat}


def security_matched_fields(holdings: list[dict[str, Any]]) -> dict[str, Any]:
    """``security_matched_pct``: the share of the fund that is an ``f_`` company, or nothing.

    ``coverage_pct`` counts the weight on any company, and an ``f_`` company is one the ladder
    could not name beyond its share line — OpenFIGI says *which security*, not *which company* —
    so it has no size, sector or industry (owner decision OD-CV1, 2026-11-18: counted, and
    disclosed). This is the disclosure: the part of ``coverage_pct`` that is security-matched
    only, so no surface can show the attributed figure without the means to say so.

    **Optional by presence.** A document with no ``f_`` row publishes no key, so a release built
    without an OpenFIGI cache is byte-identical to one built before the field existed, and a
    consumer that ignores it reads the document it read before. Same derivation as coverage: the
    published rows, the gross denominator (both sides of a short), one decimal. Derived here and
    checked by the validator, never passed in.
    """
    gross = sum(abs(row["weight_bp"]) for row in holdings)
    matched = sum(
        abs(row["weight_bp"]) for row in holdings if is_security_id(row.get("company_id"))
    )
    if not gross or not matched:
        return {}
    return {"security_matched_pct": round(100 * matched / gross, 1)}


def build_fund_artifact(
    *,
    ticker: str,
    fund_id: str,
    name: str,
    issuer: str,
    as_of: str,
    filed_at: str,
    source_url: str,
    coverage_pct: float,
    etf: bool,
    identified_pct: float | None = None,
    identified_by_cat: dict[str, float | None] | None = None,
    holdings: list[dict[str, Any]],
    metrics: dict[str, float | None],
    warnings: list[str],
) -> dict[str, Any]:
    """Assemble the artifact in contract order (``data-contract-and-release`` §1).

    ``categories`` and ``coverage_by_cat`` are **derived here, not passed in**: the split
    of a document is a function of the rows it publishes, so deriving it makes it
    impossible for a caller to publish a vector and a split that disagree — including the
    flattened path, where the rows are a composition rather than a filing (ADR-0016).
    ``identified_pct`` / ``identified_by_cat`` follow the same rule when they are not
    given, and are *checked* against it when they are: a caller may measure the wider
    split from a source the rows do not carry, but the validator holds the published
    number to the published vector.
    """
    lag_days = _days_between(filed_at, as_of)
    return {
        "schema_version": SCHEMA_VERSION,
        "ticker": ticker,
        "fund_id": fund_id,
        "name": public_name(name),
        "issuer": issuer,
        # Additive to schema 1, and the reason it is here rather than in the
        # catalogue: three consumers want one label (the catalogue row, a fund
        # page, and any ETF/mutual-fund filter), and computing it in three
        # places is exactly how `catalogue.json` came to say "not an ETF" for
        # all 8,531 funds while the release summary said 3,172. The test that
        # produced it is named once per release (`etf_classifier`), not 8,531
        # times; ADR-0007 C3 will replace the test, not the field.
        "etf": etf,
        "as_of": as_of,
        "filed_at": filed_at,
        "lag_days": lag_days,
        "source": SOURCE_NPORT,
        "source_url": source_url,
        "coverage_pct": coverage_pct,
        # ADR-0016: what the fund is made of, and how much of each part we can name.
        # ``categories`` is the "60/40" fact in integer basis points and sums to the
        # holding total; ``coverage_by_cat`` is the only coverage number that can be
        # compared across funds, because it measures inside one asset class.
        **category_fields(holdings),
        # Additive to schema 1 (§1): what the fund can *name*, against what it can
        # attribute. Sits between ``coverage_by_cat`` and ``holdings`` because it is
        # the same statement one level wider — coverage says "a company", this says
        # "a company or a named security" — and a consumer that ignores both reads the
        # document it read before.
        **identified_fields(
            holdings,
            identified_pct=identified_pct,
            identified_by_cat=identified_by_cat,
        ),
        # Additive, optional by presence: how much of ``coverage_pct`` is security-matched only.
        **security_matched_fields(holdings),
        "holdings": holdings,
        "metrics": metrics,
        "warnings": warnings,
    }


def _days_between(later: str, earlier: str) -> int:
    from datetime import date

    later_date = date.fromisoformat(later)
    earlier_date = date.fromisoformat(earlier)
    return (later_date - earlier_date).days


def holding_row(
    *,
    company_id: str | None,
    name: str,
    ticker: str | None,
    asset_cat: str,
    weight_bp: int,
    identified: bool | None = None,
    filed_country: str | None = None,
) -> dict[str, Any]:
    """One published holding row.

    ``name`` is redacted: some filings put the CUSIP where the security name goes
    (``"742718109"``) or embed one in a Bloomberg string (``"New Issuer: BB Company
    ID:072219595"``), and 23 funds in the widened universe did exactly that. The row
    stays — its weight is real and the coverage denominator needs it — but the
    identifier is replaced, and a name that was nothing but the identifier becomes
    ``UNNAMED_HOLDING`` rather than an empty string.

    ``asset_cat`` is additive to schema v1 and is what lets the UI label cash and
    derivatives instead of presenting them as companies. CUSIP and ISIN are
    deliberately absent: they never leave the pipeline (compliance rule).

    A row with no ``company_id`` gets no ``ticker`` either. The as-filed ticker is
    not a ticker in that case: on the widened universe it was a fund's own
    identifier, a Bloomberg suffix (``JHDG US``) or a CUSIP (``47803P419``) for
    bond and fund-of-funds holdings, and 27 of them failed the release's own CUSIP
    check. If we cannot name the company, we cannot vouch for the identifier, so
    the row keeps its as-filed name and nothing else.

    ``filed_country`` is the filing's own ``invCountry`` for this position, and it is
    published **only on a row that resolved to no company** — the one case where the
    release has no better answer. It is not the company's domicile: that is decided
    once, by value, across every fund that holds the company
    (``company_countries``), and a consumer that has a ``company_id`` must read the
    company map instead. The field exists so the Markets bar can place a position the
    identity ladder could not name, rather than drawing it as weight with no market.
    """
    row: dict[str, Any] = {
        "company_id": company_id,
        "name": public_name(name),
        "ticker": ticker if company_id and not is_licensed(ticker) else None,
        "asset_cat": asset_cat,
        "weight_bp": weight_bp,
        # Last key of the row, and the row's widest statement: this weight can be
        # named. ``None`` derives it from attribution, which is the honest default for
        # a caller that only knows a company id — a row we can attribute is a row we
        # have identified, and a caller that knows *more* (a resolved security
        # identifier on a row with no company) passes ``identified=True`` explicitly.
        "identified": bool(company_id) if identified is None else bool(identified),
    }
    # Additive by presence, and only where it is the best answer available: a row with
    # a company id must not carry a second, weaker country beside the decided one.
    if filed_country and not company_id:
        row["filed_country"] = filed_country
    return row

#: Fields a flattened fund adds to the document, in contract order, between ``metrics``
#: and ``warnings``. ``components`` is the sleeve view a reader wants ("this fund holds
#: these funds at these weights"); ``lookthrough`` is the provenance of the vector in
#: ``holdings`` — how deep the walk went, how much of NAV arrived through fund edges,
#: and what is left unresolved. **Their presence is the signal**: a document with
#: ``lookthrough`` has a flattened ``holdings``; one without has the filed vector. There
#: is no flag to disagree with the data.
FUND_OF_FUNDS_FIELDS = ("components", "lookthrough")


def _exposure_block(document: dict[str, Any]) -> dict[str, Any] | None:
    """The ``exposure`` view a document is read through, or ``None`` when it is read as filed."""
    block = document.get("exposure")
    if isinstance(block, dict) and block.get("holdings"):
        return block
    return None


def shown_coverage_pct(document: dict[str, Any]) -> float | None:
    """The one coverage figure a reader is given for a fund (ADR-0032).

    A fund with an ``exposure`` view is shown through it, so its page states that view's
    coverage while the document's own ``coverage_pct`` stays the filed figure. The
    ``catalogue.json`` row and the validator's check of that row read it from here, so the
    funds directory and the fund page cannot state two numbers for one fund.
    """
    return (_exposure_block(document) or document).get("coverage_pct")


def company_rows(document: dict[str, Any]) -> list[dict[str, Any]]:
    """The rows that say how much of each company a fund gives its holder (ADR-0032).

    **The one selector.** When a fund's filing had a placeable single-name equity swap the
    document carries an ``exposure`` view, and that view — not the filed ``holdings`` — is the
    answer to "how much of company X does this fund give me": the reverse index, the benchmark
    rollup, the company count and the validator's re-derivation of all three read it from here,
    so none of them can disagree about which vector wins. The browser has the same rule in one
    place (``web/lib/exposure.ts``). Every row has ``company_id``, ``name``, ``ticker`` and
    ``weight_bp``; only the filed rows carry ``asset_cat``, so a caller that needs the asset
    class reads ``holdings`` itself.
    """
    block = _exposure_block(document)
    if block:
        return block["holdings"]
    return document.get("holdings") or []


def exposure_view(document: dict[str, Any]) -> dict[str, Any]:
    """The document as a reader should see it when it has an ``exposure`` view (ADR-0032).

    Returns the **same object** when there is none, so every fund without a placed swap is
    untouched. Otherwise ``holdings``, ``coverage_pct``, ``metrics`` and the category and
    identification splits become the exposure view's, derived by the same helpers the build
    uses so they cannot disagree with it; the rows as filed stay in ``as_filed_holdings``. The
    browser does the same in ``web/lib/exposure.ts``, and the fund page generator calls this
    once at the top so every section of one page reads one vector.
    """
    block = _exposure_block(document)
    if not block:
        return document
    rows = [
        holding_row(
            company_id=row["company_id"],
            name=row["name"],
            ticker=row.get("ticker"),
            asset_cat="equity",
            weight_bp=int(row["weight_bp"]),
            identified=True,
        )
        for row in block["holdings"]
    ]
    return {
        **document,
        "as_filed_holdings": document.get("holdings"),
        "holdings": rows,
        "coverage_pct": shown_coverage_pct(document),
        "metrics": block["metrics"],
        **category_fields(rows),
        **identified_fields(rows),
        "warnings": [code for code in document.get("warnings") or [] if code != "cash_or_derivative"],
    }


def with_exposure(document: dict[str, Any], block: dict[str, Any] | None) -> dict[str, Any]:
    """A fund document carrying its ``exposure`` view (ADR-0032), or the document unchanged.

    Additive to schema 1 and **present only when a single-name equity swap was placed**, so a
    fund without one publishes the bytes it published before. Inserted positionally, before
    ``warnings``, because the key order is the contract's and is hashed; a ``None`` block is a
    no-op rather than a ``null`` key, which is what keeps "absence" the one meaning of "none".
    """
    if not block:
        return document
    published: dict[str, Any] = {}
    for key, value in document.items():
        if key == "warnings":
            published["exposure"] = block
        if key != "exposure":
            published[key] = value
    return published


def attach_fund_of_funds(
    document: dict[str, Any],
    *,
    holdings: list[dict[str, Any]],
    coverage_pct: float,
    metrics: dict[str, float | None],
    components: list[dict[str, Any]] | None = None,
    lookthrough: dict[str, Any] | None = None,
    warnings: list[str] | None = None,
) -> dict[str, Any]:
    """Rebuild a fund document with a flattened vector, or with its sleeves only.

    Rebuilt rather than mutated so the key order stays the contract's: ``canonical_bytes``
    hashes exactly what this returns, and a document whose keys moved because a dict was
    updated in place is a hash that changes for no reason.
    """
    rebuilt: dict[str, Any] = {
        "schema_version": document["schema_version"],
        "ticker": document["ticker"],
        "fund_id": document["fund_id"],
        "name": document["name"],
        "issuer": document["issuer"],
        "etf": document["etf"],
        "as_of": document["as_of"],
        "filed_at": document["filed_at"],
        "lag_days": document["lag_days"],
        "source": document["source"],
        "source_url": document["source_url"],
        "coverage_pct": coverage_pct,
        **category_fields(holdings),
        # Recomputed, never carried over: a flattened vector is a different list of
        # rows, so the old ratio would describe a vector this document no longer
        # publishes.
        **identified_fields(holdings),
        **security_matched_fields(holdings),
        "holdings": [published_row(row) for row in holdings],
        "metrics": metrics,
    }
    if components:
        rebuilt["components"] = components
    if lookthrough is not None:
        rebuilt["lookthrough"] = lookthrough
    # The exposure view is a property of the filing's own rows (ADR-0032), not of the
    # composition, so a flattened wrapper keeps the block it was built with.
    if document.get("exposure"):
        rebuilt["exposure"] = document["exposure"]
    rebuilt["warnings"] = warnings if warnings is not None else document["warnings"]
    return rebuilt
