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

from pipeline import artifact, fixtures, fund_pages, sizes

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


def _size_table(*company_ids: str) -> dict:
    return {
        "schema_version": 2,
        "kind": "sizes",
        "as_of": "2026-11-07.4",
        "method": sizes.METHOD,
        "bands": list(sizes.BAND_ORDER),
        "band_starts": dict(sizes.BAND_STARTS),
        "band_labels": dict(sizes.BAND_LABELS),
        "zones": {
            "us": {
                "key": "us",
                "label": "United States",
                "source": "VTI",
                "as_of": "2026-06-30",
                "companies": 1_000,
                "weight_bp": 10_000,
                "counts": {band: 200 for band in sizes.BAND_ORDER},
            }
        },
        "counts": {
            "companies": len(company_ids),
            "ranked": len(company_ids),
            "below_index": 0,
            "no_zone": 0,
            "zone_companies": {"us": len(company_ids)},
        },
        "band_counts": {band: 0 for band in sizes.BAND_ORDER},
        "caps": {
            company_id: {"band": "giant", "zone": "us", "basis": "ranked"}
            for company_id in company_ids
        },
    }


def _render_with_size(document: dict, table: dict) -> str:
    countries = {
        row["company_id"]: "US" for row in artifact.company_rows(document) if row.get("company_id")
    }
    page = fund_pages.render_page(
        document, issuer_funds=[], countries=countries, size_table=table
    )
    return " ".join(html_module.unescape(page).split())


def _size_section(page: str) -> str:
    start = page.index('<section aria-labelledby="size-heading"')
    return page[start : page.index("</section>", start) + len("</section>")]


def _no_direct_shares(document: dict) -> dict:
    for row in document["exposure"]["holdings"]:
        row["swap_bp"] = row["weight_bp"]
        row["direct_bp"] = 0
    return document


def test_schema2_size_section_on_a_swap_page_describes_company_exposure():
    page = _render_with_size(
        _swap_document(), _size_table("c_0000789019", "c_0000320193")
    )
    section = _size_section(page)

    assert "in equities" not in section
    assert "of this fund's weight in company exposure" in section
    assert "Its companies sit in" in section
    assert "Its holdings sit in" not in section


def test_schema2_size_section_on_a_leveraged_swap_page_uses_per_dollar_invested():
    document = _swap_document(ONE_COMPANY, basis="invested", leverage=2.0)
    page = _render_with_size(document, _size_table("c_0000320193"))
    section = _size_section(page)

    assert "in equities" not in section
    assert "equity weight" not in section
    for phrase in ("of the fund", "of the whole fund", "Share of the fund", "share of the fund"):
        assert phrase not in section
    assert "per dollar invested" in section


def test_schema2_size_section_without_an_exposure_view_keeps_its_words():
    document = copy.deepcopy(fixtures.sample_document())
    ids = [row["company_id"] for row in document["holdings"] if row.get("company_id")]
    section = _size_section(_render_with_size(document, _size_table(*ids)))

    assert "in equities" in section
    assert "Share of the fund" in section
    assert "of the fund" in section


def test_a_swap_only_leveraged_page_does_not_claim_shares():
    page = _render(
        _no_direct_shares(_swap_document(basis="invested", leverage=2.0))
    )

    assert "total return swaps and shares" not in page
    assert "through 2 total return swaps, for each dollar invested" in page
    assert "the fund's shares and swaps in that company" not in page
    assert "the fund's swaps in that company" in page


def test_a_swap_only_page_does_not_claim_zero_percent_of_the_fund_is_shares():
    page = _render(_no_direct_shares(_swap_document()))

    assert "of the fund is shares and" not in page
    assert "is exposure through swaps" in page
    assert "the fund's shares and swaps in that company" not in page
    assert "the fund's swaps in that company" in page


def test_exposed_page_titles_do_not_say_owns():
    document = _swap_document()
    page = _render(document)
    expected = f"{document['ticker']} exposure — companies behind {document['name']}"

    assert f"<title>{expected}</title>" in page
    assert f'<meta property="og:title" content="{expected}">' in page
    assert f'<meta name="twitter:title" content="{expected}">' in page
    assert " owns" not in page


def test_a_page_without_an_exposure_view_keeps_its_title():
    document = copy.deepcopy(fixtures.sample_document())
    page = _render(document)

    assert (
        f"<title>{document['ticker']} holdings — what {document['name']} owns</title>" in page
    )


def test_exposed_page_uses_exposure_words_in_its_sections():
    page = _render(_swap_document())

    assert "Largest holdings" not in page
    assert "Largest exposures" in page
    assert "the date these holdings describe" not in page
    assert "the date these figures describe" in page
    assert "The other 0.0% is cash, derivatives" not in page
    assert "of this fund's exposure maps to a company we can name" in page


def test_exposed_lede_only_claims_counted_swaps_where_it_can_name_them():
    document = _swap_document()
    document["exposure"]["swap_rows_unplaced"] = 2
    document["exposure"]["unplaced_notional_bp"] = 500
    page = _render(document)

    assert (
        "total return swaps are counted toward the companies they reference where we can name "
        "them."
    ) in page


def test_a_leveraged_swap_page_states_the_market_split_per_dollar_invested():
    page = _render(_swap_document(ONE_COMPANY, basis="invested", leverage=2.0))

    assert "of the fund the release can place in a market" not in page
    assert "per dollar invested the release can place in a market" in page


def test_an_exposed_page_with_no_unplaced_swaps_does_not_claim_unplaced_swaps():
    page = _render(_swap_document())

    assert "could not count by company" not in page
    assert "Cash backing the swaps is left out of these figures." in page


def test_an_exposed_page_with_unplaced_swaps_names_the_unplaced_gap():
    document = _swap_document(coverage=90.0)
    document["exposure"]["swap_rows_unplaced"] = 2
    document["exposure"]["unplaced_notional_bp"] = 500
    page = _render(document)

    assert (
        "the rest is swaps we could not count by company and positions outside our mapping"
    ) in page
    assert (
        "The other 10.0% is swaps the release could not count by company and positions outside "
        "our mapping; cash backing the swaps is left out of these figures."
    ) in page
