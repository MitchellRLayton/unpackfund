"""The served-page script check: what the edge adds is invisible to the build.

On 2026-12-03 the pages of unpackfund.com carried a Cloudflare analytics script that no
file in the repository contains; every build-time third-party check passed, and so did
`verify-live`. These pin the check that reads the page as it is served — offline.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "verify-live.py"
SITE = "https://unpackfund.com"
#: The tag as it was served, with the integrity hash and beacon token cut.
INJECTED = (
    '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/v1" '
    "data-cf-beacon='{}' crossorigin=\"anonymous\"></script>"
)
CLEAN = (
    "<!DOCTYPE html><html><head>"
    '<script src="/_next/static/chunks/a.js" async></script>'
    '<script src="https://unpackfund.com/b.js"></script>'
    '<script type="application/ld+json">{"url":"https://example.org/x.js"}</script>'
    '<script>self.__next_f=[]; "<script src=https://example.org/y.js>"</script>'
    '<a href="https://github.com/">source</a>'
    "</head><body></body></html>"
)


def load_script():
    spec = importlib.util.spec_from_file_location("verify_live", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def served(module, monkeypatch, pages: dict[str, str]) -> list[dict]:
    asked: list[dict] = []

    def fetch(url, headers=module.HEADERS):
        asked.append(headers)
        return pages.get(url.removeprefix(SITE), CLEAN).encode()

    monkeypatch.setattr(module, "fetch", fetch)
    return asked


def test_own_and_inline_scripts_are_not_foreign():
    assert load_script().foreign_scripts(CLEAN, f"{SITE}/about/") == []


def test_an_injected_or_protocol_relative_script_is_foreign():
    module = load_script()
    html = CLEAN.replace("</body>", INJECTED + '<script src="//cdn.example/z.js"></script></body>')
    assert module.foreign_scripts(html, f"{SITE}/about/") == [
        "static.cloudflareinsights.com",
        "cdn.example",
    ]


def test_the_check_names_the_page_and_the_host(monkeypatch, capsys):
    module = load_script()
    asked = served(module, monkeypatch, {"/about/": CLEAN.replace("</body>", INJECTED + "</body>")})
    problems = module.Problems()
    module.check_scripts(SITE, ["VTI"], problems)
    assert problems == ["scripts: /about/ loads a script from static.cloudflareinsights.com"]
    assert "ok   scripts" not in capsys.readouterr().out
    # Asked for as a page: with `*/*` the edge adds nothing and the check would be blind.
    assert asked and all(headers["Accept"] == "text/html" for headers in asked)


def test_clean_pages_pass_and_are_counted(monkeypatch, capsys):
    module = load_script()
    served(module, monkeypatch, {})
    problems = module.Problems()
    module.check_scripts(SITE, ["VTI"], problems)
    assert problems == []
    # Seven fixed routes and one sampled fund page.
    assert "ok   scripts        8 pages, no script from another host" in capsys.readouterr().out


def test_an_answer_that_is_not_a_page_does_not_pass(monkeypatch):
    module = load_script()
    served(module, monkeypatch, {"/x/": ""})
    problems = module.Problems()
    module.check_scripts(SITE, ["VTI"], problems)
    assert problems == ["scripts: /x/ did not answer with an HTML page"]
