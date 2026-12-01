"""Single-name equity swaps as exposure — the ``exposure`` view of a fund (ADR-0032).

A fund can own a company two ways: the shares, or a total return swap that pays the shares'
return. N-PORT reports the second as a derivative row whose ``valUSD`` is the contract's
**unrealised gain or loss**, not the size of the position, so the filed vector understates
a swap-built fund's exposure to each name several times over (Roundhill MAGS, period
2026-06-30: Tesla 3.45% filed, 14.47% exposed).

This module builds the second view and **never touches the first**. The filed vector stays
exactly as filed; ``exposure`` is a derived block that is present only when at least one swap
was placed, so a fund without a placeable swap publishes a byte-identical document.

The rule, in one paragraph. A row is a *single-name equity swap* when it is a ``SWP`` whose
reference is one named issuer, its notional is a positive USD amount, the fund's side of the
contract is stated by which leg carries the non-rate return, and the identity ladder
(``weights.build_vector``, unchanged) resolves the reference to an operating company as an
equity. Its contribution is ``± notional / basis`` — **never** ``valUSD``, whose sign says
nothing about direction. ``basis`` is the same denominator as the filed weights. Anything
that fails any test is **left exactly where it is** and counted, never guessed.

What is not here, on purpose: index and basket swaps, futures, options (delta), forwards, and
rate, credit and currency swaps. Each needs its own measurement and its own ADR.
"""

from __future__ import annotations

import dataclasses
from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass, field

from . import classify, gleif, identifiers
from .companies import RUNG_NAME, CompanyIndex, IdentityTable
from .nport import Holding
from . import weights
from .weights import BP_PER_UNIT, FundHolding, WeightVector

METHOD = "single_name_swap_v1"

#: Gross placed notional above this multiple of the basis withholds the whole view. A real
#: 3x single-stock ETF sits near 3.0; a notional filed in the wrong unit sits near 100 or
#: 0.01. The band is a unit-error guard, not a leverage opinion — raising it admits a fund
#: the filing cannot explain, which is what ADR-0032 forbids.
MAX_GROSS_NOTIONAL_MULTIPLE = 5.0

#: What a fund must look like for the view to say anything true about it (cache pass over
#: 1,204 filings with a swap, 2026-11-30). The view replaces the fund's vector with its company
#: rows, so it is withheld unless swaps carry a real part of the fund **and** the company
#: exposure accounts for about the whole of net assets:
#:
#: * ``MIN_SWAP_GROSS_BP`` — sized single-name swaps (placed or not) must come to at least half of
#:   net assets. Vanguard Total Stock Market carries ~10 bp of swaps; replacing its vector would
#:   change nothing true and put the benchmark proxy on a derived path.
#: * ``BAND_BP`` — company exposure plus the unplaced sized notional must be 90%-105% of net
#:   assets. Over it is a leveraged fund (202 of 297 series that would otherwise publish are 2x
#:   single-stock ETFs, shown at ~200% and breaking every weight that sums to one), under it is a
#:   bond or long/short fund whose cash and bonds the view would drop. Both need a design of
#:   their own and keep their filed vector until they have one.
MIN_SWAP_GROSS_BP = 5_000
BAND_BP = (9_000, 10_500)
#: A fund whose company exposure plus unplaced sized notional is above ``BAND_BP[1]`` is
#: leveraged. It is shown **per dollar invested** (operator, 2026-11-30): every row is divided by
#: the fund's leverage so a 2x Apple fund reads as 100% Apple, with the leverage stated. Above
#: ``MAX_LEVERAGE_BP`` (5x) nothing is published.
MAX_LEVERAGE_BP = 50_000
BASIS_NAV = "nav"
BASIS_INVESTED = "invested"

#: Registered-fund positions above this share of NAV withhold the view. The view treats a fund
#: position as the swaps' collateral (a cash-management ETF, as in MAGS at 6.8%) and does not
#: look through it; a swap fund whose sleeves are a real part of the portfolio would lose
#: their companies, so it keeps its filed vector until the sleeves can be flattened too.
MAX_FUND_POSITION_BP = 1_000

#: Asset classes a row with no company is *collateral or cash* in, rather than an unmapped
#: position: Treasury bills and other debt that names no corporate issuer, money-market and
#: other registered-fund positions, and cash. They are the swaps' margin, and a fund page
#: shows them as one labelled line (ADR-0032 decision 5).
COLLATERAL_CATEGORIES = frozenset({classify.CASH, classify.DEBT, classify.FUND})

# Reasons a single-name swap is left unplaced. Stable strings: they are counted in the
# build summary and a test names each one.
NO_NOTIONAL = "no_notional"
NON_USD = "non_usd_notional"
LEG_UNKNOWN = "leg_unknown"
NO_REFERENCE = "no_reference"
LADDER_REFUSED = "ladder_refused"


@dataclass
class ExposureRow:
    company_id: str
    name: str
    ticker: str | None
    weight_bp: int
    direct_bp: int
    swap_bp: int


@dataclass
class Result:
    """What the rule did to one fund. ``block`` is ``None`` unless something was placed."""

    placed: int = 0
    unplaced: int = 0
    reasons: Counter[str] = field(default_factory=Counter)
    withheld: str | None = None
    block: dict | None = None


def candidate(holding: Holding) -> bool:
    """A swap that names exactly one issuer: the only shape this rule is about."""
    return (
        holding.deriv_cat == "SWP"
        and holding.swap_ref is not None
        and holding.swap_ref.kind == "single"
    )


def _synthetic(holding: Holding) -> Holding | None:
    """The equity position the swap stands for, signed by the fund's side, or ``None``.

    ``None`` carries the reason in ``reject``; callers use ``_reject_reason`` to count it.
    """
    if _reject_reason(holding) is not None:
        return None
    ref = holding.swap_ref
    assert ref is not None and holding.notional_usd is not None
    sign = 1.0 if holding.swap_leg == "receive" else -1.0
    return dataclasses.replace(
        holding,
        name=ref.name or ref.title or "unknown",
        title=ref.title,
        ticker=ref.ticker,
        isin=ref.isin,
        cusip=ref.cusip,
        lei=None,
        balance=None,
        units=None,
        cur_cd="USD",
        val_usd=sign * holding.notional_usd,
        pct_val=None,
        asset_cat="EC",
        issuer_cat="CORP",
        payoff_profile=None,
        is_derivative=False,
        other_ids=(),
        sedols=(),
        deriv_cat=None,
        notional_usd=None,
        notional_cur=None,
        unrealized_usd=None,
        swap_ref=None,
        swap_leg=None,
    )


def _reject_reason(holding: Holding) -> str | None:
    ref = holding.swap_ref
    if ref is None or holding.notional_usd is None or holding.notional_usd <= 0:
        return NO_NOTIONAL
    # ``notionalAmt`` is in the swap's own currency; valUSD is not. A non-USD notional
    # divided by a USD basis is a unit error, so it is refused rather than converted.
    if (holding.notional_cur or "").strip().upper() != "USD":
        return NON_USD
    if holding.swap_leg not in ("receive", "pay"):
        return LEG_UNKNOWN
    if not (ref.name or ref.title or ref.ticker or ref.isin):
        return NO_REFERENCE
    return None


def build(
    holdings: list[Holding],
    filed: WeightVector,
    index: CompanyIndex,
    basis: float | None,
    *,
    lag_days: int | None,
    identity: IdentityTable | None = None,
    issuers: "gleif.IssuerIndex | None" = None,
    fund_leis: "Mapping[str, str] | None" = None,
    security_map: "identifiers.SecurityMap | None" = None,
    share_map=None,
) -> Result:
    """The exposure view of one fund, from its filed rows (``holdings``) and filed vector.

    ``holdings`` are the rows the filed vector was built from, so the two views share one
    denominator. The identity ladder is **read, never taught**: ``evidence`` is not passed,
    so a swap's reference cannot seed the identity table.
    """
    result = Result()
    candidates = [row for row in holdings if candidate(row)]
    if not candidates or not basis or basis <= 0:
        return result

    ladder = dict(
        identity=identity,
        issuers=issuers,
        fund_leis=fund_leis,
        security_map=security_map,
        share_map=share_map,
    )
    resolved: dict[tuple, str | None] = {}

    def company_of(synthetic: Holding) -> str | None:
        key = (synthetic.ticker, synthetic.name, synthetic.isin)
        if key not in resolved:
            single = weights.build_vector(
                [synthetic], index, basis, lag_days=lag_days, **ladder
            )
            row = single.holdings[0]
            # A swap reference must be corroborated by an identifier, never by its name alone:
            # an index swap is filed with the index's own name ("NASDAQ", ticker NDX) and a
            # name-only match would place the NASDAQ-100 on Nasdaq, Inc.
            rung = next(iter(single.rung_counts), None)
            resolved[key] = (
                row.company_id
                if row.company_id and row.asset_cat == classify.EQUITY and rung != RUNG_NAME
                else None
            )
        return resolved[key]

    replaced: dict[int, Holding] = {}
    signed: Counter[str] = Counter()
    gross_notional = 0.0
    net_notional = 0.0
    unplaced_notional = 0.0
    for row in candidates:
        reason = _reject_reason(row)
        synthetic = None if reason else _synthetic(row)
        if synthetic is not None and company_of(synthetic) is None:
            reason, synthetic = LADDER_REFUSED, None
        if synthetic is None:
            result.unplaced += 1
            result.reasons[reason or NO_NOTIONAL] += 1
            # A swap we could size but not name is stock exposure we cannot attribute. It stays
            # out of the company rows, and it goes into the coverage denominator: leaving it out
            # would report a fund as fully covered while three of its seven contracts count
            # nowhere (China MAGS, 2026-06-30: 4 of 7 placed). Only a USD notional can be sized.
            if reason in (LADDER_REFUSED, LEG_UNKNOWN, NO_REFERENCE):
                unplaced_notional += row.notional_usd or 0.0
            continue
        company = company_of(synthetic)
        assert company is not None and synthetic.val_usd is not None
        replaced[id(row)] = synthetic
        signed[company] += synthetic.val_usd
        gross_notional += abs(synthetic.val_usd)
        net_notional += synthetic.val_usd
        result.placed += 1

    if not result.placed:
        return result
    if gross_notional > MAX_GROSS_NOTIONAL_MULTIPLE * basis:
        result.withheld = "gross_notional_over_band"
        return result
    if (gross_notional + unplaced_notional) < MIN_SWAP_GROSS_BP / BP_PER_UNIT * basis:
        result.withheld = "swaps_immaterial"
        return result

    fund_bp = sum(abs(row.weight_bp) for row in filed.holdings if row.asset_cat == classify.FUND)
    if fund_bp > MAX_FUND_POSITION_BP:
        result.withheld = "fund_positions_over_band"
        return result

    rebuilt = [replaced.get(id(row), row) for row in holdings]
    vector = weights.build_vector(
        rebuilt, index, basis, lag_days=lag_days, **ladder
    )

    swap_bp = {
        company: round(amount / basis * BP_PER_UNIT) for company, amount in signed.items()
    }
    rows: list[ExposureRow] = []
    collateral_bp = 0
    unattributed_bp = 0
    for held in vector.holdings:
        if held.company_id:
            swap = swap_bp.get(held.company_id, 0)
            rows.append(
                ExposureRow(
                    company_id=held.company_id,
                    name=held.name,
                    ticker=held.ticker,
                    weight_bp=held.weight_bp,
                    direct_bp=held.weight_bp - swap,
                    swap_bp=swap,
                )
            )
        elif held.asset_cat in COLLATERAL_CATEGORIES:
            collateral_bp += held.weight_bp
        else:
            unattributed_bp += held.weight_bp

    rows.sort(key=lambda r: (-r.weight_bp, identifiers.public_name(r.name).upper()))
    attributed = sum(abs(r.weight_bp) for r in rows)
    unplaced_bp = round(unplaced_notional / basis * BP_PER_UNIT)
    if any(r.weight_bp < 0 for r in rows):
        result.withheld = "negative_exposure"
        return result
    explained_bp = attributed + unplaced_bp
    if explained_bp > MAX_LEVERAGE_BP:
        result.withheld = "exposure_over_band"
        return result
    if explained_bp < BAND_BP[0]:
        result.withheld = "exposure_under_band"
        return result
    # Coverage is a ratio, so it is measured on the NAV-basis numbers and is the same after any
    # rescaling below.
    book = attributed + abs(unattributed_bp) + unplaced_bp
    coverage_pct = round(100 * attributed / book, 1) if book > 0 else 0.0

    # Per dollar invested: a leveraged fund's rows are divided by its leverage, so they sum to
    # about 10,000 bp whatever the multiple. Direct and swap parts are scaled separately and
    # ``weight_bp`` is their sum, so every row still reconciles exactly.
    leverage = round(explained_bp / BP_PER_UNIT, 4)
    basis_name = BASIS_NAV
    if explained_bp > BAND_BP[1]:
        scale = BP_PER_UNIT / explained_bp
        basis_name = BASIS_INVESTED
        rows = [
            ExposureRow(
                company_id=r.company_id,
                name=r.name,
                ticker=r.ticker,
                weight_bp=round(r.direct_bp * scale) + round(r.swap_bp * scale),
                direct_bp=round(r.direct_bp * scale),
                swap_bp=round(r.swap_bp * scale),
            )
            for r in rows
        ]
        rows.sort(key=lambda r: (-r.weight_bp, identifiers.public_name(r.name).upper()))
    published = [
        FundHolding(
            company_id=r.company_id,
            name=r.name,
            ticker=r.ticker,
            asset_cat=classify.EQUITY,
            weight_bp=r.weight_bp,
            is_company_exposure=True,
        )
        for r in rows
    ]
    result.block = {
        "method": METHOD,
        # ``nav``: rows are shares of net assets. ``invested``: the fund is leveraged and every
        # row is divided by ``leverage``, so rows are shares of a dollar invested (ADR-0033).
        "basis": basis_name,
        # Company exposure plus unplaced sized notional, as a multiple of net assets.
        "leverage": leverage,
        "swap_rows_placed": result.placed,
        "swap_rows_unplaced": result.unplaced,
        "notional_placed_bp": round(net_notional / basis * BP_PER_UNIT),
        # Gross (absolute) notional of the placed swaps. The net above lets a long and a short on
        # one company cancel; the materiality test and the validator need the gross.
        "gross_notional_bp": round(gross_notional / basis * BP_PER_UNIT),
        "collateral_bp": collateral_bp,
        "unattributed_bp": unattributed_bp,
        # Gross notional of swaps that name one company but could not be placed (the ladder
        # refused the reference, or the leg was not stated). Not in ``holdings``; counted in
        # ``coverage_pct`` so the view never claims more than it explains.
        "unplaced_notional_bp": unplaced_bp,
        "coverage_pct": coverage_pct,
        "metrics": weights.metrics(published),
        "holdings": [
            {
                "company_id": r.company_id,
                "name": identifiers.public_name(r.name),
                "ticker": r.ticker if r.ticker and not identifiers.is_licensed(r.ticker) else None,
                "weight_bp": r.weight_bp,
                "direct_bp": r.direct_bp,
                "swap_bp": r.swap_bp,
            }
            for r in rows
        ],
    }
    return result
