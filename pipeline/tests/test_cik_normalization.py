"""One registrant has one CIK spelling in the filings index.

Regression for the 2026-12-16 refresh: Sprott Funds Trust (CIK 1728683) was indexed twice
under ``"1728683"`` and ``"0001728683"``. The second walk skipped ``_remember`` for
accessions the first had already peeked, then bound SETM and SLVR to their older
2026-06-30 filings while searching for an unfiled sibling series, so validation passed and
``pipeline.review`` blocked the release on ``as_of_regression``.
"""

from __future__ import annotations

from types import SimpleNamespace

from pipeline import filings, universe

NEWEST_SETM = "0001728683-26-003081"
NEWEST_SLVR = "0001728683-26-003075"
OLD_SETM = "0001728683-26-001973"
OLD_SLVR = "0001728683-26-001960"

S_SETM = "S000094819"
S_SLVR = "S000094820"
S_ROYS = "S000094821"
EXTRA_SERIES = [f"S0000949{index:02d}" for index in range(1, 7)]


def _ref(ticker: str, cik: str, series: str) -> universe.FundRef:
    return universe.FundRef(ticker=ticker, cik=cik, series_id=series, resolved_by="test")


def _row(accession: str, report: str, filed: str) -> dict:
    return {
        "accessionNumber": accession,
        "form": "NPORT-P",
        "reportDate": report,
        "filingDate": filed,
    }


def _clean_index(monkeypatch) -> None:
    monkeypatch.setattr(filings, "_SERIES_INDEX", {})
    monkeypatch.setattr(filings, "_ACCESSION_SERIES", {})
    filings.reset_throttled_lookups()


def _wire_documents(monkeypatch, by_accession: dict[str, str], rows: list[dict]) -> None:
    """Answer every primary-doc fetch with its accession and parse into a fixed filing."""
    monkeypatch.setattr(filings, "candidates", lambda cik: rows)
    monkeypatch.setattr(filings.sec, "primary_doc_url", lambda cik, acc: acc)
    monkeypatch.setattr(filings.sec, "fetch", lambda url, **kwargs: url.encode())
    monkeypatch.setattr(
        filings, "peek_series_id", lambda doc: by_accession[doc.decode()]
    )
    monkeypatch.setattr(
        filings,
        "parse",
        lambda body: SimpleNamespace(net_assets=100.0, report_date="2026-09-30"),
    )


def test_mixed_cik_spellings_index_one_registrant_and_keep_the_newest_filing(monkeypatch):
    _clean_index(monkeypatch)
    newest = [
        _row(NEWEST_SETM, "2026-09-30", "2026-11-25"),
        _row(NEWEST_SLVR, "2026-09-30", "2026-11-25"),
    ]
    by_accession = {NEWEST_SETM: S_SETM, NEWEST_SLVR: S_SLVR}
    for offset, series in enumerate(EXTRA_SERIES, start=1):
        accession = f"0001728683-26-0040{offset:02d}"
        newest.append(_row(accession, "2026-09-30", "2026-11-25"))
        by_accession[accession] = series
    older = [
        _row(OLD_SETM, "2026-06-30", "2026-08-20"),
        _row(OLD_SLVR, "2026-06-30", "2026-08-20"),
    ]
    by_accession[OLD_SETM] = S_SETM
    by_accession[OLD_SLVR] = S_SLVR
    _wire_documents(monkeypatch, by_accession, newest + older)

    # Eight series discovered with the unpadded CIK (the larger group, indexed first), and
    # three requested with the padded CIK, including ROYS which has no N-PORT at all.
    unpadded = [
        _ref("SETM", "1728683", S_SETM),
        _ref("SLVR", "1728683", S_SLVR),
    ] + [
        _ref(f"D{index}", "1728683", series)
        for index, series in enumerate(EXTRA_SERIES, start=1)
    ]
    padded = [
        _ref("SETM", "0001728683", S_SETM),
        _ref("SLVR", "0001728683", S_SLVR),
        _ref("ROYS", "0001728683", S_ROYS),
    ]

    counts = filings.prefetch(unpadded + padded, workers=1)

    assert counts["registrants"] == 1, "one CIK spelled two ways is still one registrant"
    assert filings.resolve(_ref("SETM", "0001728683", S_SETM)).accession == NEWEST_SETM
    assert filings.resolve(_ref("SLVR", "0001728683", S_SLVR)).accession == NEWEST_SLVR
    assert filings.resolve(_ref("SETM", "1728683", S_SETM)).accession == NEWEST_SETM
    assert filings.resolve(_ref("SLVR", "1728683", S_SLVR)).accession == NEWEST_SLVR


def test_a_second_index_registrant_call_does_not_regress_an_already_peeked_series(monkeypatch):
    _clean_index(monkeypatch)
    newest_b = "0001728683-26-000001"
    newest_a = "0001728683-26-000002"
    old_b = "0001728683-26-000003"
    rows = [
        _row(newest_b, "2026-09-30", "2026-11-25"),
        _row(newest_a, "2026-09-30", "2026-11-25"),
        _row(old_b, "2026-06-30", "2026-08-20"),
    ]
    by_accession = {newest_b: "S000000002", newest_a: "S000000001", old_b: "S000000002"}
    _wire_documents(monkeypatch, by_accession, rows)

    ref_a = _ref("AAA", "1728683", "S000000001")
    ref_b = _ref("BBB", "0001728683", "S000000002")
    ref_missing = _ref("CCC", "0001728683", "S000000009")

    # The first walk for series A also peeks series B's newest filing.
    filings.index_registrant("1728683", [ref_a])
    assert newest_b in filings._ACCESSION_SERIES

    # The second walk starts with B cached but still wanted under the other spelling, and
    # an unfiled sibling C forces it into the older period.
    filings.index_registrant("0001728683", [ref_b, ref_missing])

    assert filings._SERIES_INDEX[("0001728683", "S000000002")] == (
        newest_b,
        "2026-11-25",
    )
    assert filings.resolve(ref_b).accession == newest_b


def test_a_discovered_series_cik_is_zero_padded(monkeypatch):
    monkeypatch.setattr(universe, "_mf_map", lambda: {})
    monkeypatch.setattr(universe, "_overrides", lambda: {})
    discovered = {
        S_SETM: SimpleNamespace(cik="1728683", symbol="SETM"),
    }

    refs = universe.all_series(discovered)

    assert [ref.cik for ref in refs] == ["0001728683"]
