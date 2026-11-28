"""Shared fixtures: a real-shaped filing, an offline company index, a release writer.

Nothing here touches the network. The filing fixture is synthetic but shaped like
the documents EDGAR actually serves (see ``fixtures/nport_sample.xml``), so the
suite stays runnable in CI with no ``User-Agent`` and no cache.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from pipeline import fixtures
from pipeline.companies import CompanyIndex
from pipeline.nport import NportFiling

FIXTURES = Path(__file__).parent / "fixtures"

TICKER_DOCUMENT = fixtures.TICKER_DOCUMENT
write_release = fixtures.write_release
fund_document = fixtures.sample_document


def company_records(release_dir: Path) -> dict[str, dict]:
    """Every company record the release publishes, in whichever layout it uses.

    The fixture release takes the production layout — 512 packed shards (ADR-0031) — and
    the per-company branch keeps the helper usable for a release built with
    ``--company-shards files``.
    """
    descriptor = json.loads((release_dir / "release.json").read_text())
    plan = ((descriptor.get("objects") or {}).get("companies") or {}).get("shards")
    if not plan:
        return {
            path.stem: json.loads(path.read_text())
            for path in (release_dir / "companies").glob("*.json")
            if path.stem not in {"index", "countries", "sizes"}
        }
    index = json.loads((release_dir / plan["path"]).read_text())
    records: dict[str, dict] = {}
    for key in index["files"]:
        document = json.loads((release_dir / "companies" / "s" / f"{key}.json").read_text())
        records.update(document["companies"])
    return records


def company_record_path(release_dir: Path, company_id: str) -> tuple[Path, str | None]:
    """Where one company's record lives, and its packed shard key when it is packed."""
    from pipeline import catalogue

    descriptor = json.loads((release_dir / "release.json").read_text())
    plan = ((descriptor.get("objects") or {}).get("companies") or {}).get("shards")
    if not plan:
        return release_dir / "companies" / f"{company_id}.json", None
    key = catalogue.company_shard_for(company_id)
    return release_dir / "companies" / "s" / f"{key}.json", key


def write_company_record(release_dir: Path, company_id: str, record: dict) -> None:
    """Replace one company's record, repairing the shard bytes and descriptor hashes.

    A tamper test has to isolate the check it means to test: the release's own hash
    checks would otherwise fire first and the test would pass for the wrong reason.
    """
    from pipeline import catalogue
    from pipeline.artifact import canonical_bytes
    from pipeline.release import sha256_hex

    path, key = company_record_path(release_dir, company_id)
    if key is None:
        path.write_bytes(canonical_bytes(record))
        return
    document = json.loads(path.read_text())
    document["companies"][company_id] = record
    body = catalogue.compact_bytes(document)
    path.write_bytes(body)
    descriptor_path = release_dir / "release.json"
    descriptor = json.loads(descriptor_path.read_text())
    index_path = release_dir / catalogue.COMPANY_SHARD_INDEX
    index = json.loads(index_path.read_text())
    index["files"][key] = {"bytes": len(body), "sha256": sha256_hex(body)}
    index_body = catalogue.compact_bytes(index)
    index_path.write_bytes(index_body)
    descriptor["objects"]["companies"]["shards"] = {
        "path": catalogue.COMPANY_SHARD_INDEX,
        "bytes": len(index_body),
        "sha256": sha256_hex(index_body),
    }
    descriptor_path.write_bytes(canonical_bytes(descriptor))


@pytest.fixture
def filing() -> NportFiling:
    return fixtures.sample_filing()


@pytest.fixture
def index() -> CompanyIndex:
    return fixtures.sample_index()


@pytest.fixture
def vector(filing: NportFiling, index: CompanyIndex):
    from pipeline import weights

    return weights.build_vector(filing.holdings, index, filing.net_assets, lag_days=59)


@pytest.fixture
def document(vector) -> dict:
    return fund_document()


def corrupt_release(root: Path, document: dict, mutate) -> Path:
    """Write a release, then apply ``mutate`` and repair the manifest hash.

    Isolating one defect this way is the point: the validator's hash check would
    otherwise fire first and every tampering test would pass for the same wrong
    reason, proving nothing about the check each one names.
    """
    import hashlib

    release_dir = write_release(root, [document])
    fund_path = next((release_dir / "funds").glob("*.json"))
    mutate(document)
    payload = fixtures.artifact.canonical_bytes(document)
    fund_path.write_bytes(payload)
    manifest_path = release_dir / "manifest.json"
    manifest_document = json.loads(manifest_path.read_text())
    for entry in manifest_document["files"]:
        entry["bytes"] = len(payload)
        entry["sha256"] = hashlib.sha256(payload).hexdigest()
    manifest_path.write_text(json.dumps(manifest_document, indent=2) + "\n")
    return release_dir




# ---------------------------------------------------------------------------
# No unregistered skips.
#
# Eleven tests can only run against data a developer machine has and CI does not:
# the mirrored live release (`pnpm pages:mirror`, ~2.3 MB, deliberately not
# committed) and one built release under `artifacts/`. Those may skip, and only
# those, and only with a reason registered below. Any other skip stops the run —
# whatever mechanism produced it: a `skipif` mark (bool or string condition), an
# unconditional `skip` mark, `pytest.importorskip`, or a bare `pytest.skip` inside a
# test body.
#
# Why this exists: the required `checks` job reported "1369 passed, 11 skipped"
# while a local run reported "1379 passed, 1 skipped", and nothing recorded which
# eleven they were or why (task T-0003). The first version of this hook only
# inspected decidable `skipif` marks, so `importorskip` and `pytest.skip` still
# exited 0 — caught in review, fixed here by also failing the session on any
# observed skip whose reason is not registered.
# ---------------------------------------------------------------------------

SKIP_ALLOWLIST = (
    "mirrored release not present at ",
    "no built release on this machine",
)


def _allowed(reason: str) -> bool:
    """A reason must *begin* with a registered phrase — containing one is not enough."""
    return any(reason.startswith(prefix) for prefix in SKIP_ALLOWLIST)


def _registered() -> str:
    return " | ".join(repr(prefix) for prefix in SKIP_ALLOWLIST)


def _reason_text(report) -> str:
    """The skip reason as the marker wrote it, without pytest's own decoration."""
    reason = report.longrepr
    if isinstance(reason, tuple) and len(reason) == 3:
        reason = reason[2]
    text = " ".join(str(reason).split())
    for prefix in ("Skipped: ", "skipped: "):
        if text.startswith(prefix):
            text = text[len(prefix):]
    return text.strip()


def pytest_collection_modifyitems(config, items):
    """Stop before the run when a mark can never be satisfied for an unregistered reason."""
    for item in items:
        marks = list(item.iter_markers(name="skipif")) + list(item.iter_markers(name="skip"))
        for mark in marks:
            condition = True
            if mark.name == "skipif":
                if not mark.args:
                    continue
                condition = mark.args[0]
                if isinstance(condition, str):
                    continue  # pytest evaluates the expression; the session-end check covers it
                condition = bool(condition)
            reason = mark.kwargs.get("reason") or (mark.args[1] if len(mark.args) > 1 else "")
            if condition and not _allowed(str(reason)):
                raise pytest.UsageError(
                    f"{item.nodeid} would skip for an unregistered reason: {str(reason)!r}. "
                    f"Registered reasons begin with: {_registered()}. Add a new one to "
                    "SKIP_ALLOWLIST in tests/conftest.py deliberately, with a comment saying "
                    "what data it needs and why the gate cannot have it."
                )


def pytest_sessionfinish(session, exitstatus):
    """Fail the session when anything skipped for an unregistered reason at runtime.

    This is the half a collection-time hook cannot see: `pytest.skip()`,
    `pytest.importorskip()` and string `skipif` conditions only decide during the run.
    """
    offenders = [
        (report.nodeid, _reason_text(report))
        for report in (session.config.pluginmanager.get_plugin("terminalreporter").stats.get("skipped") or [])
        if not _allowed(_reason_text(report))
    ]
    if not offenders:
        return
    reporter = session.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.section("unregistered skips (the gate is smaller than it looks)")
        for nodeid, reason in offenders:
            reporter.write_line(f"  {nodeid}\n    {reason}")
        reporter.write_line(f"  registered reasons begin with: {_registered()}")
    session.exitstatus = 1


def pytest_terminal_summary(terminalreporter):
    """Print every skip taken, by name: anonymous `s` characters prove nothing."""
    skipped = terminalreporter.stats.get("skipped") or []
    if not skipped:
        return
    terminalreporter.section("registered skips (data this gate cannot have)")
    for report in skipped:
        terminalreporter.write_line(f"  {report.nodeid}\n    {_reason_text(report)}")
