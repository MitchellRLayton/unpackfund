"""A swap fund's page must not call its computed rows the rows the fund filed (T-0069).

The exposure view (ADR-0032) adds a fund's shares and total return swaps up by company, and for a
leveraged fund divides every weight by the leverage (ADR-0033). The words around those rows have to
say that. Every page without the view keeps the words it had.

The exposure blocks here are written by hand, so the row count, the basis and the coverage of each
case are visible beside the sentence it expects.
"""

from __future__ import annotations

import copy
import html as html_module

import pytest

from pipeline import artifact, fixtures, fund_pages

#: Sentences that are true of a filed vector and false of an exposure view.
AS_FILED_CLAIMS = (
    "every position it filed",
    "at the weight it filed",
    "this fund filed",
    "by the weight the fund filed",
    "Weights are the fund's own",
    "at the fund's own weights",
    "weight this fund's filing places",
    "every position here is filed by the fund",
    "every company the fund holds",
    "Cash and derivatives are outside the bar",
    "Holdings as of",
)

TWO_COMPANIES = (("c_0000789019", "Microsoft Corp", 6000), ("c_0000320193", "Apple Inc", 4005))
ONE_COMPANY = (("c_0000320193", "Apple Inc", 10_000),)
THIRTY_COMPANIES = tuple((f"c_{n:010d}", f"Company {n:02d}", 333) for n in range(1, 31))


def _swap_document(companies=TWO_COMPANIES, *, basis="nav", leverage=1.0005, coverage=100.0) -> dict:
    rows = [
        {
            "company_id": company_id,
            "name": name,
            "ticker": None,
            "weight_bp": weight,
            "direct_bp": weight // 4,
            "swap_bp": weight - weight // 4,
        }
        for company_id, name, weight in companies
    ]
    block = {
        "method": "single_name_swap_v1",
        "basis": basis,
        "leverage": leverage,
        "swap_rows_placed": len(rows),
        "swap_rows_unplaced": 0,
        "collateral_bp": 5000,
        "coverage_pct": coverage,
        "metrics": {"hhi": 0.52, "hhi_pct2": 5200.0, "effective_n": 1.9, "top10_pct": 100.0},
        "holdings": rows,
    }
    return artifact.with_exposure(fixtures.sample_document(), block)


def _render(document: dict) -> str:
    countries = {
        row["company_id"]: "US" for row in artifact.company_rows(document) if row.get("company_id")
    }
    page = fund_pages.render_page(document, issuer_funds=[], countries=countries)
    return " ".join(html_module.unescape(page).split())


@pytest.mark.parametrize(
    "document",
    [
        _swap_document(),
        _swap_document(ONE_COMPANY, basis="invested", leverage=2.0),
        _swap_document(THIRTY_COMPANIES),
        _swap_document(coverage=40.0),
    ],
    ids=["nav", "leveraged", "more-than-shown", "metrics-withheld"],
)
def test_a_swap_fund_page_makes_no_as_filed_claim(document):
    page = _render(document)
    assert [claim for claim in AS_FILED_CLAIMS if claim in page] == []


def test_a_swap_fund_page_says_what_its_rows_are():
    document = _swap_document()
    page = _render(document)

    assert (
        "The companies this fund is exposed to, worked out from its own quarterly filing with the "
        "SEC — total return swaps are counted toward the companies they reference."
    ) in page
    assert (
        "TEST has exposure to <strong>2 companies</strong>; the largest is "
        "<strong>Microsoft Corp</strong> at <strong>60.00%</strong> of the fund."
    ) in page
    assert (
        "Every one of the 2 companies counted here, by weight. A weight is the fund's shares and "
        "swaps in that company added together, as a share of the fund, not of any portfolio."
    ) in page
    assert (
        f"Company exposure of {document['name']}, as of {document['as_of']}, worked out from the "
        "fund's filing with total return swaps counted by company. Weights are not rescaled, so "
        "they may not add to exactly 100%."
    ) in page
    assert "Share of the company weight placed in a market, by tier." in page
    assert "Treasury bills and cash are outside the bar." in page
    assert "every company counted here, at the same weights, next to anything else you own." in page
    assert (
        "): exposure to 2 companies, 100.0% of the fund's weight mapped. Total return swaps "
        f"counted by company, as of {document['as_of']}, filed {document['filed_at']}, from the "
        "fund's own SEC Form N-PORT."
    ) in page
    assert "per dollar invested" not in page


def test_a_leveraged_swap_fund_page_states_its_weights_per_dollar_invested():
    page = _render(_swap_document(ONE_COMPANY, basis="invested", leverage=2.0))

    assert (
        "TEST has exposure to <strong>1 company</strong>; the largest is "
        "<strong>Apple Inc</strong> at <strong>100.00%</strong> per dollar invested."
    ) in page
    assert (
        "The one company counted here. A weight is the fund's shares and swaps in that company "
        "added together, per dollar invested, not a share of any portfolio."
    ) in page
    assert (
        "Weights are per dollar invested: exposure divided by the fund's leverage of 2.00 times."
    ) in page
    assert "Weights are not rescaled" not in page


def test_a_long_swap_fund_page_says_how_many_companies_the_table_shows():
    page = _render(_swap_document(THIRTY_COMPANIES))
    assert "The 25 largest of 30 companies counted here, by weight." in page


def test_withheld_concentration_on_a_swap_fund_page_does_not_call_the_rows_filed():
    page = _render(_swap_document(coverage=40.0))
    assert "Concentration figures are withheld." in page
    assert "The gap is ours, not the fund's, and it is counted in the coverage meter below." in page


@pytest.mark.parametrize("coverage", [None, 40.0], ids=["as-built", "metrics-withheld"])
def test_a_page_without_an_exposure_view_keeps_its_words(coverage):
    """A guard, so it holds before the swap-page wording too: only those pages were rewritten."""
    document = copy.deepcopy(fixtures.sample_document())
    if coverage is not None:
        document["coverage_pct"] = coverage
    page = _render(document)

    assert (
        "What this fund owns, according to its own quarterly filing with the SEC — every position "
        "it filed, at the weight it filed."
    ) in page
    assert (
        " this fund filed, by weight. A weight is this company's share of the fund, not of any "
        "portfolio."
    ) in page
    assert (
        f"Holdings of {document['name']}, as of {document['as_of']}, by the weight the fund filed. "
        "Weights are the fund's own and are not rescaled, so they may not add to exactly 100%."
    ) in page
    assert "Share of the weight this fund's filing places in a market, by tier." in page
    assert "Cash and derivatives are outside the bar." in page
    assert (
        "every company the fund holds, at the fund's own weights, next to anything else you own."
    ) in page
    assert (
        f"Holdings as of {document['as_of']}, filed {document['filed_at']}, from the fund's own "
        "SEC Form N-PORT."
    ) in page
    assert "has exposure to" not in page
    if coverage is not None:
        assert (
            "The gap is ours, not the fund's: every position here is filed by the fund and counted "
            "in the coverage meter below."
        ) in page
