"""Single-name equity swaps as exposure (ADR-0032).

Every expected number below is arithmetic a person can check on paper, not a captured run.
The fund has net assets of 1,000,000. Its rows (value → weight):

    Apple direct            50,000   →  500 bp
    Alphabet direct         50,000   →  500 bp
    swap A  Apple    long  400,000 notional, unrealised +10,000
    swap B  Alphabet long  500,000 notional, unrealised −20,000   (losing money, still long)
    swap C  Apple   short   50,000 notional, unrealised  +2,000   (fund pays the stock's return)
    T-bills                908,000   (the balance: 1,000,000 − 50,000 − 50,000 − 10,000 + 20,000 − 2,000)

    Apple exposure     5% + 40% − 5% = 40%   → 4,000 bp   (direct 500, swap 3,500)
    Alphabet exposure  5% + 50%      = 55%   → 5,500 bp   (direct 500, swap 5,000)
    company exposure 4,000 + 5,500 = 9,500 bp, inside the 9,000-10,500 band
    net notional placed (400,000 + 500,000 − 50,000) / 1,000,000 = 85% → 8,500 bp; gross 950,000 → 9,500 bp
    HHI 0.4² + 0.55² = 0.16 + 0.3025 = 0.4625 → effective N 1 / 0.4625 = 2.162162; top-10 = 95.0
    T-bills are collateral: 908,000 / 1,000,000 → 9,080 bp, outside the coverage denominator.
"""

from __future__ import annotations

import pytest

from pipeline import artifact, exposure, fixtures, weights
from pipeline.nport import parse

NAV = 1_000_000.0


def _row(name, ticker, value, *, asset_cat="EC", issuer="CORP", units="NS") -> str:
    ticker_xml = f'<ticker value="{ticker}"/>' if ticker else ""
    return f"""
      <invstOrSec>
        <name>{name}</name><lei>N/A</lei><title>{name.upper()}</title><cusip>N/A</cusip>
        <identifiers>{ticker_xml}</identifiers>
        <balance>1</balance><units>{units}</units><curCd>USD</curCd>
        <valUSD>{value:.2f}</valUSD><pctVal>{value / NAV * 100:.10f}</pctVal>
        <assetCat>{asset_cat}</assetCat><issuerCat>{issuer}</issuerCat>
        <invCountry>US</invCountry>
      </invstOrSec>"""


def _swap(title, value, notional, *, ref, legs="receive", cur="USD") -> str:
    if ref == "index":
        reference = "<indexBasketInfo><indexName>Some Index</indexName></indexBasketInfo>"
    else:
        name, ticker = ref
        ticker_xml = f'<ticker value="{ticker}"/>' if ticker else ""
        reference = (
            f"<otherRefInst><issuerName>{name}</issuerName><issueTitle>{name}</issueTitle>"
            f"<identifiers>{ticker_xml}</identifiers></otherRefInst>"
        )
    other = '<otherRecDesc fixedOrFloating="Other">UNDERLYING RETURN</otherRecDesc>'
    rate = '<floatingPmntDesc fixedOrFloating="Floating" floatingRtIndex="OBFR01 INDEX"/>'
    pay_other = '<otherPmntDesc fixedOrFloating="Other">UNDERLYING RETURN</otherPmntDesc>'
    rec_rate = '<floatingRecDesc fixedOrFloating="Floating" floatingRtIndex="OBFR01 INDEX"/>'
    leg_xml = {
        "receive": other + rate,
        "pay": rec_rate + pay_other,
        "both": other + pay_other,
    }[legs]
    return f"""
      <invstOrSec>
        <name>N/A</name><lei>N/A</lei><title>{title}</title><cusip>N/A</cusip>
        <balance>1</balance><units>NC</units><curCd>USD</curCd>
        <valUSD>{value:.2f}</valUSD><pctVal>{value / NAV * 100:.10f}</pctVal>
        <assetCat>DE</assetCat><invCountry>US</invCountry>
        <derivativeInfo>
          <swapDeriv derivCat="SWP">
            <counterparties><counterpartyName>BANK</counterpartyName></counterparties>
            <descRefInstrmnt>{reference}</descRefInstrmnt>
            <swapFlag>Y</swapFlag>{leg_xml}
            <notionalAmt>{notional:.2f}</notionalAmt><curCd>{cur}</curCd>
            <unrealizedAppr>{value:.2f}</unrealizedAppr>
          </swapDeriv>
        </derivativeInfo>
      </invstOrSec>"""


def _filing(rows: list[str]):
    xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<edgarSubmission xmlns="http://www.sec.gov/edgar/nport">
  <headerData><submissionType>NPORT-P</submissionType>
    <filerInfo><seriesClassInfo><seriesId>S000000009</seriesId></seriesClassInfo></filerInfo>
    <accessionNumber>0000000000-26-000009</accessionNumber></headerData>
  <formData>
    <genInfo><regName>TEST TRUST</regName><seriesName>Swap Test ETF</seriesName>
      <seriesId>S000000009</seriesId><repPdDate>2026-06-30</repPdDate><repPdEnd>2026-06-30</repPdEnd></genInfo>
    <fundInfo><totAssets>{NAV:.2f}</totAssets><totLiabs>0.00</totLiabs><netAssets>{NAV:.2f}</netAssets></fundInfo>
    <invstOrSecs>{"".join(rows)}</invstOrSecs>
  </formData>
</edgarSubmission>""".encode()
    return parse(xml)


APPLE = ("Apple Inc", "AAPL")
ALPHABET = ("Alphabet Inc.", "GOOGL")


def _base_rows() -> list[str]:
    return [
        _row("Apple Inc", "AAPL", 50_000),
        _row("Alphabet Inc.", "GOOGL", 50_000),
        _swap("APPLE SWAP A", 10_000, 400_000, ref=APPLE),
        _swap("ALPHABET SWAP B", -20_000, 500_000, ref=ALPHABET),
        _swap("APPLE SWAP C", 2_000, 50_000, ref=APPLE, legs="pay"),
        _row("TREASURY BILL", None, 908_000, asset_cat="DBT", issuer="UST", units="PA"),
    ]


def _run(rows: list[str]):
    filing = _filing(rows)
    index = fixtures.sample_index()
    filed = weights.build_vector(filing.holdings, index, filing.net_assets, lag_days=59)
    result = exposure.build(filing.holdings, filed, index, filing.net_assets, lag_days=59)
    return filing, filed, result


# --- the parser --------------------------------------------------------------


def test_parser_reads_the_swap_the_way_the_filing_states_it():
    filing = _filing(_base_rows())
    swaps = [h for h in filing.holdings if h.deriv_cat == "SWP"]
    assert [(s.notional_usd, s.swap_leg, s.swap_ref.kind, s.swap_ref.ticker) for s in swaps] == [
        (400_000.0, "receive", "single", "AAPL"),
        (500_000.0, "receive", "single", "GOOGL"),
        (50_000.0, "pay", "single", "AAPL"),
    ]
    assert swaps[0].unrealized_usd == 10_000.0
    # a row with no swapDeriv carries nothing
    assert filing.holdings[0].deriv_cat is None and filing.holdings[0].swap_leg is None


# --- the numbers -------------------------------------------------------------


def test_exposure_is_direct_plus_signed_notional_over_net_assets():
    _filing_, _filed, result = _run(_base_rows())
    block = result.block
    assert block is not None and block["method"] == "single_name_swap_v1"
    rows = {r["ticker"]: r for r in block["holdings"]}
    # Apple 5% + 40% − 5% = 40%; Alphabet 5% + 50% = 55%, by hand.
    assert (rows["AAPL"]["weight_bp"], rows["AAPL"]["direct_bp"], rows["AAPL"]["swap_bp"]) == (
        4000, 500, 3500,
    )
    assert (rows["GOOGL"]["weight_bp"], rows["GOOGL"]["direct_bp"], rows["GOOGL"]["swap_bp"]) == (
        5500, 500, 5000,
    )
    assert [r["ticker"] for r in block["holdings"]] == ["GOOGL", "AAPL"]  # largest first
    assert block["swap_rows_placed"] == 3
    assert block["notional_placed_bp"] == 8500  # (400k + 500k − 50k) / 1,000k
    assert block["gross_notional_bp"] == 9500  # (400k + 500k + 50k) / 1,000k: the short does not cancel
    assert block["collateral_bp"] == 9080  # the T-bills, not a holding
    assert block["unattributed_bp"] == 0
    assert block["unplaced_notional_bp"] == 0
    assert block["coverage_pct"] == 100.0  # collateral is outside the coverage book
    metrics = block["metrics"]
    assert metrics["hhi"] == pytest.approx(0.4625)  # 0.4² + 0.55²
    assert metrics["effective_n"] == pytest.approx(1 / 0.4625, abs=1e-6)  # 2.162162
    assert metrics["top10_pct"] == 95.0


def test_the_sign_comes_from_the_leg_never_from_valusd():
    """Swap B loses money (valUSD −20,000) and is still +50% long exposure; swap C earns
    (+2,000) and is still −5% short exposure."""
    _filing_, _filed, result = _run(_base_rows())
    rows = {r["ticker"]: r for r in result.block["holdings"]}
    assert rows["GOOGL"]["swap_bp"] == 5000  # long, despite the loss
    assert rows["AAPL"]["swap_bp"] == 3500  # 4,000 long − 500 short, despite the gain


def test_every_row_adds_up_and_the_filed_vector_is_untouched():
    filing, filed, result = _run(_base_rows())
    for row in result.block["holdings"]:
        assert row["weight_bp"] == row["direct_bp"] + row["swap_bp"]
    # The filed view still reads as filed: swaps are unmapped derivative rows, and Apple is
    # the 5% the fund actually owns. Nothing here may change.
    apple = [r for r in filed.holdings if r.company_id and r.ticker == "AAPL"]
    assert [r.weight_bp for r in apple] == [500]
    assert any(r.asset_cat == "derivative" for r in filed.holdings)


# --- what is refused, and counted --------------------------------------------


def test_refusals_are_counted_by_reason_and_move_no_number():
    rows = _base_rows() + [
        _swap("BOTH LEGS", 0, 50_000, ref=APPLE, legs="both"),
        _swap("EURO NOTIONAL", 0, 400_000, ref=APPLE, cur="EUR"),
        _swap("UNKNOWN CO", 0, 50_000, ref=("Totally Unknown Co", "ZZZZ")),
        _swap("INDEX SWAP", 0, 400_000, ref="index"),
    ]
    _filing_, _filed, result = _run(rows)
    assert result.placed == 3
    # The index swap is not this rule's shape, so it is not "unplaced" — it is simply untouched.
    assert result.unplaced == 3
    assert dict(result.reasons) == {
        exposure.LEG_UNKNOWN: 1,
        exposure.NON_USD: 1,
        exposure.LADDER_REFUSED: 1,
    }
    rows_by_ticker = {r["ticker"]: r["weight_bp"] for r in result.block["holdings"]}
    assert rows_by_ticker == {"GOOGL": 5500, "AAPL": 4000}
    assert result.block["swap_rows_unplaced"] == 3
    # The two sized refusals (leg unknown 50,000 and ladder refused 50,000) are exposure we
    # cannot name: 100,000 / 1,000,000 = 1,000 bp. The euro swap cannot be sized, so it is not
    # counted. Coverage is 9,500 / (9,500 + 1,000) = 90.48 → 90.5, not the 100.0 a view that
    # forgot them would claim. Explained exposure 9,500 + 1,000 = 10,500 is the top of the band.
    assert result.block["unplaced_notional_bp"] == 1000
    assert result.block["coverage_pct"] == 90.5


def test_a_fund_with_no_placeable_swap_publishes_the_same_bytes():
    filing = fixtures.sample_filing()  # a futures row, no swap
    index = fixtures.sample_index()
    filed = weights.build_vector(filing.holdings, index, filing.net_assets, lag_days=59)
    result = exposure.build(filing.holdings, filed, index, filing.net_assets, lag_days=59)
    assert result.block is None and result.placed == 0
    document = fixtures.sample_document()
    assert artifact.with_exposure(document, None) is document
    assert artifact.canonical_bytes(artifact.with_exposure(document, None)) == (
        artifact.canonical_bytes(document)
    )


def test_gross_notional_beyond_five_times_nav_withholds_the_view():
    """A notional filed in the wrong unit must not become 100x exposure."""
    rows = [
        _row("Apple Inc", "AAPL", 500_000),
        _row("TREASURY BILL", None, 500_000, asset_cat="DBT", issuer="UST", units="PA"),
        _swap("HUGE SWAP", 0, 6_000_000, ref=APPLE),
    ]
    _filing_, _filed, result = _run(rows)
    assert result.placed == 1
    assert result.withheld == "gross_notional_over_band"
    assert result.block is None


# --- the document ------------------------------------------------------------


def test_exposure_sits_before_warnings_and_survives_a_flatten():
    _filing_, _filed, result = _run(_base_rows())
    document = fixtures.sample_document()
    with_view = artifact.with_exposure(document, result.block)
    keys = list(with_view)
    assert keys.index("exposure") == keys.index("warnings") - 1
    # The components-only path rebuilds the document field by field; the block must survive it.
    rebuilt = artifact.attach_fund_of_funds(
        with_view,
        holdings=with_view["holdings"],
        coverage_pct=with_view["coverage_pct"],
        metrics=with_view["metrics"],
        components=[],
        warnings=with_view["warnings"],
    )
    assert rebuilt["exposure"] == result.block
    assert list(rebuilt).index("exposure") == list(rebuilt).index("warnings") - 1


# --- the validator gate: seed each error, assert the named check fires ---------


def _exposed_document():
    filing, _filed, result = _run(_base_rows())
    index = fixtures.sample_index()
    document = fixtures.sample_document(filing, index)
    return artifact.with_exposure(document, result.block)


def _failures(document) -> list[str]:
    from pipeline.validate import Report, _check_exposure

    report = Report()
    _check_exposure(document, report)
    return report.failures


def _failed_paths(document) -> str:
    import io
    import contextlib
    from pipeline.validate import Report, _check_exposure

    report = Report()
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        _check_exposure(document, report)
    return buffer.getvalue()


def test_a_well_formed_exposure_block_passes_the_gate():
    assert _failures(_exposed_document()) == 0


@pytest.mark.parametrize(
    "mutate, named",
    [
        (lambda b: b["holdings"][0].update(swap_bp=b["holdings"][0]["swap_bp"] + 10), "exposure.sum"),
        (lambda b: b.update(method="other"), "exposure.method"),
        (lambda b: b.update(notional_placed_bp=9_999), "exposure.notional_placed_bp"),
        (lambda b: b.update(gross_notional_bp=100), "exposure.gross_notional_bp"),
        (lambda b: b.update(unplaced_notional_bp=3_000, swap_rows_unplaced=1), "exposure.band"),
        (
            lambda b: b["holdings"][1].update(weight_bp=-1, direct_bp=-5001),
            "exposure.negative",
        ),
        (lambda b: b.update(coverage_pct=42.0), "exposure.coverage_pct"),
        (lambda b: b.update(unplaced_notional_bp=5000), "exposure.unplaced_notional_bp"),
        (lambda b: b["metrics"].update(hhi=0.5), "exposure.metrics"),
        (lambda b: b["holdings"].reverse(), "exposure.order"),
        (lambda b: b["holdings"].append(dict(b["holdings"][0])), "exposure.duplicate_company"),
        (
            lambda b: b["holdings"][0].update(weight_bp=99_000, swap_bp=98_500),
            "exposure.gross",
        ),
    ],
)
def test_each_seeded_error_is_caught_by_its_own_check(mutate, named):
    import copy

    document = copy.deepcopy(_exposed_document())
    mutate(document["exposure"])
    assert _failures(document) > 0
    assert named in _failed_paths(document)


def test_the_direct_part_must_agree_with_the_filed_row():
    import copy

    document = copy.deepcopy(_exposed_document())
    row = document["exposure"]["holdings"][0]
    row["direct_bp"] += 40
    row["swap_bp"] -= 40  # still sums, but no longer matches what the fund filed
    assert "exposure.direct_bp" in _failed_paths(document)


def test_a_swap_fund_with_real_fund_sleeves_keeps_its_filed_vector():
    """The view treats a fund position as collateral, so it must not hide a sleeve that is
    30% of the portfolio: 3,000 bp of registered fund is over the 1,000 bp band."""
    rows = [
        _row("Apple Inc", "AAPL", 50_000),
        _row("Some Equity ETF", None, 300_000, asset_cat="EC", issuer="RF"),
        _swap("APPLE SWAP", 0, 600_000, ref=APPLE),
        _row("TREASURY BILL", None, 650_000, asset_cat="DBT", issuer="UST", units="PA"),
    ]
    _filing_, _filed, result = _run(rows)
    assert result.placed == 1
    assert result.withheld == "fund_positions_over_band" and result.block is None


# --- the fund page -----------------------------------------------------------


def test_the_fund_page_shows_the_exposure_and_says_what_it_is():
    from pipeline import fund_pages

    document = _exposed_document()
    html = fund_pages.render_page(document, issuer_funds=[])
    # Apple 40.00% and Alphabet 55.00%, not the 5.00% each the filed shares are.
    assert "40.00%" in html and "55.00%" in html
    assert "3 total return swaps" in html
    assert "counted at their notional value" in html
    # direct 500 + 500 = 10.00% shares; swap 3,500 + 5,000 = 85.00%; T-bills 90.80% backing them
    assert "<strong>10.00%</strong> of the fund is shares" in html
    assert "<strong>85.00%</strong> is exposure through swaps" in html
    assert "A further 90.80% is Treasury bills and cash" in html


def test_a_fund_without_exposure_renders_exactly_as_before():
    from pipeline import fund_pages

    document = fixtures.sample_document()
    assert artifact.exposure_view(document) is document
    assert "total return swap" not in fund_pages.render_page(document, issuer_funds=[])


# --- through the real builder and the real validator --------------------------


def _built(monkeypatch, rows):
    from types import SimpleNamespace

    from pipeline import build, universe

    filing = _filing(rows)
    found = SimpleNamespace(
        filing=filing,
        filing_date="2026-08-28",
        report_date="2026-06-30",
        source_url="https://www.sec.gov/Archives/edgar/data/1/000000000026000009/primary_doc.xml",
    )
    monkeypatch.setattr(build.filings, "latest", lambda ref: found)
    ref = universe.FundRef(
        ticker="SWAP", cik="1", series_id="S000000009", resolved_by="test"
    )
    return build.build_fund(ref, fixtures.sample_index())


def test_the_builder_publishes_the_view_and_the_whole_document_validates(monkeypatch, capsys):
    from pipeline.validate import Report, _check_fund

    built = _built(monkeypatch, _base_rows())
    document = built.document
    assert "exposure" in document and built.stats["exposure"]["published"] is True
    assert built.stats["exposure"]["placed"] == 3
    rows = {r["ticker"]: r["weight_bp"] for r in document["exposure"]["holdings"]}
    assert rows == {"GOOGL": 5500, "AAPL": 4000}
    # The filed vector is exactly what it was: Apple is the 5% the fund owns.
    filed = {r["ticker"]: r["weight_bp"] for r in document["holdings"] if r["company_id"]}
    assert filed == {"AAPL": 500, "GOOGL": 500}
    keys = list(document)
    assert keys.index("exposure") == keys.index("warnings") - 1
    report = Report()
    _check_fund(document, report)
    assert report.failures == 0, capsys.readouterr().out


def test_a_fund_with_no_swap_gets_no_exposure_key_and_no_stat_noise(monkeypatch):
    built = _built(
        monkeypatch,
        [
            _row("Apple Inc", "AAPL", 500_000),
            _row("Alphabet Inc.", "GOOGL", 500_000),
        ],
    )
    assert "exposure" not in built.document
    assert built.stats["exposure"] == {
        "placed": 0, "unplaced": 0, "reasons": {}, "withheld": None, "published": False,
    }


# --- the release: reverse index, benchmark rollup and the release validator -----


def test_the_reverse_index_and_the_release_validator_use_the_exposure_view(tmp_path, capsys):
    from tests.conftest import company_records
    from pipeline import validate

    document = _exposed_document()
    release = fixtures.write_release(tmp_path, [document])
    records = company_records(release)
    held = {
        row["name"]: dict(row["funds"]) for row in records.values()
    }
    # Apple is 40.00% of this fund for anyone asking "who holds Apple", not the filed 5.00%.
    assert held["Apple Inc"]["TEST"] == 4000
    failures = validate.validate(release)
    assert failures == 0, capsys.readouterr().out


APPLE_ID = "c_0000320193"
ALPHABET_ID = "c_0001652044"


def _swap_only_document():
    """Alphabet is held only through a swap: it is in ``exposure`` and not in the filed rows.

    NAV 1,000,000. Apple is 500 bp direct + (4,000 - 500) bp of swap = 4,000 bp. Alphabet is
    0 bp direct + 5,500 bp of swap. The T-bill takes the rest, so the filed values add to NAV.
    """
    rows = [
        _row("Apple Inc", "AAPL", 50_000),
        _swap("APPLE SWAP A", 10_000, 400_000, ref=APPLE),
        _swap("ALPHABET SWAP B", -20_000, 550_000, ref=ALPHABET),
        _swap("APPLE SWAP C", 2_000, 50_000, ref=APPLE, legs="pay"),
        _row("TREASURY BILL", None, 958_000, asset_cat="DBT", issuer="UST", units="PA"),
    ]
    filing, _filed, result = _run(rows)
    return artifact.with_exposure(
        fixtures.sample_document(filing, fixtures.sample_index()), result.block
    )


def test_a_swap_only_company_is_counted_by_the_manifest_and_the_validator(tmp_path, capsys):
    import json

    from pipeline import validate

    document = _swap_only_document()
    filed = {row["company_id"] for row in document["holdings"] if row["company_id"]}
    shown = {row["company_id"]: row["weight_bp"] for row in document["exposure"]["holdings"]}
    assert filed == {APPLE_ID}
    assert shown == {APPLE_ID: 4000, ALPHABET_ID: 5500}

    release = fixtures.write_release(tmp_path, [document])
    manifest = json.loads((release / "manifest.json").read_text())
    assert manifest["company_count"] == 2
    failures = validate.validate(release)
    assert failures == 0, capsys.readouterr().out


def test_the_page_says_when_swaps_could_not_be_counted_by_company():
    from pipeline import fund_pages

    rows = _base_rows() + [_swap("UNKNOWN CO", 0, 50_000, ref=("Totally Unknown Co", "ZZZZ"))]
    filing, _filed, result = _run(rows)
    document = artifact.with_exposure(
        fixtures.sample_document(filing, fixtures.sample_index()), result.block
    )
    html = fund_pages.render_page(document, issuer_funds=[])
    assert "1 swap could not be counted by company; those whose size is stated come to about 5.00% of the fund" in html


# --- what the view is NOT for: each guard, from the 2026-11-30 cache pass ---------------------


def _withheld(rows):
    _filing_, _filed, result = _run(rows)
    return result.withheld, result.block


def _leveraged_rows():
    """A 2x two-stock ETF: Apple and Alphabet each 5% shares + 95% notional = 100% of NAV, so 200%
    of NAV in all. T-bills are the balance: 1,000,000 − 50,000 − 50,000 = 900,000."""
    return [
        _row("Apple Inc", "AAPL", 50_000),
        _row("Alphabet Inc.", "GOOGL", 50_000),
        _swap("APPLE 2X", 0, 950_000, ref=APPLE),
        _swap("ALPHABET 2X", 0, 950_000, ref=ALPHABET),
        _row("TREASURY BILL", None, 900_000, asset_cat="DBT", issuer="UST", units="PA"),
    ]


def test_a_leveraged_fund_is_shown_per_dollar_invested():
    """ADR-0033. Company exposure 10,000 + 10,000 = 20,000 bp = 2.0x net assets, over the 10,500
    band, so each row is divided by 2: Apple 5% + 95% = 100% of NAV → 50% of a dollar invested
    (direct 250, swap 4,750), the same for Alphabet. The rows sum to 10,000 bp."""
    _filing_, _filed, result = _run(_leveraged_rows())
    block = result.block
    assert block is not None and result.withheld is None
    assert block["basis"] == "invested" and block["leverage"] == 2.0
    assert [(r["ticker"], r["weight_bp"], r["direct_bp"], r["swap_bp"]) for r in block["holdings"]] == [
        ("GOOGL", 5000, 250, 4750),
        ("AAPL", 5000, 250, 4750),
    ]
    assert sum(r["weight_bp"] for r in block["holdings"]) == 10_000
    # The NAV-basis figures stay on the NAV basis, so they can be checked against the filing:
    assert block["notional_placed_bp"] == 19_000 and block["gross_notional_bp"] == 19_000
    assert block["collateral_bp"] == 9000
    assert block["coverage_pct"] == 100.0
    assert block["metrics"]["hhi"] == pytest.approx(0.5)  # 0.5² + 0.5²
    assert block["metrics"]["effective_n"] == pytest.approx(2.0)
    assert block["metrics"]["top10_pct"] == 100.0


def test_a_fund_inside_the_band_is_not_rescaled():
    _filing_, _filed, result = _run(_base_rows())
    assert result.block["basis"] == "nav" and result.block["leverage"] == 0.95  # 9,500 bp


def test_a_single_stock_one_and_a_half_times_fund_sums_to_a_dollar():
    """Apple 5% + 150% = 155% of NAV: leverage 1.55, scale 10,000 / 15,500 = 0.645161. Direct
    500 → 322.6 → 323 and swap 15,000 → 9,677.4 → 9,677 give a row of 10,000 bp: all Apple."""
    rows = [
        _row("Apple Inc", "AAPL", 50_000),
        _swap("APPLE 1.5X", 0, 1_500_000, ref=APPLE),
        _row("TREASURY BILL", None, 950_000, asset_cat="DBT", issuer="UST", units="PA"),
    ]
    _filing_, _filed, result = _run(rows)
    (row,) = result.block["holdings"]
    assert (row["weight_bp"], row["direct_bp"], row["swap_bp"]) == (10_000, 323, 9677)
    assert result.block["leverage"] == 1.55


def test_more_than_five_times_net_assets_keeps_the_filed_vector():
    """Apple 50% shares + 490% notional = 540%: over the 5x ceiling, nothing is published."""
    rows = [
        _row("Apple Inc", "AAPL", 500_000),
        _swap("APPLE 4.9X", 0, 4_900_000, ref=APPLE),
        _row("TREASURY BILL", None, 500_000, asset_cat="DBT", issuer="UST", units="PA"),
    ]
    assert _withheld(rows) == ("exposure_over_band", None)


def test_a_part_cash_fund_keeps_its_filed_vector():
    """500 + 6,000 = 6,500 bp is under the 9,000 band: a view would drop 35% of the fund."""
    rows = [
        _row("Apple Inc", "AAPL", 50_000),
        _swap("APPLE", 0, 600_000, ref=APPLE),
        _row("TREASURY BILL", None, 950_000, asset_cat="DBT", issuer="UST", units="PA"),
    ]
    assert _withheld(rows) == ("exposure_under_band", None)


def test_a_few_basis_points_of_swaps_in_a_big_index_fund_change_nothing():
    """Vanguard Total Stock Market carries ~10 bp of swaps. 10,000 / 1,000,000 = 1% of net
    assets is under the 50% materiality line, so its vector is not replaced."""
    rows = [
        _row("Apple Inc", "AAPL", 500_000),
        _row("Alphabet Inc.", "GOOGL", 490_000),
        _swap("APPLE SWAP", 0, 10_000, ref=APPLE),
        _row("CASH", None, 10_000, asset_cat="STIV", issuer="CORP", units="PA"),
    ]
    assert _withheld(rows) == ("swaps_immaterial", None)


def test_a_net_short_company_exposure_keeps_the_filed_vector():
    """Apple 5% direct − 10% short swap = −5%. The view is for long swap-built funds."""
    rows = [
        _row("Apple Inc", "AAPL", 50_000),
        _row("Alphabet Inc.", "GOOGL", 50_000),
        _swap("APPLE SHORT", 0, 100_000, ref=APPLE, legs="pay"),
        _swap("ALPHABET LONG", 0, 800_000, ref=ALPHABET),
        _row("TREASURY BILL", None, 900_000, asset_cat="DBT", issuer="UST", units="PA"),
    ]
    assert _withheld(rows) == ("negative_exposure", None)


def test_an_index_swap_named_like_a_company_is_not_placed_on_that_company():
    """The NASDAQ-100 Fund files its index swap as a single reference named "NASDAQ" (ticker
    NDX). A name-only match would put the index on Nasdaq, Inc. A reference must be
    corroborated by an identifier, so a swap carrying only a name stays unplaced."""
    rows = _base_rows() + [_swap("NAME ONLY", 0, 50_000, ref=("Apple Inc", None))]
    _filing_, _filed, result = _run(rows)
    assert result.reasons[exposure.LADDER_REFUSED] == 1
    assert result.placed == 3  # the three ticker-bearing swaps; the name-only one is refused
    assert {r["ticker"]: r["weight_bp"] for r in result.block["holdings"]} == {
        "GOOGL": 5500, "AAPL": 4000,
    }


# --- the validator and the page for a leveraged (per-dollar) view -----------------------------


def _leveraged_document():
    filing, _filed, result = _run(_leveraged_rows())
    document = fixtures.sample_document(filing, fixtures.sample_index())
    return artifact.with_exposure(document, result.block)


def test_a_well_formed_leveraged_block_passes_the_whole_validator(monkeypatch, capsys):
    from pipeline.validate import Report, _check_fund

    built = _built(monkeypatch, _leveraged_rows())
    assert built.document["exposure"]["basis"] == "invested"
    report = Report()
    _check_fund(built.document, report)
    assert report.failures == 0, capsys.readouterr().out


@pytest.mark.parametrize(
    "mutate, named",
    [
        (lambda b: b.update(leverage=3.0), "exposure.leverage"),
        (lambda b: b.update(basis="nav"), "exposure.notional_placed_bp"),
        (lambda b: b.update(leverage=1.0), "exposure.leverage"),
        (lambda b: b.update(basis="other"), "exposure.basis"),
        (
            lambda b: [r.update(weight_bp=r["weight_bp"] * 2, swap_bp=r["swap_bp"] * 2 + r["direct_bp"] * 2 - r["direct_bp"]) for r in b["holdings"]],
            "exposure.invested",
        ),
    ],
)
def test_each_seeded_leveraged_error_is_caught(mutate, named):
    import copy

    document = copy.deepcopy(_leveraged_document())
    mutate(document["exposure"])
    assert named in _failed_paths(document)


def test_the_page_says_a_leveraged_fund_is_per_dollar_invested():
    from pipeline import fund_pages

    html = fund_pages.render_page(_leveraged_document(), issuer_funds=[])
    assert "leveraged about <strong>2.00 times</strong>" in html
    assert "per dollar invested" in html
    assert "50.00%" in html  # Apple and Alphabet, half a dollar each
    assert "the ones listed add up to 100.00%" in html


def test_the_leveraged_note_reports_the_total_when_some_swaps_could_not_be_named():
    """Apple and Alphabet 20,000 bp of NAV plus a 50,000 notional swap the ladder refuses (500 bp):
    leverage 20,500 / 10,000 = 2.05, scale 0.487805. Each company: direct 500 → 244, swap 9,500 →
    4,634, so 4,878 bp each and 9,756 bp listed, not 100%."""
    from pipeline import fund_pages

    rows = _leveraged_rows()[:-1] + [
        _swap("UNKNOWN CO", 0, 50_000, ref=("Totally Unknown Co", "ZZZZ")),
        _row("TREASURY BILL", None, 900_000, asset_cat="DBT", issuer="UST", units="PA"),
    ]
    filing, _filed, result = _run(rows)
    assert result.block["leverage"] == 2.05
    assert sum(r["weight_bp"] for r in result.block["holdings"]) == 9756
    document = artifact.with_exposure(
        fixtures.sample_document(filing, fixtures.sample_index()), result.block
    )
    html = fund_pages.render_page(document, issuer_funds=[])
    assert "the ones listed add up to 97.56%" in html


# --- the funds directory: one coverage figure per fund (ADR-0032) ------------------------------


def _verify_live_script():
    """``scripts/verify-live.py`` has a hyphenated name, so it is imported by path."""
    import importlib.util
    from pathlib import Path

    path = Path(__file__).resolve().parents[2] / "scripts" / "verify-live.py"
    spec = importlib.util.spec_from_file_location("verify_live_for_exposure", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _swap_fund_and_plain_fund():
    swapped = _exposed_document()
    plain = fixtures.sample_document()
    plain["ticker"] = "PLAIN"
    return swapped, plain


def _directory_rows(release) -> dict:
    import json

    return json.loads((release / "catalogue.json").read_text())["funds"]


def test_the_directory_publishes_the_coverage_the_fund_page_shows(tmp_path):
    """The filed swap rows name no company, so the filing reads (500 + 500) of a gross
    500 + 500 + 100 + 200 + 20 + 9,080 = 10,400 bp, which is 9.6% mapped. The page reads the
    exposure view, 9,500 / 9,500 = 100.0%, and the directory row has to say the same."""
    swapped, plain = _swap_fund_and_plain_fund()
    assert swapped["coverage_pct"] == 9.6
    assert swapped["exposure"]["coverage_pct"] == 100.0

    release = fixtures.write_release(tmp_path, [plain, swapped])

    rows = _directory_rows(release)
    assert rows["TEST"][3] == 100.0
    # A fund with no exposure view keeps its own figure, and the fund document is untouched.
    assert rows["PLAIN"][3] == plain["coverage_pct"]
    assert swapped["coverage_pct"] == 9.6


def test_the_live_page_check_agrees_for_a_swap_fund(tmp_path, monkeypatch):
    """``verify-live.py --sample`` compares a page's "N% of weight mapped" with the directory
    row. Run that very check over a generated page and a built catalogue."""
    import json

    from pipeline import fund_pages

    script = _verify_live_script()
    document = _exposed_document()
    release = fixtures.write_release(tmp_path, [document])
    catalogue = json.loads((release / "catalogue.json").read_text())
    page = fund_pages.render_page(document, issuer_funds=[])
    monkeypatch.setattr(script, "fetch", lambda url: page.encode())

    problems = script.Problems()
    script.check_pages("https://example.test", catalogue, ["TEST"], problems)

    assert problems == []


@pytest.mark.parametrize(
    "ticker, wrong",
    [
        ("TEST", 9.6),  # the as-filed figure on a fund whose page shows the exposure view
        ("PLAIN", 12.3),  # any other figure on a fund with no view
    ],
)
def test_the_validator_refuses_a_directory_row_that_disagrees_with_the_fund(
    tmp_path, capsys, ticker, wrong
):
    import json

    from pipeline import validate

    swapped, plain = _swap_fund_and_plain_fund()
    release = fixtures.write_release(tmp_path, [plain, swapped])
    assert validate.validate(release) == 0, capsys.readouterr().out
    capsys.readouterr()
    path = release / "catalogue.json"
    catalogue = json.loads(path.read_text())
    assert catalogue["funds"][ticker][3] != wrong
    catalogue["funds"][ticker][3] = wrong
    path.write_text(json.dumps(catalogue))

    assert validate.validate(release) > 0
    assert f"FAIL catalogue.coverage_pct: {ticker}" in capsys.readouterr().out


def test_the_validator_counts_zero_weight_company_rows_as_the_manifest_builder_does(tmp_path, capsys):
    """A company whose weight rounds to 0 bp is still one the release names. ``build_manifest``
    counts it, so ``_check_manifest`` must too: ``_check_reverse_index`` skips such rows, and
    copying that filter into the count would refuse every release that holds one. Here c_a,
    c_b (0 bp, as filed) and c_c (0 bp, only in the exposure view) are three companies."""
    from pipeline import manifest, validate

    def row(company_id, weight_bp):
        return {
            "company_id": company_id,
            "name": company_id,
            "ticker": None,
            "asset_cat": "equity",
            "weight_bp": weight_bp,
        }

    funds = [
        {
            "ticker": "FILED",
            "etf": False,
            "coverage_pct": 100.0,
            "holdings": [row("c_a", 10_000), row("c_b", 0)],
        },
        {
            "ticker": "SWAP",
            "etf": False,
            "coverage_pct": 0.0,
            "holdings": [row("c_a", 500)],
            "exposure": {"holdings": [row("c_a", 10_000), row("c_c", 0)]},
        },
    ]
    release_dir = tmp_path / fixtures.FIXTURE_RELEASE_ID
    built = manifest.build_manifest(
        release_id=fixtures.FIXTURE_RELEASE_ID,
        funds=funds,
        files=[{"path": f"funds/{fund['ticker']}.json", "bytes": 0, "sha256": ""} for fund in funds],
        rung_counts={},
        asset_cat_counts={},
    )
    assert built["company_count"] == 3

    report = validate.Report()
    validate._check_manifest(built, funds, report, release_dir)

    assert report.failures == 0, capsys.readouterr().out
