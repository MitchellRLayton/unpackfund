"""Holdings → integer basis points, coverage, and the per-fund metrics.

Two rules from the contract drive everything here:

* **Weights are integer basis points, derived from ``valUSD / netAssets``** — the
  fund's own NAV denominator, never a renormalised one. Holdings can legitimately
  sum above 10,000 bp (derivatives and liabilities sit outside ``invstOrSec``);
  measured on 2026-10-28, four of four funds did (10,006–10,028 bp), so the
  artifact keeps the filed residual and the ledger shows it.
* **Rounding is deterministic.** Basis points are allocated by largest remainder
  with a name tie-break, so two runs on the same filing produce byte-identical
  artifacts. ``round()`` per row would not: its sum drifts by row count.

Nothing here rescales to 1.0, drops a row, or merges an unmapped holding into a
company. Unmapped weight stays unmapped and is counted.
"""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field

from . import classify, figi, gleif, identifiers
from .classify import CATEGORY_ORDER, Classification
from .companies import (
    MATCH_DISTINCTIVE,
    MATCH_WEAK,
    RUNG_FIGI,
    RUNG_NAME,
    RUNG_TICKER,
    RUNG_UNMAPPED,
    CompanyIndex,
    IdentityEvidence,
    IdentityTable,
)
from .nport import Holding

BP_PER_UNIT = 10_000
METRIC_CATEGORIES = classify.COMPANY_CATEGORIES
STALE_LAG_DAYS = 90
STALE_AGE_DAYS = 180
#: Asset categories eligible to resolve to an operating company (``company_id``).
#: Cash, derivatives, fund shares, and ``other`` positions must never be attributed
#: to an operating issuer (e.g. FLEX options resolving to CBOE, MMFs to BMO/JPM/GS,
#: or held ETFs to an asset manager's stock).
COMPANY_RESOLVABLE = frozenset({classify.EQUITY, classify.DEBT})
#: Asset categories the foreign-issuer namespace applies to. Equity only, and on
#: purpose: the 2026-10-30 measurement that sized this change was of *equity*
#: issuers (96.6% of the gap, 82.65% carrying an LEI), and a debt row is the
#: issuer's obligation rather than a share of it. Extending the namespace to debt
#: would move the site-wide coverage number by a reason nobody has measured, and a
#: weight that looks better for an unmeasured reason is the failure mode this
#: project keeps writing rules about.
ISSUER_CATEGORIES = frozenset({"equity"})


class WeightError(RuntimeError):
    """The filing is not usable as a weight vector."""


@dataclass
class FundHolding:
    company_id: str | None
    name: str
    ticker: str | None
    asset_cat: str
    weight_bp: int
    is_company_exposure: bool
    merged_rows: int = 0
    #: The row's own identifiers, kept for **fund edges only** and never published
    #: (CUSIP is licensed; ISIN/LEI never leave the pipeline). A fund position is
    #: resolved through these, not through its label — see ``fund_lookthrough``.
    lei: str | None = None
    isin: str | None = None
    #: The filing's own ``invCountry`` for this company, carried **only** so the
    #: release can decide a company's country by value across every fund that holds
    #: it (``company_countries``). It is never published on a holding row: a fund's
    #: row-level country is the fund's view, and the ledger needs the company's.
    country: str | None = None
    #: ``True`` when the security behind this row is **identified** even though no
    #: company was named for it: ``company_id`` says *which entity* the row is, and
    #: this says the row's own identifier resolves to a known security (a FIGI). The
    #: two together are the release's two coverage levels — attributed
    #: (``company_id``) and identified (this flag or ``company_id``) — and the flag is
    #: set from a filing row's own identifiers only, never inferred from a name.
    identified: bool = False
    #: The merged rows' ``valUSD`` and share ``balance`` for an **equity** row whose
    #: units are shares (``NS``). Two internal-only fields: the price implied by
    #: ``ΣvalUSD / Σbalance`` across the funds that hold a company is what turns a
    #: ``dei`` share count into a market cap (``sizes.py``). Never published — a
    #: holding row carries weight, not dollars, and the release's size table carries
    #: the aggregated cap.
    value_usd: float | None = None
    balance: float | None = None


def identified_row(
    company_id: str | None,
    holding: Holding,
    security_map: "identifiers.SecurityMap | None",
) -> bool:
    """The identification rule, in one place: a company **or** a FIGI identifies a row.

    ``company_id`` is the attribution answer — an entity the ladder proved. A row the
    ladder could not name is still identified when the security itself is known, which
    is what the OpenFIGI layer adds: one identifier (ISIN, CUSIP, or a FIGI already in
    the filing's ``other`` block) resolved to a FIGI means the *security* is named even
    though its issuer is not. Identification is therefore a superset of attribution,
    and the release publishes both so the gap between them is visible.

    With no ``security_map`` there is nothing to consult, so the rule collapses to
    attribution — that is the determinism control, and why a release built without the
    layer reproduces the numbers it published before this existed.
    """
    if company_id is not None:
        return True
    if security_map is None:
        return False
    return security_map.figi_of(holding.isin, holding.cusip, *holding.other_ids) is not None


def row_identified(row: FundHolding) -> bool:
    """The same rule applied to a **published** row, which carries its answer.

    The builder sets ``FundHolding.identified`` from ``identified_row``; anything that
    recomputes a coverage figure from a vector, an artifact, or a document must ask
    this function rather than re-reading the two fields, so the definition cannot
    drift from the number the release prints.
    """
    return row.company_id is not None or row.identified


#: One row reduced to what the category splits need: the class, the signed weight,
#: and whether the row counts as covered **for the metric the reduction is for**.
#: ``_rows`` reduces to attribution, ``_identified_rows`` to identification; the third
#: element means the same thing either way. Both the filed vector and the *composed*
#: one reduce to this shape, so the arithmetic exists once — a second implementation of
#: it is a number that can disagree with itself (``lookthrough-math-and-qa`` §7).
CategoryRow = tuple[str, int, bool]


def _rows(holdings: "list[FundHolding]") -> "list[CategoryRow]":
    """Reduce to the attribution predicate: a company was named for the row."""
    return [(row.asset_cat, row.weight_bp, bool(row.company_id)) for row in holdings]


def _identified_rows(holdings: "list[FundHolding]") -> "list[CategoryRow]":
    """Reduce to the identification predicate: a company *or* a security FIGI."""
    return [(row.asset_cat, row.weight_bp, row_identified(row)) for row in holdings]


def category_totals(rows: "Iterable[CategoryRow]") -> dict[str, int]:
    """Signed weight per class, all six keys, in publication order.

    Signed and not absolute, because this object's job is to account for the vector the
    reader sees: ``sum(categories.values()) == sum(holdings.weight_bp)`` is the gate, and
    a fund that is long 1,398 bp and short 688 bp of one sleeve must show the −688
    somewhere rather than hiding it in an absolute-value total.
    """
    totals = {name: 0 for name in CATEGORY_ORDER}
    for name, weight_bp, _mapped in rows:
        totals[name] = totals.get(name, 0) + weight_bp
    return {name: totals.get(name, 0) for name in CATEGORY_ORDER}


def category_coverage(rows: "Iterable[CategoryRow]") -> dict[str, float | None]:
    """Coverage inside each class: mapped weight over that class's gross weight.

    The headline ``coverage_pct`` blends populations with different ceilings — an equity
    row maps when its issuer is a listed company, a debt row only when the issuer is a
    *corporate* issuer, cash never — so a 30/70 balanced fund reads 49.5% while its
    equity sleeve is 99.7% mapped. This is the number that can be compared to another
    fund's: same class, same denominator. ``None`` when the class has no weight, because
    a percentage of nothing is not zero, it is undefined.
    """
    return _category_share(rows)


def category_identified(rows: "Iterable[CategoryRow]") -> dict[str, float | None]:
    """Identification inside each class: identified weight over its gross weight.

    The same arithmetic as ``category_coverage`` over the wider predicate — every class
    it can only raise, never lower, and only where a FIGI resolves a security the
    company ladder missed. Reported beside coverage rather than instead of it: a class
    at 100% coverage has nothing left to identify, so a row whose two numbers differ is
    a row the layer is worth something on.
    """
    return _category_share(rows)


def _category_share(rows: "Iterable[CategoryRow]") -> dict[str, float | None]:
    """Counted weight over gross weight, per class, all six keys in order.

    Gross on both sides (``abs(weight_bp)``, data-contract §2) so the ratio cannot
    exceed 100% and two funds of the same mix are comparable. ``None`` when the class
    has no weight, because a percentage of nothing is not zero, it is undefined.
    """
    gross: dict[str, int] = {}
    counted: dict[str, int] = {}
    for name, weight_bp, counts in rows:
        size = abs(weight_bp)
        gross[name] = gross.get(name, 0) + size
        if counts:
            counted[name] = counted.get(name, 0) + size
    answer: dict[str, float | None] = {}
    for name in CATEGORY_ORDER:
        total = gross.get(name, 0)
        answer[name] = round(100 * counted.get(name, 0) / total, 1) if total else None
    return answer


@dataclass(frozen=True)
class IdentifiedSplit:
    """Both halves of identification for one fund, measured on its published rows.

    ``bp``/``pct`` are the headline pair; ``cat_bp``/``by_cat`` are the per-class
    counterparts. ``bp`` is defined as the sum of ``cat_bp`` so the parts add up to the
    whole by construction — the validator re-derives the percentage from the artifact,
    and a whole that is measured separately from its parts is exactly where a
    rounding difference starts.
    """

    bp: int
    pct: float
    cat_bp: dict[str, int]
    by_cat: dict[str, float | None]


def identified_split(holdings: "list[FundHolding]") -> IdentifiedSplit:
    """Identified weight for a fund, absolute basis points and per class.

    Same denominator as ``WeightVector.coverage_pct`` — gross weight, ``abs``, so a
    fund with shorts cannot read above 100% — and the same one-decimal rounding, so the
    two levels are directly comparable on the page.
    """
    cat_bp = {name: 0 for name in CATEGORY_ORDER}
    for name, weight_bp, counts in _identified_rows(holdings):
        if counts:
            cat_bp[name] = cat_bp.get(name, 0) + abs(weight_bp)
    bp = sum(cat_bp.values())
    gross = sum(abs(row.weight_bp) for row in holdings)
    return IdentifiedSplit(
        bp=bp,
        pct=round(100 * bp / gross, 1) if gross > 0 else 0.0,
        cat_bp=cat_bp,
        by_cat=category_identified(_identified_rows(holdings)),
    )


@dataclass
class WeightVector:
    holdings: list[FundHolding] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    rung_counts: Counter[str] = field(default_factory=Counter)
    asset_cat_counts: Counter[str] = field(default_factory=Counter)
    total_bp: int = 0
    #: The *identified* level: gross ``abs`` weight whose security is named, whether by
    #: a company or by a FIGI (``identified_row``). Filled by ``build_vector`` alongside
    #: the rest of the vector; ``coverage_pct`` stays a property because it is a pure
    #: function of the holdings, while this pair is the answer the build computed and
    #: the release publishes verbatim.
    identified_bp: int = 0
    identified_pct: float = 0.0
    #: Identified gross weight per asset class, and the same as a share of that class's
    #: gross weight. All six keys of ``CATEGORY_ORDER``, in order; ``None`` where the
    #: class has no weight — the same contract as ``coverage_by_cat``.
    identified_cat_bp: dict[str, int] = field(default_factory=dict)
    identified_by_cat: dict[str, float | None] = field(default_factory=dict)

    @property
    def coverage_pct(self) -> float:
        """Share of the fund's *gross* weight that we can attribute to a company.

        Gross, not net: a fund that holds 100% long and 50% short has a net weight of
        50%, so dividing mapped weight by the net total reported 111.2% coverage for
        AUEIX and 102.6% for ASPCX — 25 funds whose coverage then vanished from the
        manifest's histogram, because no band covers a value above 100. Both sides
        of a short are real exposure, so both sides are counted and the ratio cannot
        exceed 100.
        """
        gross = sum(abs(row.weight_bp) for row in self.holdings)
        if gross <= 0:
            return 0.0
        mapped = sum(abs(row.weight_bp) for row in self.holdings if row.company_id)
        return round(100 * mapped / gross, 1)

    @property
    def categories(self) -> dict[str, int]:
        """Weight by asset class, in basis points (ADR-0016 §2)."""
        return category_totals(_rows(self.holdings))

    @property
    def coverage_by_cat(self) -> dict[str, float | None]:
        """Coverage measured *inside* each asset class (ADR-0016 §3)."""
        return category_coverage(_rows(self.holdings))


def _fraction(holding: Holding, net_assets: float | None) -> float | None:
    """Fraction of NAV for one row, from the filed value or the filed percent."""
    if holding.val_usd is not None and net_assets:
        return holding.val_usd / net_assets
    if holding.pct_val is not None:
        return holding.pct_val / 100
    return None


def allocate_bp(fractions: list[float]) -> list[int]:
    """Largest-remainder allocation of ``fractions`` to integer basis points.

    The total is ``round(Σ fractions × 10,000)``, so the vector keeps the filed
    residual instead of forcing it to 10,000. Ties break on the larger fraction,
    then on position — both deterministic.
    """
    scaled = [value * BP_PER_UNIT for value in fractions]
    floors = [math.floor(value) for value in scaled]
    target = round(sum(scaled))
    remainder = target - sum(floors)
    if remainder > 0:
        order = sorted(
            range(len(scaled)),
            key=lambda index: (-(scaled[index] - floors[index]), index),
        )
        for index in order[:remainder]:
            floors[index] += 1
    elif remainder < 0:
        order = sorted(
            range(len(scaled)),
            key=lambda index: ((scaled[index] - floors[index]), -index),
        )
        for index in order[: -remainder]:
            floors[index] -= 1
    return floors


def _publishable_ticker(value: str | None) -> str | None:
    """The as-filed symbol, unless the filer put a licensed identifier in that field.

    It happens: FXED's American Financial Group row files ``<ticker value="025932872"/>``,
    which is the row's CUSIP, not a symbol. The release refuses to publish a CUSIP at
    all (`identifiers.is_licensed` is the same predicate the validator uses), so the
    field is dropped rather than passed through — the row keeps its identity in
    ``company_id``, which is the thing the ledger sums on.
    """
    text = (value or "").strip().upper()
    if not text or identifiers.is_licensed(text):
        return None
    return text


def _label(as_filed: str | None, issuer_legal_name: str | None) -> str:
    """The name a row ships with.

    The filing's own label wins whenever it survives redaction: it is what the fund
    called the security, it is already published for that row today, and keeping it
    means the identity namespace changes a row's *id* and its *coverage*, not its
    name. GLEIF's legal name fills in only when the filing's label was unusable —
    a CUSIP where the name belongs, a Bloomberg string, nothing at all — so a row
    resolved through the LEI namespace still ships a name instead of
    ``UNNAMED_HOLDING``. ``artifact.holding_row`` redacts again; redaction is
    idempotent.
    """
    cleaned = identifiers.public_name(as_filed)
    if issuer_legal_name and cleaned == identifiers.UNNAMED_HOLDING:
        return issuer_legal_name
    return (as_filed or "unknown").strip()


def _stronger_identity(
    holding: Holding,
    index: CompanyIndex,
    identity: IdentityTable | None,
    issuers: "gleif.IssuerIndex | None",
    category: str,
) -> tuple[str | None, str, str | None, bool] | None:
    """The entity a row's own identifiers name, when its name is too weak to hold it.

    Returns ``(company_id, rung, issuer_label, is_issuer_row)``; ``(None,
    "unmapped", None, False)`` when the identifiers contradict *each other*; ``None``
    when they say nothing, in which case the weak name match keeps the row — there is
    nothing better on offer, and dropping a real holding is not an improvement.

    The LEI/ISIN namespace is asked first, because the filing's own identifier is
    evidence about *this row* while ``IdentityTable`` is agreement observed across
    other funds. A row carrying an LEI and an ISIN that GLEIF resolves to two
    different issuers is refused rather than guessed — the same rule
    ``IdentityTable.resolve`` applies to its own two keys.
    """
    if issuers is not None and category in ISSUER_CATEGORIES:
        lei = holding.lei.strip().upper() if holding.lei else None
        isin_lei = (
            issuers.isin_to_lei.get(holding.isin.strip().upper())
            if holding.isin
            else None
        )
        if lei and isin_lei and lei != isin_lei:
            return None, RUNG_UNMAPPED, None, False
        resolution = issuers.resolve(holding.lei, holding.isin)
        if resolution is not None:
            rung = resolution.rung
            company_id = resolution.company_id
            # Same bridge as the ordinary issuer rung: an entity that is also an SEC
            # registrant belongs in the ``c_`` namespace, or the ledger would list one
            # company twice and understate overlap.
            sec_id = _bridge_to_sec(index, resolution)
            if sec_id is not None:
                company_id = sec_id
                issuers.note_bridge(rung)
            return company_id, rung, resolution.name, True
    if identity is not None:
        table_id, table_rung = identity.resolve(holding.isin, holding.lei)
        if table_id is not None:
            return table_id, table_rung, None, False
    return None


def _foreign_symbol_collision(
    holding: Holding,
    rung: str,
    strength: str | None,
    index: CompanyIndex,
    company_id: str | None,
) -> bool:
    """Whether a ticker match is a local symbol that only *looks* like a US listing.

    N-PORT writes a bare symbol with no exchange, and the company index is EDGAR's US
    list. A foreign issuer's home-market code collides with a US symbol often enough
    that one shared name word is not proof: on release 2026-11-24.2 ``Next PLC``
    (``NXT``, GB) sat under Nextpower Inc, ``SM Investments`` (PH) under SM Energy,
    ``Bharat Electronics`` (``BHE``, IN) under Benchmark Electronics, ``Billerud AB``
    (``BILL``, SE) under Bill Holdings and ``Oesterreichische Post`` (``POST``, AT)
    under Post Holdings — and the Overlap lens printed a US fund and an international
    fund as sharing a company neither holds twice.

    So a ticker match that is only *distinctive* (a shared word or a prefix, not the
    same identity words) on a row whose filing places the issuer outside the US is
    treated like a weak one: the row's own LEI/ISIN decide when they name a different
    entity, and the ladder's answer is not taught to the identity table. A US row, an
    exact name, or a row whose identifiers agree or say nothing keeps its answer.
    """
    country = (holding.inv_country or "").strip().upper()
    if not country or country == "US":
        return False
    if rung == RUNG_TICKER and strength == MATCH_DISTINCTIVE:
        return True
    # ``NN Group N.V.`` (NL) is ``NN Inc`` once ``group`` is dropped from both names.
    return rung in (RUNG_TICKER, RUNG_NAME) and index.match_dropped_words(
        company_id, holding.name
    )


def _bridge_to_sec(index: CompanyIndex, resolution: "gleif.Resolution") -> str | None:
    """The SEC company a GLEIF entity bridges to, refusing a foreign look-alike.

    ``NN GROUP N.V.`` (NL) and ``NN INC`` share a normalized name only because ``group``
    is dropped; a non-US entity whose match leans on a dropped word stays in the issuer
    namespace.
    """
    sec_id = index.resolve_gleif_name(resolution.name)
    if sec_id is None:
        return None
    jurisdiction = (resolution.jurisdiction or "").split("-")[0].upper()
    if jurisdiction and jurisdiction != "US" and index.match_dropped_words(
        sec_id, resolution.name
    ):
        return None
    return sec_id


def _isin_key(value: str | None) -> str | None:
    """An ISIN as the identity tables key it: stripped, upper-case, or ``None``."""
    text = (value or "").strip().upper()
    return text or None


def build_vector(
    holdings: list[Holding],
    index: CompanyIndex,
    net_assets: float | None,
    *,
    lag_days: int | None,
    age_days: int | None = None,
    identity: IdentityTable | None = None,
    evidence: IdentityEvidence | None = None,
    issuers: "gleif.IssuerIndex | None" = None,
    fund_leis: "Mapping[str, str] | None" = None,
    security_map: "identifiers.SecurityMap | None" = None,
    share_map: "figi.ShareClassMap | None" = None,
) -> WeightVector:
    if not holdings:
        raise WeightError("filing reports no holdings")

    # 1. Classify and resolve every row, then merge to one line per company.
    groups: dict[tuple, dict] = {}
    rungs: Counter[str] = Counter()
    asset_cats: Counter[str] = Counter()

    for holding in holdings:
        fraction = _fraction(holding, net_assets)
        if fraction is None:
            continue
        classification = classify.classify(
            holding.asset_cat,
            holding.issuer_cat,
            holding.is_derivative,
            # ADR-0016 decision 1: a row whose LEI is a series we publish *is* a fund
            # position, whatever the filer labelled it. Vanguard files its Target
            # Retirement sleeves as EC/CORP, and trusting the label made 60 share
            # classes publish 99.5% "coverage" that was entirely other funds.
            published_fund=bool(fund_leis and holding.lei and holding.lei in fund_leis),
        )
        asset_cats[classification.category] += 1
        company_id: str | None = None
        rung = RUNG_UNMAPPED
        weak = False
        ladder_answer: tuple[str | None, str] = (None, RUNG_UNMAPPED)
        issuer_label: str | None = None
        issuer_row = False
        if classification.category in COMPANY_RESOLVABLE:
            company_id, rung = index.resolve(holding.ticker, holding.name)
            # How much the filing's name is worth. The ticker rung is the one rung that can
            # be confidently wrong, and a *weak* corroboration — initials, a short stem, a
            # shared generic word, no name at all — cannot hold the row against the
            # identifiers it carries (see the Danieli→DANA case in ``companies.names_agree``).
            strength = index.corroboration(company_id, rung, holding.name)
            weak = strength == MATCH_WEAK or _foreign_symbol_collision(
                holding, rung, strength, index, company_id
            )
            ladder_answer = (company_id, rung)
            if weak:
                # The row's own identifiers decide; when they say nothing the ladder's
                # weak answer stands, because nothing better is on offer.
                stronger = _stronger_identity(
                    holding, index, identity, issuers, classification.category
                )
                if stronger is not None:
                    strong_id, strong_rung, strong_label, strong_is_issuer = stronger
                    # An identifier that agrees with the ladder changes nothing: the rung
                    # and the name the ladder produced stay exactly as they were.
                    if strong_id != company_id:
                        company_id, rung = strong_id, strong_rung
                        issuer_label, issuer_row = strong_label, strong_is_issuer
                        weak = False
            else:
                # The ladder found nothing: the corroborated identity table first, then
                # the GLEIF issuer namespace.
                if company_id is None and identity is not None:
                    company_id, rung = identity.resolve(holding.isin, holding.lei)
                if (
                    company_id is None
                    and issuers is not None
                    and classification.category in ISSUER_CATEGORIES
                ):
                    resolution = issuers.resolve(holding.lei, holding.isin)
                    if resolution is not None:
                        company_id, rung = resolution.company_id, resolution.rung
                        issuer_label = resolution.name
                        issuer_row = True
                        # The LEI names a legal entity; when that entity is also an SEC
                        # registrant, the row belongs in the CIK namespace. Otherwise the
                        # same company would sit under two ids — ``c_`` in the funds
                        # whose filing spells the EDGAR name, ``l_`` in the funds whose
                        # filing uses the new brand — and the ledger, which merges on
                        # company_id, would stop merging it and understate overlap.
                        # Measured 2026-10-30: 22,775 rows (GE Aerospace, ExxonMobil
                        # Holdings, IBM). The test is the ladder's own exact, single-
                        # candidate name rule applied to GLEIF's *registered* name, not
                        # a fuzzy match: the evidence for the id is still the LEI.
                        sec_id = _bridge_to_sec(index, resolution)
                        if sec_id is not None:
                            company_id = sec_id
                            issuers.note_bridge(rung)
                # The two rungs below run only for a row **every rung above declined**, so a row that
                # maps today keeps exactly the company it has (H-CV1), and neither writes to the
                # evidence table (H-CV4: ``evidence.observe`` is gated on ``ladder_answer``).
                #
                # R3x — this row's ISIN already resolved to exactly one company on another row's own
                # filed LEI. An exact identifier join, not a name match: the other fund's filing carried
                # the LEI this one lacks. The company keeps its real identity (``c_``/``l_``).
                if (
                    company_id is None
                    and identity is not None
                    and classification.category == classify.EQUITY
                ):
                    company_id, rung = identity.resolve_direct(_isin_key(holding.isin))
                # R7 — OpenFIGI names the ISIN as an equity share line (``figi.ShareClassMap``): the row
                # gets an ``f_`` id, which merges across funds by the same ISIN and counts toward
                # coverage with its share disclosed (``security_matched_pct``). Longs only. The ISIN decides when
                # OpenFIGI names it; a row with no ISIN falls back to its SEDOL (an internal key, never shown).
                if (
                    company_id is None
                    and share_map is not None
                    and classification.category == classify.EQUITY
                    and fraction > 0
                    and (holding.balance or 0) > 0
                ):
                    security = share_map.security_for_row(holding.isin, holding.sedols)
                    if security is not None:
                        company_id, rung = security, RUNG_FIGI
                        # Its filed ticker is a *local* listing code, the same misreading the issuer
                        # namespace already refuses to print beside a name.
                        issuer_row = True
        rungs[rung] += 1
        # Observed only for the ladder's own, well-corroborated answer: the table may
        # never learn from its own inferences, and a weak match repeated across two
        # funds must not become "corroborated" agreement that then spreads.
        if (
            evidence is not None
            and company_id is not None
            and not weak
            and (company_id, rung) == ladder_answer
        ):
            evidence.observe(holding.isin, holding.lei, company_id)
        # R3x's own evidence: a row that resolved through its **own filed LEI** (the direct rung,
        # not the ISIN-inferred one) teaches its ISIN to the other funds that hold it without one.
        if (
            evidence is not None
            and company_id is not None
            and not weak
            and rung == gleif.RUNG_LEI
        ):
            evidence.observe_direct(_isin_key(holding.isin), company_id)

        # Unmapped rows merge on identity of their own, so a fund with 500 distinct
        # unknown issuers does not collapse into one line called "unmapped".
        #
        # A **fund edge** merges on its identifier rather than its label: filers
        # write the registrant in ``<name>`` ("ISHARES TRUST") and the series in
        # ``<title>``, so a name-keyed row merges every distinct series of one trust
        # into a single line. That both loses the per-sleeve weights the look-through
        # budget is made of and discards the LEIs that would resolve them.
        fund_key: str | None = None
        if classification.category == classify.FUND:
            fund_key = (
                (holding.lei or "").strip().upper()
                or (holding.isin or "").strip().upper()
                or (holding.name or "unknown").strip().upper()
            )
        key = (
            company_id
            if company_id
            else (
                ("fund", fund_key)
                if fund_key
                else (
                    "unmapped",
                    (holding.name or "unknown").strip().upper(),
                    classification.category,
                )
            )
        )
        # Asked per filing row, before the merge: the identifiers that answer it live on
        # the row, and a merged group keeps the answer of the row that speaks for it.
        # For a company group the flag is redundant (``company_id`` already identifies
        # it); it is the unmapped rows, merged by name, where it carries information.
        identified = identified_row(company_id, holding, security_map)
        group = groups.get(key)
        if group is None:
            group = {
                "company_id": company_id,
                "name": _label(holding.name, issuer_label),
                # A foreign issuer's as-filed symbol is its *local* listing code
                # (``PRU`` is Perseus Mining on the ASX, and Prudential in New
                # York). Publishing it beside a GLEIF legal name would invite
                # exactly the misreading this namespace exists to prevent, and the
                # row's identity is the LEI, not a symbol — so an issuer-namespace
                # row carries no ticker.
                "ticker": (
                    None if issuer_row else _publishable_ticker(holding.ticker)
                )
                or index.symbol(company_id),
                "category": classification.category,
                "is_company_exposure": classification.is_company_exposure,
                "fraction": 0.0,
                "rows": 0,
                "largest": 0.0,
                "lei": (holding.lei or "").strip().upper() or None,
                "isin": (holding.isin or "").strip().upper() or None,
                "country": None,
                "value": 0.0,
                "balance": 0.0,
                "identified": identified,
            }
            groups[key] = group
        group["fraction"] += fraction
        group["rows"] += 1
        # The size lane's input: a share count is only comparable to a price when the
        # row is equity and the balance is a number of shares. Principal amounts,
        # contracts and fund positions are skipped here, not converted.
        if classification.category == "equity" and (
            (holding.units or "").strip().upper() == "NS"
        ):
            value = holding.val_usd
            if value is None and net_assets:
                value = fraction * net_assets
            if (
                value is not None
                and value > 0
                and holding.balance is not None
                and holding.balance > 0
            ):
                group["value"] += value
                group["balance"] += holding.balance
        if abs(fraction) > group["largest"]:
            group["largest"] = abs(fraction)
            group["category"] = classification.category
            group["is_company_exposure"] = classification.is_company_exposure
            if holding.ticker and not issuer_row:
                group["ticker"] = _publishable_ticker(holding.ticker) or group["ticker"]
            if holding.lei:
                group["lei"] = holding.lei.strip().upper()
            if holding.isin:
                group["isin"] = holding.isin.strip().upper()
            # Same rule as the label and the identifier: the largest row speaks for
            # the merged company, so two runs on the same filing cannot disagree.
            group["country"] = (holding.inv_country or "").strip().upper() or group["country"]
            group["identified"] = identified

    # Allocate in fraction order (largest remainder depends on it), then sort the
    # published rows by weight so two runs cannot differ in layout.
    ordered = sorted(
        groups.values(), key=lambda row: (-row["fraction"], row["name"].upper())
    )
    bp = allocate_bp([row["fraction"] for row in ordered])

    vector = WeightVector(rung_counts=rungs, asset_cat_counts=asset_cats)
    for row, weight in zip(ordered, bp):
        vector.holdings.append(
            FundHolding(
                company_id=row["company_id"],
                name=row["name"],
                ticker=row["ticker"],
                asset_cat=row["category"],
                weight_bp=weight,
                is_company_exposure=row["is_company_exposure"],
                merged_rows=row["rows"],
                lei=row.get("lei") if row["category"] == classify.FUND else None,
                isin=row.get("isin") if row["category"] == classify.FUND else None,
                country=row.get("country"),
                identified=row["identified"],
                value_usd=row["value"] or None,
                balance=row["balance"] or None,
            )
        )
    # Sorted by the *published* name: redaction can give two rows the same name,
    # and the validator re-derives this order from the artifact.
    vector.holdings.sort(
        key=lambda row: (-row.weight_bp, identifiers.public_name(row.name).upper())
    )
    vector.total_bp = sum(row.weight_bp for row in vector.holdings)

    # 1b. The identified level, from the rows the release will publish — not from the
    # filing rows, because the merge, the largest-remainder allocation and the
    # published name are what the validator later re-derives the number from. Without
    # a security map every row's answer is attribution, so the two levels coincide and
    # the release reproduces the numbers it published before identification existed.
    split = identified_split(vector.holdings)
    vector.identified_bp = split.bp
    vector.identified_pct = split.pct
    vector.identified_cat_bp = split.cat_bp
    vector.identified_by_cat = split.by_cat

    # 2. Warnings: each one describes data the UI must label.
    warnings = set()
    if vector.coverage_pct < 70:
        warnings.add("partial_coverage")
    if any(row.weight_bp > 0 and row.company_id is None for row in vector.holdings):
        warnings.add("unmapped_holding")
    if vector.asset_cat_counts.get("cash") or vector.asset_cat_counts.get("derivative"):
        warnings.add("cash_or_derivative")
    if any(row.weight_bp < 0 for row in vector.holdings):
        warnings.add("negative_weight")
    if any(row.merged_rows > 1 and row.company_id for row in vector.holdings):
        warnings.add("duplicate_company")
    if any(row.asset_cat == "fund" for row in vector.holdings):
        warnings.add("fund_of_funds")
    if (lag_days is not None and lag_days > STALE_LAG_DAYS) or (
        age_days is not None and age_days > STALE_AGE_DAYS
    ):
        warnings.add("stale_filing")
    vector.warnings = sorted(warnings)
    return vector


def metrics(holdings: list[FundHolding]) -> dict[str, float | None]:
    """HHI, effective N and top-10 of one fund, from ``weight_bp`` alone.

    Population: company exposures with a positive weight. Cash and derivatives are
    not company weight, and a short would reward concentration if included.
    Denominator: NAV, as filed — no renormalisation, so a 91%-covered fund's HHI
    is computed over the whole fund and coverage is reported separately.
    """
    weights = sorted(
        (
            row.weight_bp / BP_PER_UNIT
            for row in holdings
            if row.is_company_exposure and row.company_id and row.weight_bp > 0
        ),
        reverse=True,
    )
    if not weights:
        return {"hhi": None, "hhi_pct2": None, "effective_n": None, "top10_pct": None}
    hhi = sum(weight * weight for weight in weights)
    return {
        "hhi": hhi,
        "hhi_pct2": round(hhi * 10_000, 4),
        "effective_n": round(1 / hhi, 6),
        "top10_pct": round(sum(weights[:10]) * 100, 4),
    }
