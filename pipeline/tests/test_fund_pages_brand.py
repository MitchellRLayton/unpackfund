"""Regression tests for the Forest & Emerald brand mark and metadata on fund pages."""

from __future__ import annotations

from pipeline import fund_pages, paths


def _fund() -> dict:
    return {
        "schema_version": 1,
        "ticker": "AVUV",
        "fund_id": "S000055567",
        "name": "Avantis U.S. Small Cap Value ETF",
        "issuer": "EA Series Trust",
        "etf": True,
        "as_of": "2026-05-31",
        "filed_at": "2026-07-29",
        "lag_days": 59,
        "source": "SEC N-PORT",
        "source_url": "https://www.sec.gov/Archives/edgar/data/1/2/primary_doc.xml",
        "coverage_pct": 97.7,
        "holdings": [
            {
                "company_id": "c_0001045810",
                "name": "NVIDIA Corp",
                "ticker": "NVDA",
                "asset_cat": "equity",
                "weight_bp": 120,
            }
        ],
        "metrics": {"hhi": 0.0123, "effective_n": 81.3, "top10_pct": 22.11},
        "warnings": [],
    }


def _pending_fund() -> dict:
    return {
        "name": "Example Pending ETF",
        "registrant": "Example Trust",
        "series_id": "S000099999",
        "first_prospectus_filed": "2026-10-15",
        "latest_prospectus": {
            "form": "485BPOS",
            "filed_at": "2026-11-01",
            "source_url": "https://www.sec.gov/Archives/edgar/data/1/2/p.htm",
        },
        "first_report": {
            "earliest_period_end": "2026-12-31",
            "earliest_due_by": "2027-01-30",
            "latest_due_by": "2027-03-01",
        },
    }


def test_fund_and_pending_pages_emit_forest_theme_color_and_stacked_cascade_logo():
    for html in (
        fund_pages.render_page(_fund(), issuer_funds=[]),
        fund_pages.render_pending_page("MAGP", _pending_fund()),
    ):
        assert '<meta name="theme-color" content="#064E3B">' in html
        assert '<span class="app-sidebar__brand-full">UnpackFund</span>' in html
        assert "app-sidebar__brand-mark" not in html
        assert ">UF<" not in html
        assert 'fill="#064E3B"' in html
        assert 'fill="#10B981"' in html
        assert 'fill="#FFFFFF"' in html
        assert 'stroke="#064E3B" stroke-width="2.5"' in html


def test_favicon_and_app_icon_assets_exist_and_are_non_empty():
    web_root = paths.REPO_ROOT / "web"
    expected_assets = [
        web_root / "app" / "icon.svg",
        web_root / "public" / "favicon.svg",
        web_root / "app" / "favicon.ico",
        web_root / "app" / "apple-icon.png",
        web_root / "public" / "icon-192.png",
        web_root / "public" / "icon-512.png",
        web_root / "public" / "icon-maskable-512.png",
    ]
    for asset in expected_assets:
        assert asset.is_file(), f"missing {asset}"
        assert asset.stat().st_size > 0, f"empty {asset}"
