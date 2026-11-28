"""The objects a browser reads: shards, catalogue, and the reverse index.

These are the files a visitor's browser fetches, so each test here is about a
consumer's assumption rather than an internal detail: a shard must name the release
it belongs to, a company shard must be the reverse of the fund documents, and the
pointer document must describe the bytes next to it.
"""

from __future__ import annotations

import hashlib
import json

import pytest

from pipeline import catalogue, release, validate
from pipeline.artifact import canonical_bytes
from tests.conftest import company_records, fund_document, write_company_record, write_release


def test_shard_is_the_first_letter_and_underscore_for_the_rest():
    assert catalogue.shard_for("VOO") == "V"
    assert catalogue.shard_for("voo") == "V"
    assert catalogue.shard_for("1234") == catalogue.SHARD_OTHER
    assert catalogue.shard_for("-ABC") == catalogue.SHARD_OTHER
    assert catalogue.shard_for("") == catalogue.SHARD_OTHER


def test_index_shards_are_grouped_and_carry_the_release():
    files = [
        {"path": "funds/VOO.json", "bytes": 10, "sha256": "a" * 64},
        {"path": "funds/VTI.json", "bytes": 11, "sha256": "b" * 64},
        {"path": "funds/QQQ.json", "bytes": 12, "sha256": "c" * 64},
        {"path": "manifest.json", "bytes": 13, "sha256": "d" * 64},
    ]
    shards = catalogue.index_shards("2026-10-30.1", files)
    assert sorted(shards) == ["Q", "V"]
    assert sorted(shards["V"]["funds"]) == ["VOO", "VTI"]
    assert shards["V"]["funds"]["VTI"] == {"bytes": 11, "sha256": "b" * 64}
    assert shards["V"]["as_of"] == "2026-10-30.1"
    # A file that is not a fund is not in a fund shard.
    assert "manifest.json" not in json.dumps(shards)


def test_catalogue_entries_are_five_positional_fields():
    """The fifth position is the fund's own filed net assets, in whole dollars.

    The directory orders the page by it (operator's instruction, 2026-11-02), and the
    number is the same one the filing supplies for the weight maths — not a vendor
    AUM and not a second read of EDGAR. ``None`` is a row the release could not size,
    and it must stay distinguishable from ``0``.
    """
    document = catalogue.catalogue_object(
        "2026-10-30.1",
        [
            {
                "ticker": "VOO",
                "name": "Vanguard 500 Index Fund",
                "issuer": "Vanguard",
                "etf": True,
                "coverage_pct": 96.7,
                "net_assets": 1_500_000_000_000,
            },
            {
                "ticker": "NOSIZE",
                "name": "A Fund Whose Filing Reported No Net Assets",
                "issuer": "A Trust",
                "etf": False,
                "coverage_pct": 60.0,
            },
        ],
        etf_classifier="name_rule_v1",
    )
    assert document["funds"]["VOO"] == [
        "Vanguard 500 Index Fund",
        "Vanguard",
        1,
        96.7,
        1_500_000_000_000,
    ]
    # Absence stays valid and is published as null, never as a zero that would sort
    # the fund beside an empty one.
    assert document["funds"]["NOSIZE"][4] is None
    # The flag is a test, not a fact, so the release names the test.
    assert document["etf_classifier"] == "name_rule_v1"


def test_alias_object_maps_classes_to_a_published_ticker():
    document = catalogue.alias_object(
        "2026-10-30.1", {"VFIAX": "VOO", "VFINX": "VOO", "VTSAX": "VTI"}
    )
    assert document == {
        "as_of": "2026-10-30.1",
        "targets": {"VFIAX": "VOO", "VFINX": "VOO", "VTSAX": "VTI"},
    }
    # Sorted, so two builds of the same input are byte-identical.
    assert list(document["targets"]) == sorted(document["targets"])


def test_company_shards_are_the_reverse_of_the_documents():
    document = fund_document()
    index, shards = catalogue.company_objects("2026-10-30.1", [document])

    holders: dict[str, dict[str, int]] = {}
    for holding in document["holdings"]:
        company_id = holding.get("company_id")
        if not company_id or holding["weight_bp"] == 0:
            continue
        holders.setdefault(company_id, {})[document["ticker"]] = (
            holders.setdefault(company_id, {}).get(document["ticker"], 0)
            + holding["weight_bp"]
        )

    assert {row[0] for row in index["companies"]} == set(holders)
    for company_id, funds in holders.items():
        shard = shards[company_id]
        assert dict(shard["funds"]) == funds
        assert shard["as_of"] == "2026-10-30.1"
        assert shard["company_id"] == company_id
        # Sorted by weight, largest first, so the UI does not have to.
        weights = [weight for _ticker, weight in shard["funds"]]
        assert weights == sorted(weights, reverse=True)


def test_two_holdings_of_one_company_in_one_fund_are_summed():
    document = fund_document()
    # The fixture holds one company twice: equity and a derivative line.
    duplicated = document["holdings"][0]
    document["holdings"].append({**duplicated, "weight_bp": 5, "asset_cat": "derivative"})
    _index, shards = catalogue.company_objects("2026-10-30.1", [document])
    shard = shards[duplicated["company_id"]]
    assert len(shard["funds"]) == 1
    assert shard["funds"][0][1] == duplicated["weight_bp"] + 5


def test_write_release_objects_is_deterministic(tmp_path):
    first = write_release(tmp_path / "a", [fund_document()])
    second = write_release(tmp_path / "b", [fund_document()])
    for relative in ("release.json", "tickers.json", "catalogue.json", "companies/index.json"):
        assert (first / relative).read_bytes() == (second / relative).read_bytes(), relative


def test_release_descriptor_describes_the_bytes_beside_it(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    descriptor = json.loads((release_dir / "release.json").read_text())
    assert descriptor["kind"] == "release"
    assert descriptor["schema_version"] == 2
    assert descriptor["objects"]["tickers"]["bytes"] == (release_dir / "tickers.json").stat().st_size
    assert descriptor["objects"]["companies"]["count"] == len(company_records(release_dir))
    assert descriptor["objects"]["fund_index"]["shards"] == ["T"]
    # The packed layout (ADR-0031 + its 2026-11-28 amendment): the pointer describes one
    # small index object, and the 512 per-shard hashes live inside it — the pointer is fetched
    # on every page load, so inline entries would cost it ~77 kB raw.
    entry = descriptor["objects"]["companies"]["shards"]
    assert set(entry) == {"path", "bytes", "sha256"}, "the pointer carries one object entry"
    assert entry["path"] == "companies/shards.json"
    index_path = release_dir / entry["path"]
    index_body = index_path.read_bytes()
    assert entry["bytes"] == len(index_body)
    assert entry["sha256"] == hashlib.sha256(index_body).hexdigest()
    index = json.loads(index_body)
    assert index["kind"] == "company_shard_index"
    assert index["schema_version"] == 1
    assert index["as_of"] == release_dir.name
    assert index["prefix"] == "companies/s/"
    assert index["count"] == 512
    assert index["files"], "the fixture release publishes at least one packed shard"
    for key, shard_entry in index["files"].items():
        path = release_dir / "companies" / "s" / f"{key}.json"
        body = path.read_bytes()
        assert shard_entry["bytes"] == len(body)
        assert shard_entry["sha256"] == hashlib.sha256(body).hexdigest()
    # The per-company files are not written by the packed layout.
    assert not list((release_dir / "companies").glob("c_*.json"))


def test_company_shard_keys_are_pinned_across_the_pipeline_and_the_web():
    """The same ids must land in the same shard in Python and TypeScript.

    Hand-computed in each language from ``int(sha256(id), 16) % 512``; the web test
    pins the identical pairs (``web/lib/data.test.ts``), so a change to either
    implementation fails one side of the contract.
    """
    assert catalogue.company_shard_for("c_0000320193") == "1f5"
    assert catalogue.company_shard_for("c_0000102909") == "01d"
    assert catalogue.company_shard_for("l_0000abcdef012345") == "0e2"
    assert catalogue.company_shard_for("f_0123456789abcdef") == "0da"
    assert catalogue.company_shard_for("c_0000001750") == "0e6"
    assert catalogue.company_shard_for("c_0000789019") == "182"


def test_validator_rejects_a_stale_company_record(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    records = company_records(release_dir)
    company_id = sorted(records)[0]
    record = json.loads(json.dumps(records[company_id]))
    record["funds"][0][1] += 1
    write_company_record(release_dir, company_id, record)
    assert validate.validate(release_dir) == 1


def test_a_dual_write_release_validates_and_warns_about_the_extra_layout(tmp_path, capsys):
    """The rollout's one dual-write night is a valid release (a warning), not a failure."""
    release_dir = write_release(tmp_path, [fund_document()], company_layout="both")
    assert list((release_dir / "companies").glob("c_*.json"))  # both layouts written
    assert validate.validate(release_dir) == 0
    assert "dual-write release" in capsys.readouterr().out


def test_a_partial_dual_write_release_fails(tmp_path):
    """One stray per-company file is not a transition release, and buys no exemption."""
    release_dir = write_release(tmp_path, [fund_document()])
    (release_dir / "companies" / "c_0000320193.json").write_text("{}")
    assert validate.validate(release_dir) == 1


def test_the_pointer_stays_small_because_the_shard_hashes_live_in_the_index(tmp_path):
    """The regression this shape exists for: 512 inline entries made every page load heavier.

    `release.json` is served `no-cache` and read before anything else, so its size is a page
    weight, not a detail. The pointer must describe the index, never the shards.
    """
    for layout in ("shards", "both"):
        release_dir = write_release(
            tmp_path / layout, [fund_document()], company_layout=layout
        )
        descriptor = json.loads((release_dir / "release.json").read_text())
        entry = descriptor["objects"]["companies"]["shards"]
        assert set(entry) == {"path", "bytes", "sha256"}
        assert entry["path"] == catalogue.COMPANY_SHARD_INDEX
        # The real guard: the pointer itself stays small. The inline shape made the same
        # fixture's release.json one entry per shard bigger (78 kB at production width).
        assert len((release_dir / "release.json").read_bytes()) < 4096


def test_validator_rejects_a_non_string_shard_prefix(tmp_path):
    """A malformed prefix must be a report, not a TypeError inside the validator.

    The validator joins the prefix to build a shard path, so a value that is not the
    contract's string has to be refused before the join.
    """
    release_dir = write_release(tmp_path, [fund_document()])
    index_path = release_dir / catalogue.COMPANY_SHARD_INDEX
    index = json.loads(index_path.read_text())
    index["prefix"] = None
    index_body = catalogue.compact_bytes(index)
    index_path.write_bytes(index_body)
    descriptor_path = release_dir / "release.json"
    descriptor = json.loads(descriptor_path.read_text())
    descriptor["objects"]["companies"]["shards"] = {
        "path": catalogue.COMPANY_SHARD_INDEX,
        "bytes": len(index_body),
        "sha256": hashlib.sha256(index_body).hexdigest(),
    }
    descriptor_path.write_bytes(canonical_bytes(descriptor))
    assert validate.validate(release_dir) == 1


def test_validator_rejects_a_shards_block_that_is_not_an_object(tmp_path):
    """Present but malformed is not absent: the web would refuse every company page."""
    release_dir = write_release(tmp_path, [fund_document()], company_layout="both")
    descriptor_path = release_dir / "release.json"
    descriptor = json.loads(descriptor_path.read_text())
    descriptor["objects"]["companies"]["shards"] = ["not", "an", "object"]
    descriptor_path.write_bytes(canonical_bytes(descriptor))
    assert validate.validate(release_dir) == 1


def test_validator_rejects_a_wrong_index_count(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    index_path = release_dir / catalogue.COMPANY_SHARD_INDEX
    index = json.loads(index_path.read_text())
    index["count"] = 511
    index_body = catalogue.compact_bytes(index)
    index_path.write_bytes(index_body)
    descriptor_path = release_dir / "release.json"
    descriptor = json.loads(descriptor_path.read_text())
    descriptor["objects"]["companies"]["shards"] = {
        "path": catalogue.COMPANY_SHARD_INDEX,
        "bytes": len(index_body),
        "sha256": hashlib.sha256(index_body).hexdigest(),
    }
    descriptor_path.write_bytes(canonical_bytes(descriptor))
    assert validate.validate(release_dir) == 1


def test_read_release_refuses_a_shard_that_disagrees_with_the_index(tmp_path):
    from pipeline import release as release_mod

    release_dir = write_release(tmp_path, [fund_document()])
    shard = next((release_dir / "companies" / "s").glob("*.json"))
    shard.write_bytes(shard.read_bytes() + b" ")
    with pytest.raises(release_mod.ReleaseError):
        release_mod.read_release(release_dir)


def test_read_release_refuses_an_extra_shard_file(tmp_path):
    from pipeline import release as release_mod

    release_dir = write_release(tmp_path, [fund_document()])
    (release_dir / "companies" / "s" / "1ff.json").write_text("{}")
    with pytest.raises(release_mod.ReleaseError):
        release_mod.read_release(release_dir)


def test_read_release_refuses_a_shard_index_that_disagrees_with_the_pointer(tmp_path):
    from pipeline import release as release_mod

    release_dir = write_release(tmp_path, [fund_document()])
    index_path = release_dir / catalogue.COMPANY_SHARD_INDEX
    index_path.write_bytes(index_path.read_bytes() + b" ")
    with pytest.raises(release_mod.ReleaseError):
        release_mod.read_release(release_dir)


def test_validator_rejects_a_missing_shard_index(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    (release_dir / catalogue.COMPANY_SHARD_INDEX).unlink()
    assert validate.validate(release_dir) == 1


def test_validator_rejects_a_missing_shard_file(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    next((release_dir / "companies" / "s").glob("*.json")).unlink()
    assert validate.validate(release_dir) == 1


def test_validator_rejects_a_shard_whose_bytes_disagree_with_the_descriptor(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    path = next((release_dir / "companies" / "s").glob("*.json"))
    path.write_bytes(path.read_bytes() + b" ")
    assert validate.validate(release_dir) == 1


def test_validator_rejects_a_company_at_the_wrong_shard_key(tmp_path):
    """The placement rule is the one that matters if the two languages ever drift.

    Move a real shard to `000`, relabel it and its descriptor entry, and repair the hashes:
    only the placement check can fire, which is what makes the failure attributable.
    """
    release_dir = write_release(tmp_path, [fund_document()])
    source = release_dir / "companies" / "s" / "1f5.json"
    target = release_dir / "companies" / "s" / "000.json"
    document = json.loads(source.read_text())
    document["shard"] = "000"
    body = catalogue.compact_bytes(document)
    target.write_bytes(body)
    source.unlink()
    index_path = release_dir / catalogue.COMPANY_SHARD_INDEX
    index = json.loads(index_path.read_text())
    index["files"].pop("1f5", None)
    index["files"]["000"] = {"bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()}
    index_body = catalogue.compact_bytes(index)
    index_path.write_bytes(index_body)
    descriptor = json.loads((release_dir / "release.json").read_text())
    descriptor["objects"]["companies"]["shards"] = {
        "path": catalogue.COMPANY_SHARD_INDEX,
        "bytes": len(index_body),
        "sha256": hashlib.sha256(index_body).hexdigest(),
    }
    (release_dir / "release.json").write_bytes(canonical_bytes(descriptor))
    assert validate.validate(release_dir) == 1


def test_validator_rejects_an_empty_shard(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    document = {
        "schema_version": 1,
        "kind": "company_shard",
        "as_of": release_dir.name,
        "shard": "1ff",
        "companies": {},
    }
    body = catalogue.compact_bytes(document)
    target = release_dir / "companies" / "s" / "1ff.json"
    target.write_bytes(body)
    index_path = release_dir / catalogue.COMPANY_SHARD_INDEX
    index = json.loads(index_path.read_text())
    index["files"]["1ff"] = {"bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()}
    index_body = catalogue.compact_bytes(index)
    index_path.write_bytes(index_body)
    descriptor = json.loads((release_dir / "release.json").read_text())
    descriptor["objects"]["companies"]["shards"] = {
        "path": catalogue.COMPANY_SHARD_INDEX,
        "bytes": len(index_body),
        "sha256": hashlib.sha256(index_body).hexdigest(),
    }
    (release_dir / "release.json").write_bytes(canonical_bytes(descriptor))
    assert validate.validate(release_dir) == 1


def test_a_shards_only_release_over_the_file_budget_fails(tmp_path, monkeypatch):
    release_dir = write_release(tmp_path, [fund_document()])
    monkeypatch.setattr(validate, "MAX_RELEASE_FILES", 3)
    assert validate.validate(release_dir) == 1


def test_a_dual_write_release_is_exempt_from_the_file_budget(tmp_path, monkeypatch):
    release_dir = write_release(tmp_path, [fund_document()], company_layout="both")
    monkeypatch.setattr(validate, "MAX_RELEASE_FILES", 3)
    assert validate.validate(release_dir) == 0


def test_validator_rejects_a_ticker_list_that_omits_a_fund(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    tickers = json.loads((release_dir / "tickers.json").read_text())
    tickers["tickers"] = []
    (release_dir / "tickers.json").write_text(json.dumps(tickers, indent=2) + "\n")
    assert validate.validate(release_dir) == 1


def test_validator_rejects_a_descriptor_that_points_at_another_manifest(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    descriptor = json.loads((release_dir / "release.json").read_text())
    descriptor["objects"]["manifest"]["sha256"] = "0" * 64
    (release_dir / "release.json").write_text(json.dumps(descriptor, indent=2) + "\n")
    assert validate.validate(release_dir) == 1


def test_release_without_a_descriptor_is_refused(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    (release_dir / "release.json").unlink()
    with pytest.raises(release.ReleaseError):
        release.read_release(release_dir)


def test_read_release_returns_every_published_object(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    manifest, objects, descriptor = release.read_release(release_dir)
    published = {relative for relative, _body, _digest in objects}
    on_disk = {
        path.relative_to(release_dir).as_posix()
        for path in release_dir.rglob("*")
        if path.is_file() and path.name not in release.NOT_PUBLISHED
    }
    assert published == on_disk
    assert objects[0][0] == "release.json"
    assert descriptor["as_of"] == manifest["as_of"]


def test_read_release_refuses_a_descriptor_hash_mismatch(tmp_path):
    release_dir = write_release(tmp_path, [fund_document()])
    descriptor = json.loads((release_dir / "release.json").read_text())
    descriptor["objects"]["catalogue"]["sha256"] = "f" * 64
    (release_dir / "release.json").write_text(json.dumps(descriptor, indent=2) + "\n")
    with pytest.raises(release.ReleaseError):
        release.read_release(release_dir)
