"""Publish a built release to R2, in the order that keeps a failure invisible.

The sequence is fixed by `data-contract-and-release` §4 and `cloudflare-workers-r2-deploy` §6:

1. read the release manifest and refuse to continue if a local file's hash disagrees with it;
2. upload the release objects under an immutable path;
3. **verify each one the way a browser will fetch it** — public URL, sha256, cache headers, CORS;
4. only then write the pointer, because a pointer that moves before the objects exist is a broken site;
5. report what the live pointer still says, so "did this publish?" is answered by the run, not by memory.

Day 2 rehearses the whole sequence against a non-live prefix (`staging/latest`): the objects are
real and the pointer is real, but nothing the app reads has changed. Writing `latest/` is a
production action and needs `--allow-live`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import time
import os
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import asdict, dataclass, field
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from . import catalogue, paths
from .cost_ceilings import (
    CostCeilingError,
    guard_day,
    guard_release,
    guard_window,
    upload_is_scheduled,
    window_ceiling,
)
from .r2 import IMMUTABLE, NO_CACHE, Credentials, PublicReader, R2Client, R2Error
from .sigv4 import EMPTY_PAYLOAD_SHA256  # noqa: F401  (re-exported for tests that stub signing)

LIVE_POINTER = "latest/release.json"
DEFAULT_POINTER_PREFIX = "staging/latest"
#: The pointer object name. It changed with the schema: see `upload_release`.
DEFAULT_POINTER_NAME = "release.json"
DEFAULT_PUBLIC_BASE = "https://data.unpackfund.com"
DEFAULT_ORIGIN = "http://localhost:3000"
#: The R2 bucket that holds releases: a **bucket name**, not a Worker binding. The Worker
#: that serves the site has no `r2_buckets` binding and reads the artifacts over HTTPS from
#: the data host, so `R2_BUCKET` here is an S3 client argument. Overridable by env var so a
#: test bucket can never reach the real one; CI passes nothing (an unset secret arrives as
#: ""), so the default has to survive an empty string — see `credentials_from_env`.
DEFAULT_BUCKET = "unpackfund-artifacts"

#: Objects in flight during an upload. R2 tolerates far more; 8 keeps a failure
#: attributable and the public read-back honest.
DEFAULT_CONCURRENCY = 8


_RELEASE_ID_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})(?:\.(\d+))?$")


def _release_sort_key(release_id: str) -> tuple[int, tuple[date, int] | str]:
    """Chronological + numeric suffix key so ``2026-11-28.10`` sorts after ``2026-11-28.9``."""
    match = _RELEASE_ID_RE.match(release_id)
    if match is not None:
        year, month, day, counter = match.groups()
        try:
            return (1, (date(int(year), int(month), int(day)), int(counter or 0)))
        except ValueError:
            pass
    return (0, release_id)


class ReleaseError(RuntimeError):
    """A release that must not be published as it stands."""


@dataclass
class UploadedObject:
    key: str
    size: int
    sha256: str
    etag: str
    cache_control: str
    verified: bool = False
    allow_origin: str | None = None
    problem: str | None = None


@dataclass
class UploadReport:
    release: str
    prefix: str
    pointer_key: str
    public_base: str
    objects: list[UploadedObject] = field(default_factory=list)
    pointer: UploadedObject | None = None
    live_pointer_status: int | None = None
    live_pointer_release: str | None = None
    #: Set when the plain pointer URL and a cache-busted one disagree, which is the
    #: edge's negative cache talking, not the release.
    live_pointer_edge: str | None = None
    dry_run: bool = False
    #: Set when the pointer already names identical content, so nothing was written. The
    #: comparison is `content_fingerprint`, which ignores `as_of`/`generated_at`/the git sha:
    #: two builds of the same filings publish the same bytes, and re-uploading them under a
    #: new id is 22,357 Class A operations for no change.
    unchanged: bool = False
    #: Objects already published under `releases/<as_of>/` today, including this release's.
    day_objects: int | None = None
    #: Class A operations this billing period including this release, from the ledger.
    window_objects: int | None = None
    #: Scheduled nights still to run in the period, counting tonight's.
    window_nights_left: int | None = None
    #: The period total at its end if every remaining night matches the ledger's last size.
    window_projected: int | None = None
    #: Class A operations held under the line for the remaining scheduled nights; 0 on the
    #: scheduled nightly itself, which is the run the reserve protects.
    window_reserve: int | None = None
    #: True when `GITHUB_EVENT_NAME` said this upload was the scheduled nightly.
    scheduled: bool | None = None
    started_at: str = ""
    finished_at: str = ""

    @property
    def total_bytes(self) -> int:
        return sum(item.size for item in self.objects) + (self.pointer.size if self.pointer else 0)

    @property
    def failures(self) -> list[str]:
        problems = [f"{item.key}: {item.problem}" for item in self.objects if item.problem]
        if self.pointer and self.pointer.problem:
            problems.append(f"{self.pointer.key}: {self.pointer.problem}")
        return problems


# -- environment -------------------------------------------------------------
def load_env(explicit: Path | None = None) -> list[str]:
    """Populate `os.environ` from the workspace `.env`; return the names loaded.

    Existing environment variables win, so CI secrets and an explicit
    `R2_ENDPOINT=… pnpm release:upload` both behave as expected. Values are never
    returned, printed, or logged — only names.
    """
    candidates = [explicit] if explicit else paths.env_file_candidates()
    for candidate in candidates:
        if candidate and candidate.is_file():
            loaded = []
            for raw in candidate.read_text(encoding="utf-8").splitlines():
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                name, _, value = line.partition("=")
                name = name.strip()
                value = value.strip().strip('"').strip("'")
                if name and name not in os.environ:
                    os.environ[name] = value
                    loaded.append(name)
            return loaded
    return []


def credentials_from_env() -> tuple[Credentials, str, str]:
    missing = [
        name
        for name in ("R2_ENDPOINT", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
        if not os.environ.get(name)
    ]
    if missing:
        raise ReleaseError(
            "missing credential(s): "
            + ", ".join(missing)
            + " — put them in the workspace .env (names in .env.example) or export them"
        )
    credentials = Credentials(
        access_key_id=os.environ["R2_ACCESS_KEY_ID"],
        secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
    )
    # `R2_BUCKET` is optional, and CI passes it as an empty string when the secret is
    # unset — `or` rather than a `get` default, because "" is a present key.
    return credentials, os.environ["R2_ENDPOINT"], os.environ.get("R2_BUCKET") or DEFAULT_BUCKET


# -- planning ----------------------------------------------------------------
def sha256_hex(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()


#: Written by the build for humans and for the next build, never published.
NOT_PUBLISHED = {"build-summary.json", "upload-report.json"}


#: How deep a descriptor block may nest before the walk refuses to follow it. Three
#: is one more than any shape uses (``benchmarks.files.TEST``), so a deeper tree is a
#: mistake rather than a future feature.
MAX_DESCRIPTOR_DEPTH = 3


def _described_objects(
    name: str, descriptor: object, depth: int = 0
) -> list[tuple[str, dict]]:
    """Every ``{path, bytes, sha256}`` entry a descriptor block describes.

    Three shapes exist: a single object (``tickers``, ``catalogue``, ``manifest``), a
    family keyed by ticker (``benchmarks.files``), and a single object *inside* a
    family block (``companies.countries``, beside ``companies.index``). The walk is
    therefore recursive: the point of listing a hash in the descriptor is that
    somebody compares it, and an entry nothing reads is a hash published for nobody —
    which is what the two-shape version silently did for the ``companies`` block.
    """
    if not isinstance(descriptor, dict) or depth > MAX_DESCRIPTOR_DEPTH:
        return []
    if isinstance(descriptor.get("path"), str):
        return [(name, descriptor)]
    found: list[tuple[str, dict]] = []
    for key, child in descriptor.items():
        if isinstance(child, dict):
            found.extend(_described_objects(f"{name}.{key}", child, depth + 1))
    return found


def _verify_company_shard_index(
    digests: dict[str, tuple[bytes, str]], release_document: dict
) -> None:
    """Resolve the packed-shard index to the shard files it names, and verify each one.

    `release.json` describes `companies/shards.json` like any other object — the generic walk
    checks that one — and the 512 per-shard hashes live inside it so the pointer stays small.
    This is the one place that follows the indirection, so a shard whose bytes disagree with
    the release is refused before the first `PutObject` rather than in a browser.
    """
    companies_block = (release_document.get("objects") or {}).get("companies") or {}
    if "shards" in companies_block and not isinstance(companies_block.get("shards"), dict):
        raise ReleaseError("release.json objects.companies.shards is not an object")
    block = companies_block.get("shards")
    if not isinstance(block, dict) or not isinstance(block.get("path"), str):
        return
    index_bytes = digests.get(block["path"])
    if index_bytes is None:
        return  # the generic walk already refused a described object that is absent
    try:
        index = json.loads(index_bytes[0])
    except ValueError as error:
        raise ReleaseError(f"{block['path']} is not JSON ({error})") from error
    if not isinstance(index, dict):
        raise ReleaseError(f"{block['path']} is not a JSON object")
    prefix = catalogue.COMPANY_SHARD_PREFIX
    files = index.get("files")
    if (
        index.get("kind") != "company_shard_index"
        or index.get("schema_version") != catalogue.COMPANY_SHARD_INDEX_SCHEMA_VERSION
        or index.get("as_of") != release_document.get("as_of")
        or index.get("prefix") != prefix
        or index.get("count") != catalogue.COMPANY_SHARD_COUNT
        or not isinstance(files, dict)
    ):
        raise ReleaseError(f"{block['path']} is not this release's shard index")
    described = {f"{prefix}{key}.json" for key in files}
    on_disk = {
        relative
        for relative in digests
        if relative.startswith(prefix) and relative.endswith(".json")
    }
    if on_disk != described:
        raise ReleaseError(
            f"{block['path']}: the release's shard files are not the described set "
            f"(missing {sorted(described - on_disk)[:3]}, extra {sorted(on_disk - described)[:3]})"
        )
    for key, entry in files.items():
        relative = f"{prefix}{key}.json"
        if relative not in digests:
            raise ReleaseError(f"{block['path']} names {relative}, which is not in the release")
        shard_body, digest = digests[relative]
        if (
            not isinstance(entry, dict)
            or entry.get("sha256") != digest
            or entry.get("bytes") != len(shard_body)
        ):
            raise ReleaseError(
                f"{block['path']}: {relative} does not match the index; rebuild the release"
            )


def read_release(
    release: Path,
) -> tuple[dict, list[tuple[str, bytes, str]], dict]:
    """Load the manifest and every byte the release publishes, refusing disagreement.

    Day 4 published exactly the files ``manifest.files`` listed. A release now also
    carries the catalogue objects (``catalogue.py``) and the reverse X-Ray shards,
    which are too numerous to enumerate in the manifest — enumerating 5,179 company
    shards would put the inventory back on the wire. So the directory is the
    inventory and the manifest is the cross-check: every fund file it names must
    hash to what it says, and nothing in the directory may be a directory, a
    symlink, or a file the build did not write.
    """
    manifest_path = release / "manifest.json"
    if not manifest_path.is_file():
        raise ReleaseError(f"{release} has no manifest.json")
    manifest_bytes = manifest_path.read_bytes()
    manifest = json.loads(manifest_bytes)

    if manifest.get("as_of") != release.name:
        raise ReleaseError(
            f"manifest as_of is {manifest.get('as_of')!r} but the directory is {release.name!r}; "
            "the published path is derived from as_of, so they must agree"
        )
    release_path = release / "release.json"
    if not release_path.is_file():
        raise ReleaseError(f"{release} has no release.json; rebuild the release")
    release_document = json.loads(release_path.read_bytes())
    if release_document.get("kind") != "release":
        raise ReleaseError(f"release.json kind is {release_document.get('kind')!r}, expected 'release'")

    digests: dict[str, tuple[bytes, str]] = {}
    for path in sorted(release.rglob("*")):
        if not path.is_file() or path.is_symlink():
            continue
        relative = path.relative_to(release).as_posix()
        if relative in NOT_PUBLISHED:
            continue
        body = path.read_bytes()
        digests[relative] = (body, sha256_hex(body))

    for entry in manifest.get("files") or []:
        relative = entry.get("path") or ""
        if relative not in digests:
            raise ReleaseError(f"{relative}: named by the manifest but absent from {release}")
        body, digest = digests[relative]
        if digest != entry.get("sha256"):
            raise ReleaseError(
                f"{relative}: local sha256 {digest[:12]}… does not match the manifest "
                f"({str(entry.get('sha256'))[:12]}…); rebuild the release"
            )
        if len(body) != entry.get("bytes"):
            raise ReleaseError(f"{relative}: {len(body)} bytes on disk, manifest says {entry.get('bytes')}")

    # The release descriptor must describe the bytes next to it, or the pointer
    # would publish a claim the release does not support.
    for name, descriptor in (release_document.get("objects") or {}).items():
        for label, entry in _described_objects(name, descriptor):
            relative = entry["path"]
            if relative not in digests:
                raise ReleaseError(
                    f"release.json objects.{label} names {relative}, which is not in the release"
                )
            body, digest = digests[relative]
            if digest != entry.get("sha256") or len(body) != entry.get("bytes"):
                raise ReleaseError(
                    f"release.json objects.{label}: {relative} does not match its descriptor; "
                    "rebuild the release"
                )

    _verify_company_shard_index(digests, release_document)

    order = ["release.json", "manifest.json"]
    objects: list[tuple[str, bytes, str]] = [
        (relative, *digests[relative]) for relative in order if relative in digests
    ]
    objects.extend(
        (relative, body, digest)
        for relative, (body, digest) in digests.items()
        if relative not in order
    )
    return manifest, objects, release_document


def guard_prefixes(prefix: str, pointer_prefix: str, allow_live: bool) -> None:
    """Refuse anything that would touch what the live site reads, unless told twice."""
    for name, value in (("--prefix", prefix), ("--pointer-prefix", pointer_prefix)):
        if value.strip("/").split("/")[0] == "latest" and not allow_live:
            raise ReleaseError(
                f"{name} {value!r} is under the live pointer prefix; publishing there is a production "
                "action — re-run with --allow-live when that is the intent"
            )
    if not prefix.strip("/"):
        raise ReleaseError("--prefix must not be empty")


# -- the release itself ------------------------------------------------------
def _refuse_rewrite(
    client, prefix: str, manifest: dict, *, manifest_sha256: str | None = None
) -> None:
    """Stop a second run from overwriting a published release with different bytes.

    Re-running the *same* release is a legitimate retry and stays allowed; publishing
    *different* content under a published id is the defect this exists to catch, because
    every consumer that read the first version would keep a mixture of the two.
    """
    key = f"{prefix}/manifest.json"
    existing = client.get(key) if _exists(client, key) else None
    if existing is None:
        return
    actual = sha256_hex(existing)
    expected_entry = manifest_sha256 or (manifest.get("self") or {}).get("sha256")
    if expected_entry and actual != expected_entry:
        raise ReleaseError(
            f"{prefix}/manifest.json is already published with sha256 {actual[:12]}… and this "
            f"build's manifest hashes to {expected_entry[:12]}… — a release id is immutable; "
            "allocate a new one with `python -m pipeline.release next-id`"
        )


def _exists(client, key: str) -> bool:
    """Is this key already stored? A write-only client cannot say, so it says no."""
    if getattr(client, "head", None) is None:
        return False
    try:
        return client.head(key) is not None
    except R2Error:
        return False


def next_release_id(client, prefix: str, as_of: str) -> str:
    """The first free ``<as_of>.<n>`` under ``releases/`` for this data date.

    A release id is published bytes with a name on them, so reusing one is not a
    retry, it is a rewrite: on 2026-10-30 a second CI run for the same data date
    reused `2026-10-30.1`, rewrote 14,275 keys, and the public verification then read
    the edge's copy of the *first* upload and reported 1,267 hash mismatches. The id
    has to be allocated from the store, which is the only place that knows what is
    already published.
    """
    date = as_of.strip("/")
    if not date:
        raise ReleaseError("as_of must be a release date like 2026-10-30")
    used: set[str] = set()
    for key in client.list_keys(f"releases/{date}"):
        parts = key.split("/")
        if len(parts) > 2 and parts[1].startswith(date):
            used.add(parts[1])
    taken = used | {date}
    suffix = 1
    while f"{date}.{suffix}" in taken:
        suffix += 1
    return f"{date}.{suffix}"


def content_fingerprint(manifest: dict, descriptor: dict) -> str:
    """A hash of what a release publishes, for one build of one code revision.

    It deliberately excludes the descriptor's `objects["manifest"]` entry — the hash of
    `manifest.json`, which carries `as_of` and `generated_at` — because including it would
    make every release id differ and the skip could never fire. What it does cover: every
    fund document's hash, every descriptor object that carries a hash (catalogue, tickers,
    aliases, companies index and countries, securities shards, benchmarks), and the code
    identity. Since ADR-0031 the packed company shards are hashed in their own index object
    (`companies/shards.json`), which the descriptor names, so they are covered indirectly like
    any other described object; what still appears only as a count is `index/*.json` and
    `companies/sizes.json`, which are a deterministic function of the fund documents and the
    code (invariant I5), and both are in the payload.

    Two releases with the same fingerprint publish the same bytes under a different name, and
    publishing the second costs one Class A operation per object for no change. The measured
    cause of the November 2026 overage: about sixteen extra releases in eighteen days.
    """
    # `objects["manifest"]` is the hash OF `manifest.json`, which carries `as_of` and
    # `generated_at` — including it would make every new release id differ, so the skip could
    # never fire. It is the one descriptor entry that must be left out.
    objects = {
        str(label): json.dumps(value, sort_keys=True)
        for label, value in (descriptor.get("objects") or {}).items()
        if label != "manifest"
    }
    payload = {
        "files": sorted(
            (str(entry.get("path")), str(entry.get("sha256"))) for entry in manifest.get("files") or []
        ),
        "objects": sorted(objects.items()),
        # `index/*.json` and `companies/sizes.json` are counted in the descriptor, not hashed,
        # so nothing here proves they are the same; the packed shards are covered through
        # `companies/shards.json`, whose hash the descriptor carries.
        # The build is deterministic (invariant I5, `pipeline.checks`), which makes them a
        # function of the fund documents and the code — and both are in this payload. A code
        # change therefore always fingerprints differently, which is the behaviour it should have.
        "code": [descriptor.get("schema_version"), descriptor.get("pipeline_git_sha")],
    }
    body = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(body).hexdigest()


def published_fingerprint(
    public: PublicReader, pointer_prefix: str, pointer_name: str
) -> tuple[str, str] | None:
    """`(as_of, content_fingerprint)` of the release a pointer names, or None.

    Two reads (the descriptor and the manifest) and both are Class B — reading is free
    under the 10M allowance, which is why this check is affordable where a listing is not.
    """
    key = f"{pointer_prefix.strip('/')}/{pointer_name}"
    # Cache-busted: this codebase records ~3 minutes of edge negative cache on the data host,
    # and a stale 200 naming an older pointer is the one direction that could suppress a real
    # upload. The manifest behind an immutable release path needs no such help.
    descriptor = _read_json(public, key, cache_bust=str(int(time.time())))
    if not descriptor or descriptor.get("kind") != "release":
        return None
    as_of = str(descriptor.get("as_of") or "").strip("/")
    if not as_of:
        return None
    manifest = _read_json(public, f"releases/{as_of}/manifest.json")
    if not manifest:
        return None
    return as_of, content_fingerprint(manifest, descriptor)


def _read_json(public: PublicReader, key: str, *, cache_bust: str | None = None) -> dict | None:
    """One published JSON object, or None when it is absent or not JSON — never an exception.

    The skip check must not turn a transient 404 into a failed upload: an unreadable pointer
    means "cannot prove it is unchanged", and the upload proceeds.
    """
    try:
        response = public.fetch(key, cache_bust=cache_bust)
    except Exception:  # noqa: BLE001 - a transport failure here must not block a publish
        return None
    if response.status != 200:
        return None
    try:
        document = json.loads(response.body)
    except ValueError:
        return None
    return document if isinstance(document, dict) else None


#: Where the period's Class A operations are counted. **Not** published data: the app never
#: reads it, it lives outside `releases/`, and it is the one mutable object besides the
#: pointer. The free allowance resets on the billing period, and the 2026-11-17 charge showed
#: that period is the account's anniversary (created 2026-10-28), not the calendar month.
USAGE_KEY = "ops/usage.json"
#: The day of the month the account's billing period turns over. The 2026-10-28 creation date is
#: the best-supported start: the 17th's charge rules out a calendar month, and a 10-29 start would
#: also fit, so the model can be a day out — which moves the line by a day, not by a factor.
PERIOD_START_DAY = 28
#: How long entries are kept. Two periods, so a boundary never prunes something still counted.
USAGE_KEEP_DAYS = 60


class UsageError(RuntimeError):
    """The usage ledger could not be read. Never treated as zero: unmeasurable is not free."""


def period_start(today: str) -> str:
    """The first day of the billing period containing `today` (an ISO date)."""
    day = date.fromisoformat(today)
    if day.day >= PERIOD_START_DAY:
        return date(day.year, day.month, PERIOD_START_DAY).isoformat()
    previous = date(day.year, day.month, 1) - timedelta(days=1)
    return date(previous.year, previous.month, PERIOD_START_DAY).isoformat()


def read_usage(public: PublicReader) -> list[dict]:
    """The usage ledger's entries.

    A **404 is zero** — a fresh bucket has no ledger yet, and the first upload must be able to
    start one. Anything else (a transport error, a 5xx, an unparseable body) raises: the whole
    point of this guard is that a period is accounted for, so a guard that cannot measure must
    stop the run rather than wave it through. That is the difference between this call and
    `_read_json`, which fails open because a missing pointer is harmless.
    """
    try:
        response = public.fetch(USAGE_KEY, cache_bust=str(int(time.time())))
    except Exception as error:  # noqa: BLE001 - any transport failure means "unknown", not "zero"
        raise UsageError(f"the usage ledger could not be read ({error})") from error
    if response.status == 404:
        return []
    if response.status != 200:
        raise UsageError(f"the usage ledger returned HTTP {response.status}")
    try:
        document = json.loads(response.body)
    except ValueError as error:
        raise UsageError(f"the usage ledger is not JSON ({error})") from error
    entries = document.get("entries") if isinstance(document, dict) else None
    if not isinstance(entries, list):
        raise UsageError("the usage ledger has no entries list")
    return list(entries)


def used_in_period(entries: list[dict], today: str) -> int:
    """Class A operations recorded since the billing period began."""
    start = period_start(today)
    return sum(
        int(entry.get("objects") or 0)
        for entry in entries
        if start <= str(entry.get("date") or "") <= today
    )


def write_usage(client, entries: list[dict], today: str) -> None:
    """Replace the ledger, keeping two periods of entries."""
    cutoff = (date.fromisoformat(today) - timedelta(days=USAGE_KEEP_DAYS)).isoformat()
    kept = [entry for entry in entries if str(entry.get("date") or "") >= cutoff]
    body = json.dumps({"entries": kept}, sort_keys=True, separators=(",", ":")).encode()
    client.put(USAGE_KEY, body, cache_control=NO_CACHE)


#: How recently the ledger must have recorded a release for its object count to stand in for a
#: nightly's. A stale row is not a size: the ledger was seeded on 2026-11-18 with 22 per-day
#: aggregates (1,063,061 operations in total), and a day aggregate is not one release.
RESERVE_LOOKBACK_DAYS = 7

#: A ledger row that names a release (``2026-11-18.9``), as opposed to a seed row. The seed's
#: ``objects`` is a day's total across every operation, so it must never size one night's
#: reserve even if the lookback window ever reaches it.
_RELEASE_ROW_ID = re.compile(r"^\d{4}-\d{2}-\d{2}(\.\d+)?$")


def period_end(today: str) -> str:
    """The last day of the billing period containing `today` (an ISO date).

    A period runs from the 28th of one month to the day before the 28th of the next, so this
    is a date calculation rather than `start + 30 days`: 2026-11-28..2026-12-27 is 30 nights,
    2026-12-28..2027-01-27 is 31, and February is neither.
    """
    start = date.fromisoformat(period_start(today))
    year, month = (start.year + 1, 1) if start.month == 12 else (start.year, start.month + 1)
    return (date(year, month, PERIOD_START_DAY) - timedelta(days=1)).isoformat()


def nights_left(today: str) -> int:
    """Scheduled nights still to run in this period, counting tonight's.

    On the first night of a 30-night period this is 30 (tonight plus 29); on the last it is 1.
    This is the multiplier the nightly reserve uses: it is how many writes still have to fit.
    A manual run *after* tonight's nightly therefore reserves one night more than is really
    left — the ledger has no event field to tell the two runs apart, and over-reserving can
    only refuse a dispatch that would still have fitted, which the plan's risk table accepts.
    """
    return (date.fromisoformat(period_end(today)) - date.fromisoformat(today)).days + 1


def last_release_size(entries: list[dict], today: str) -> int:
    """The object count of the most recent release the ledger recorded, or 0.

    0 means "no usable measurement" and the caller falls back to the release in hand: a row
    older than `RESERVE_LOOKBACK_DAYS` is not tonight's size, and the seed rows are daily
    totals rather than single releases.
    """
    cutoff = (date.fromisoformat(today) - timedelta(days=RESERVE_LOOKBACK_DAYS)).isoformat()
    measured = [
        entry
        for entry in entries
        if cutoff <= str(entry.get("date") or "") <= today
        and _RELEASE_ROW_ID.match(str(entry.get("id") or ""))
        and int(entry.get("objects") or 0) > 0
    ]
    if not measured:
        return 0
    latest = max(
        measured,
        key=lambda entry: (str(entry.get("date") or ""), str(entry.get("id") or "")),
    )
    return int(latest["objects"])


def window_projection(
    *,
    used: int,
    adding: int,
    nights_left: int,
    last_release_size: int,
    scheduled: bool,
) -> int:
    """The period's total at its end if every remaining night writes `last_release_size`.

    ``scheduled`` decides whether tonight's nightly is already counted in ``adding``: the
    scheduled run *is* tonight's, so the nights after it are ``nights_left - 1``. A manual
    run leaves all ``nights_left`` scheduled nights still to come — counting only the
    nights after today would understate the period by exactly one nightly, which is the
    direction that lets a dispatch look safer than it is.
    """
    nights_after = nights_left - 1 if scheduled else nights_left
    return used + adding + max(nights_after, 0) * last_release_size


def window_pace_line(
    *,
    used: int,
    adding: int,
    nights_left: int,
    last_release_size: int,
    scheduled: bool,
) -> str:
    """One readable line: spent, line, nights left, projected end-of-period total.

    Printed on every real upload and appended to the step summary (`write_step_summary`).
    The budget's failure mode is a refusal in a log nobody opens, so the pace is the warning
    that arrives while there is still room to act, and the refusal that follows names the
    same figures.
    """
    line = window_ceiling(used)
    after = used + adding
    projected = window_projection(
        used=used,
        adding=adding,
        nights_left=nights_left,
        last_release_size=last_release_size,
        scheduled=scheduled,
    )
    reserve = 0 if scheduled else nights_left * last_release_size
    parts = [
        f"pace: {after:,} / {line:,} Class A ops this billing period ({after / line:.1%})",
        f"{nights_left} night(s) left at {last_release_size:,} each",
        f"projected end-of-period {projected:,} ({projected / line:.1%})",
        "scheduled nightly" if scheduled else f"manual run: {reserve:,} held for the nightly",
    ]
    return " · ".join(parts)


def write_step_summary(text: str) -> bool:
    """Append one line to the run's step summary; never a reason for a publish to fail.

    `GITHUB_STEP_SUMMARY` exists only inside Actions, so locally this is a no-op. The line is
    the durable, operator-facing half of the pace report; a missing or unwritable file costs
    the line, not the release.
    """
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return False
    try:
        with open(path, "a", encoding="utf-8") as handle:
            handle.write(f"- {text}\n")
    except OSError:
        return False
    return True



def upload_release(
    release: Path,
    *,
    client: R2Client,
    public: PublicReader,
    prefix: str,
    pointer_prefix: str,
    origin: str | None = DEFAULT_ORIGIN,
    dry_run: bool = False,
    verify: bool = True,
    allow_live: bool = False,
    report_dir: Path | None = None,
    concurrency: int = DEFAULT_CONCURRENCY,
    progress_every: int = 500,
    pointer_name: str = DEFAULT_POINTER_NAME,
) -> UploadReport:
    manifest, objects, release_descriptor = read_release(release)
    guard_prefixes(prefix, pointer_prefix, allow_live)

    # Spend gate, before the first PutObject (ADR-0028). The bytes are the ones in
    # memory, not an estimate from the directory: crossing 10 GB-month or a million
    # Class A operations bills a whole extra unit, so a release that would cross the
    # line has to be refused here rather than discovered on an invoice. Dry runs pass
    # through the same gate so `--dry-run` reports what a real upload would do.
    guard_release(
        objects=len(objects),
        bytes=sum(len(body) for _relative, body, _digest in objects),
        release_id=str(manifest.get("as_of") or prefix),
    )

    prefix = prefix.strip("/")
    # The pointer's *name* carries its schema. Day 4's pointer was
    # `latest/manifest.json` and held the 1.29 MB inventory; this one is
    # `latest/release.json` and holds the descriptor. Publishing under a new name
    # means the old bundle and the old pointer stay a working pair until the new
    # bundle is deployed, so the swap has no window where either is wrong.
    pointer_key = f"{pointer_prefix.strip('/')}/{pointer_name}"
    report = UploadReport(
        release=str(manifest["as_of"]),
        prefix=prefix,
        pointer_key=pointer_key,
        public_base=public.base_url,
        dry_run=dry_run,
        started_at=datetime.now(UTC).isoformat(timespec="seconds"),
    )

    # Nothing new? Then nothing to write. The pointer about to be replaced is the first
    # read: if it names the same published bytes, this is a rebuild of data that is already
    # staged, and every PUT would be a Class A operation for no change. Measured cause of the
    # November 2026 overage — about sixteen extra releases in eighteen days — and the cheapest
    # guard here, because reading is Class B and free under the 10M allowance.
    # Both of these ask the store, so `--dry-run` stays offline and local: it prints the
    # report for the artefact without a pointer read or a listing.
    if dry_run:
        print("  dry run: the unchanged check and the period budget ask the store and were not evaluated")
    if not dry_run:
        fingerprint = content_fingerprint(manifest, release_descriptor)
        existing = published_fingerprint(public, pointer_prefix, pointer_name)
        # Same *date* only. A re-run on one date is the waste this removes; a new night must
        # still publish even when nothing changed, because `promote` refuses a staging pointer
        # older than three days and the staging pointer only moves with a new release.
        today = str(manifest["as_of"]).strip("/").split(".")[0]
        same_date = existing is not None and existing[0].split(".")[0] == today
        if same_date and existing[1] == fingerprint:
            print(
                f"  unchanged: {existing[0]} already publishes these bytes; nothing written, "
                "0 Class A operations"
            )
            report.unchanged = True
            report.finished_at = datetime.now(UTC).isoformat(timespec="seconds")
            if report_dir is not None:
                write_report(report, report_dir)
            return report

        # Rate guard: what has already been published under today's date, plus this release,
        # against the daily share of the Class A allowance. One release a day is the plan; a
        # second is the hotfix ceiling. The listing is ~22 pages, 0.03% of the monthly
        # allowance, and it is skipped entirely when the caller publishes under another prefix.
        # `as_of` is the release id (`2026-11-18.1`); a date's uploads live under
        # `releases/2026-11-18.<n>/`, so the common prefix stops at the date.
        day = str(manifest["as_of"]).strip("/").split(".")[0]
        day_prefix = f"releases/{day}"
        already_today = len(client.list_keys(day_prefix)) if prefix.startswith(day_prefix) else 0
        guard_day(objects=len(objects), already=already_today, release_id=str(manifest["as_of"]))
        report.day_objects = already_today + len(objects)

        # The billing period, which is the unit the allowance resets on. The ledger read is one
        # free GET; the bucket's own prefix count cannot stand in for it, because retention
        # deletes old releases and their operations were still billed.
        today = str(manifest["as_of"]).strip("/").split(".")[0]
        try:
            entries = read_usage(public)
        except UsageError as error:
            raise CostCeilingError(
                f"REFUSED: {error}. Publishing without the period's total is how the 2026-11 "
                f"crossing happened; the ledger is on the data host under {USAGE_KEY}"
            ) from error
        used = used_in_period(entries, today)
        # Objects, the pointer, and the ledger's own write, plus the day listing this run pays
        # for (~23 `ListObjects` pages at 22,357 objects) — the estimate errs high on purpose.
        this_release = len(objects) + 1 + 1 + (len(objects) // 1000 + 1)
        # The nightly reserve (ADR-0028 amendment, 2026-11-28): the period's line is shared,
        # and the scheduled nightly is the run that must not be starved. Everything else has
        # to leave the remaining nights' share untouched. A size the ledger has not measured in
        # the last week falls back to this release, which is the conservative direction.
        last_size = last_release_size(entries, today) or this_release
        nights = nights_left(today)
        scheduled = upload_is_scheduled()
        reserve = 0 if scheduled else nights * last_size
        pace = window_pace_line(
            used=used,
            adding=this_release,
            nights_left=nights,
            last_release_size=last_size,
            scheduled=scheduled,
        )
        print(f"  {pace}")
        write_step_summary(pace)
        guard_window(
            used=used,
            adding=this_release,
            release_id=str(manifest["as_of"]),
            reserve=reserve,
            nights_left=nights,
            last_release_size=last_size,
        )
        report.window_objects = used + this_release
        report.window_nights_left = nights
        report.window_projected = window_projection(
            used=used,
            adding=this_release,
            nights_left=nights,
            last_release_size=last_size,
            scheduled=scheduled,
        )
        report.window_reserve = reserve
        report.scheduled = scheduled

        # Recorded **before** the objects are written. A write that fails part-way has still
        # spent its operations, and an entry added only on success would lose them — the one
        # direction that turns a budget into a wish. The cost is that a failed upload counts
        # against the period until it rolls over, which is the safe direction to be wrong in.
        entry = {"date": today, "id": str(manifest["as_of"]), "objects": this_release}
        try:
            _retrying(lambda: write_usage(client, entries + [entry], today), label=USAGE_KEY)
        except (R2Error, TimeoutError, OSError) as error:
            raise CostCeilingError(
                f"REFUSED: the usage ledger could not be updated ({error}). Publishing without "
                f"accounting for it is how a period crosses its allowance unnoticed"
            ) from error

    # Objects first: every immutable artifact, then its manifest.
    #
    # Day 4 uploaded these one at a time and re-read each one from the public URL
    # before moving on: 8,533 objects took about an hour, which made publishing the
    # wide release an overnight job. Each object is independent, so they go through
    # a small pool; the pointer still waits for *every* object to verify.
    for relative, body, digest in objects:
        report.objects.append(
            UploadedObject(
                key=f"{prefix}/{relative}",
                size=len(body),
                sha256=digest,
                etag="",
                cache_control=IMMUTABLE,
            )
        )

    if not dry_run:
        manifest_sha = next(digest for relative, _body, digest in objects if relative == "manifest.json")
        _refuse_rewrite(client, prefix, manifest, manifest_sha256=manifest_sha)
        _upload_objects(
            objects,
            report=report,
            client=client,
            public=public,
            prefix=prefix,
            origin=origin,
            verify=verify,
            concurrency=concurrency,
            progress_every=progress_every,
        )

    # Only now may the pointer move. A pointer written before the objects exist
    # would be a live 404 for every fund in the release. The pointer publishes
    # release.json — the small document that says where everything is — not the
    # 1.29 MB inventory the day-4 pointer carried.
    manifest_body = next(body for relative, body, _ in objects if relative == "release.json")
    pointer = UploadedObject(
        key=pointer_key,
        size=len(manifest_body),
        sha256=sha256_hex(manifest_body),
        etag="",
        cache_control=NO_CACHE,
    )
    report.pointer = pointer
    if not dry_run and not report.failures:
        pointer.etag = _retrying(lambda: client.put(pointer_key, manifest_body, cache_control=NO_CACHE), label=pointer_key)
        if verify:
            _retrying(
                lambda: _verify_public(pointer, public, origin, expected_cache=NO_CACHE), label=f"verify {pointer_key}"
            )
            _retrying(
                lambda: _verify_pointer_content(pointer, public, manifest, origin, release_descriptor),
                label=f"content {pointer_key}",
            )
    elif not dry_run:
        pointer.problem = "not written: the release objects did not verify"

    if not dry_run:
        _observe_live_pointer(report, public)

    report.finished_at = datetime.now(UTC).isoformat(timespec="seconds")
    if report_dir is not None and not dry_run:
        write_report(report, report_dir)
    return report



# -- promotion, which is not an upload ----------------------------------------
def _public_json(public: PublicReader, key: str, origin: str | None) -> tuple[dict, bytes]:
    """Fetch one published JSON object, or say which object blocked the promotion."""
    response = public.fetch(key, origin=origin)
    if response.status != 200:
        raise ReleaseError(f"{key} is not published (HTTP {response.status}); nothing to promote")
    try:
        return json.loads(response.body), response.body
    except json.JSONDecodeError as error:
        raise ReleaseError(f"{key} is not JSON ({error}); rebuild and republish the release") from error


def _pointer_document(public: PublicReader, pointer_key: str, origin: str | None) -> tuple[dict | None, int]:
    """Read a pointer the way the edge serves it: plain URL first, cache-buster second.

    A pointer written seconds ago can be answered with a cached 404 — measured at about
    three minutes per POP, see `_observe_live_pointer`. For a *read* that means the plain
    URL is not evidence on its own, so the second attempt asks for a fresh copy.
    """
    response = public.fetch(pointer_key, origin=origin)
    if response.status == 200:
        try:
            return json.loads(response.body), 200
        except json.JSONDecodeError:
            return None, 200
    busted = public.fetch(pointer_key, origin=origin, cache_bust=str(int(time.time())))
    if busted.status == 200:
        try:
            return json.loads(busted.body), 200
        except json.JSONDecodeError:
            return None, 200
    return None, response.status


def promote_release(
    release_id: str,
    *,
    client: R2Client | None,
    public: PublicReader,
    prefix: str | None = None,
    pointer_prefix: str = "latest",
    pointer_name: str = DEFAULT_POINTER_NAME,
    origin: str | None = DEFAULT_ORIGIN,
    allow_live: bool = False,
    allow_downgrade: bool = False,
    dry_run: bool = False,
    verify: bool = True,
) -> dict:
    """Move the live pointer onto a release that is already published and verified.

    A promotion is deliberately **not** an upload. The refresh job uploads and verifies
    every object under `staging/`; promotion re-reads what is already on the public host,
    proves the descriptor agrees with the manifest beside it, and then writes the one
    mutable object in the bucket. Re-uploading 14,239 objects (331 MB, ~26 minutes at the
    measured 9–10 objects/s) to change a 1.9 kB pointer would also re-open the possibility
    that the promotion publishes bytes nobody reviewed — the exact thing staging exists to
    prevent.

    The integrity check is two objects, not fourteen thousand: the release descriptor
    (`release.json`) claims a sha256 and size for `manifest.json`, and the manifest claims
    a sha256 for `release.json`. Fetching both and comparing both closes the loop without a
    local copy of the release, which is what lets the promotion run on a machine that never
    built the data.

    Downgrades are refused unless `--allow-downgrade` is given: a rollback is a promotion
    of an older release id, and it should be a decision recorded in the run, not something a
    stale workflow input can do by accident.
    """
    prefix = (prefix or f"releases/{release_id}").strip("/")
    guard_prefixes(prefix, pointer_prefix, allow_live)
    pointer_key = f"{pointer_prefix.strip('/')}/{pointer_name}"

    descriptor, descriptor_bytes = _public_json(public, f"{prefix}/release.json", origin)
    if descriptor.get("kind") != "release":
        raise ReleaseError(f"{prefix}/release.json kind is {descriptor.get('kind')!r}, expected 'release'")
    if descriptor.get("as_of") != release_id:
        raise ReleaseError(
            f"{prefix}/release.json describes {descriptor.get('as_of')!r}, not {release_id!r}; "
            "the published path and the descriptor disagree"
        )

    manifest, manifest_bytes = _public_json(public, f"{prefix}/manifest.json", origin)
    if manifest.get("as_of") != release_id:
        raise ReleaseError(f"{prefix}/manifest.json describes {manifest.get('as_of')!r}, not {release_id!r}")

    # Both directions of the claim: descriptor → manifest, and manifest → descriptor.
    claimed_manifest = ((descriptor.get("objects") or {}).get("manifest") or {})
    actual_manifest = sha256_hex(manifest_bytes)
    if claimed_manifest.get("sha256") != actual_manifest:
        raise ReleaseError(
            f"{prefix}/manifest.json hashes to {actual_manifest[:12]}… but its descriptor claims "
            f"{str(claimed_manifest.get('sha256'))[:12]}…; the release is not internally consistent"
        )
    if claimed_manifest.get("bytes") not in (None, len(manifest_bytes)):
        raise ReleaseError(
            f"{prefix}/manifest.json is {len(manifest_bytes)} bytes but its descriptor claims "
            f"{claimed_manifest.get('bytes')}; the release is not internally consistent"
        )
    claimed_self = next(
        (entry for entry in manifest.get("files") or [] if entry.get("path") == "release.json"), None
    )
    if claimed_self is not None and claimed_self.get("sha256") not in (None, sha256_hex(descriptor_bytes)):
        raise ReleaseError(
            f"{prefix}/release.json hashes to {sha256_hex(descriptor_bytes)[:12]}… but the manifest beside it "
            f"claims {str(claimed_self.get('sha256'))[:12]}…; the release is not internally consistent"
        )

    current, pointer_status = _pointer_document(public, pointer_key, origin)
    live_id = (current or {}).get("as_of")
    result = {
        "pointer_key": pointer_key,
        "from": live_id,
        "to": release_id,
        "prefix": prefix,
        "pointer_status_before": pointer_status,
        "dry_run": dry_run,
        "wrote_pointer": False,
        "verified": False,
        "action": "promote",
    }
    if live_id == release_id:
        result["action"] = "already-live"
        return result
    if live_id and _release_sort_key(release_id) < _release_sort_key(live_id) and not allow_downgrade:
        raise ReleaseError(
            f"the live pointer names {live_id!r} and {release_id!r} sorts before it; a rollback is a "
            "deliberate act — re-run with --allow-downgrade when that is the intent"
        )
    if dry_run:
        return result
    if client is None:
        raise ReleaseError("no R2 client: promotion needs credentials unless --dry-run")

    # The only mutable object in the bucket, written last: everything it names is already
    # published and just proved consistent.
    _retrying(lambda: client.put(pointer_key, descriptor_bytes, cache_control=NO_CACHE), label=pointer_key)
    result["wrote_pointer"] = True
    if verify:
        published, status = _pointer_document(public, pointer_key, origin)
        result["pointer_status_after"] = status
        if (published or {}).get("as_of") != release_id:
            raise ReleaseError(
                f"{pointer_key} was written but reads back as {(published or {}).get('as_of')!r} "
                f"(HTTP {status}); the edge may still be serving a cached 404 — re-check in ~3 minutes"
            )
        described = ((published or {}).get("objects") or {}).get("manifest") or {}
        if described.get("sha256") != actual_manifest:
            raise ReleaseError(f"{pointer_key} reads back describing manifest {described.get('sha256')}, expected {actual_manifest}")
        result["verified"] = True
    return result


#: Statuses worth a second attempt: a DNS or connection failure (0), throttling, and
#: the two gateway errors R2 returns while an object is still settling. A 403 or a 404
#: is never retried — those are answers, and repeating them only slows the failure down.
TRANSIENT_STATUSES = frozenset({0, 429, 500, 502, 503, 504})


def _retry_sleep(seconds: float) -> None:
    """Indirection so a test can assert the backoff without waiting for it."""
    time.sleep(seconds)


def _retrying(action, *, attempts: int = 4, label: str = "request", sleep=None):
    """Run ``action``, retrying transient transport failures with exponential backoff.

    A 13,482-object upload at 32 in flight makes about 27,000 public reads, so a resolver
    that misses once in ten thousand requests would otherwise abort the whole publish —
    which is exactly what happened on 2026-10-30 at object 9,600 (`nodename nor servname
    provided`). One transient failure is not evidence about the release, so it gets a
    retry; a persistent one still raises after `attempts`.
    """
    # Resolved here, not as a default argument: a default binds the function object at
    # import time, so a test could not observe or replace the backoff.
    sleep = sleep or _retry_sleep
    delay = 0.5
    for attempt in range(1, attempts + 1):
        try:
            return action()
        except (R2Error, TimeoutError, OSError) as error:
            status = getattr(error, "status", 0)
            if status not in TRANSIENT_STATUSES or attempt == attempts:
                raise
            print(f"  … retry {attempt}/{attempts - 1} {label}: {error}", flush=True)
            sleep(delay)
            delay *= 2
    raise AssertionError("unreachable")


def _upload_objects(
    objects: list[tuple[str, bytes, str]],
    *,
    report: UploadReport,
    client: R2Client,
    public: PublicReader,
    prefix: str,
    origin: str | None,
    verify: bool,
    concurrency: int,
    progress_every: int,
) -> None:
    """PUT and public read-back, ``concurrency`` objects at a time.

    Order is not a dependency here: an object is only reachable through the pointer
    and the pointer is written afterwards. What *is* a dependency is the report, so
    each worker writes into its own pre-built ``UploadedObject`` and the report keeps
    the release's order regardless of completion order.
    """
    workers = max(1, min(concurrency, 32))
    started = time.monotonic()
    done = 0

    def work(pair: tuple[tuple[str, bytes, str], UploadedObject]) -> None:
        (relative, body, _digest), item = pair
        item.etag = _retrying(lambda: client.put(item.key, body, cache_control=IMMUTABLE), label=item.key)
        if verify:
            _retrying(
                lambda: _verify_public(item, public, origin, expected_cache=IMMUTABLE),
                label=f"verify {item.key}",
            )

    pairs = list(zip(objects, report.objects))
    if workers == 1:
        for pair in pairs:
            work(pair)
            done += 1
            if progress_every and done % progress_every == 0:
                _log_progress(done, len(pairs), started, report)
        if progress_every and len(pairs) > progress_every:
            _log_progress(done, len(pairs), started, report)
        return

    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(work, pair) for pair in pairs]
        for index, future in enumerate(as_completed(futures), start=1):
            # Re-raised here rather than swallowed by the pool: an upload that
            # failed for one object must stop the pointer, and a bare `pass` would
            # leave `item.verified` False with no explanation in the report.
            future.result()
            if progress_every and index % progress_every == 0:
                _log_progress(index, len(pairs), started, report)
    if progress_every and len(pairs) > progress_every:
        _log_progress(len(pairs), len(pairs), started, report)


def _log_progress(done: int, total: int, started: float, report: UploadReport) -> None:
    elapsed = time.monotonic() - started
    rate = done / elapsed if elapsed else 0
    failures = len(report.failures)
    print(
        f"  … {done:,}/{total:,} objects, {rate:.0f}/s, {elapsed:.0f}s elapsed"
        + (f", {failures} failure(s)" if failures else ""),
        flush=True,
    )


def _verify_public(item: UploadedObject, public: PublicReader, origin: str | None, *, expected_cache: str) -> None:
    """Check the object as a browser sees it: status, bytes, cache header, CORS."""
    # Keyed by the content we expect: a fresh URL per expected body, so no layer can
    # answer a rewrite with the bytes it cached for the previous upload.
    response = public.fetch(item.key, origin=origin, cache_bust=item.sha256[:16])
    if response.status != 200:
        item.problem = f"public GET returned {response.status}"
        return
    digest = sha256_hex(response.body)
    if digest != item.sha256:
        item.problem = f"public sha256 {digest[:12]}… != manifest {item.sha256[:12]}…"
        return
    cache = response.header("cache-control") or ""
    if expected_cache not in cache:
        item.problem = f"cache-control {cache!r} does not contain {expected_cache!r}"
        return
    if origin:
        allowed = response.allow_origin
        if not allowed:
            item.problem = "no access-control-allow-origin header"
            return
        item.allow_origin = allowed
    item.verified = True


def _verify_pointer_content(
    pointer: UploadedObject,
    public: PublicReader,
    manifest: dict,
    origin: str | None,
    release_descriptor: dict | None = None,
) -> None:
    """The pointer must resolve to this release, byte for byte."""
    try:
        published = public.fetch_json(pointer.key, origin=origin)
    except R2Error as error:
        pointer.problem = f"pointer is not readable: {error}"
        return
    if published.get("as_of") != manifest.get("as_of"):
        pointer.problem = f"pointer as_of {published.get('as_of')!r} != release {manifest.get('as_of')!r}"
        return
    if published.get("kind") != "release":
        pointer.problem = f"pointer kind is {published.get('kind')!r}, expected 'release'"
        return
    described = (published.get("objects") or {}).get("manifest") or {}
    expected = ((release_descriptor or {}).get("objects") or {}).get("manifest") or {}
    if described != expected:
        pointer.problem = (
            f"pointer describes manifest {described.get('sha256', '?')[:12]}… "
            f"but the release publishes {expected.get('sha256', '?')[:12]}…"
        )


def _observe_live_pointer(report: UploadReport, public: PublicReader) -> None:
    """Record what the live pointer says, without touching it.

    A pointer written seconds ago can still be answered with a cached 404 by an edge
    that looked the key up before it existed. Measured 2026-10-30: Cloudflare holds a
    404 for a data-host key for about **three minutes** per POP, and retrying for a
    second and a half only samples the same cache entry — the first live promotion
    reported "absent (HTTP 404)" for a pointer that was already serving.

    So the plain URL is reported as-is (it is what a browser gets), and the pointer is
    read a second time through a cache-busting query, which is what makes the report
    describe the pointer rather than the edge. `live_pointer_release` comes from
    whichever answered.
    """
    response = public.fetch(LIVE_POINTER)
    report.live_pointer_status = response.status
    body = response.body if response.status == 200 else None
    if body is None and not report.dry_run:
        busted = public.fetch(LIVE_POINTER, cache_bust=str(int(time.time())))
        if busted.status == 200:
            report.live_pointer_edge = f"plain URL answered {response.status}; cache-busted URL answered 200"
            body = busted.body
    if body is not None:
        try:
            report.live_pointer_release = json.loads(body).get("as_of")
        except json.JSONDecodeError:
            report.live_pointer_release = "<unparseable>"


def write_report(report: UploadReport, report_dir: Path) -> Path:
    report_dir.mkdir(parents=True, exist_ok=True)
    target = report_dir / "upload-report.json"
    payload = asdict(report)
    payload["total_bytes"] = report.total_bytes
    payload["failures"] = report.failures
    target.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    return target


def check_live_shrink(
    release: Path,
    *,
    public: PublicReader,
    origin: str | None = DEFAULT_ORIGIN,
    max_drop_pct: float = 10.0,
) -> tuple[int, int | None]:
    """Refuse a release whose fund count fell sharply below what is live.

    A transient EDGAR outage under ``--on-error skip`` can shrink a full-universe build
    by 10–15% while still passing every per-fund schema check. Comparing the built
    manifest's ``fund_count`` against ``latest/release.json`` → ``manifest.json`` catches
    a partial build before it can overwrite ``staging/`` or consume a 25k-PUT upload.
    """
    manifest_path = release / "manifest.json"
    if not manifest_path.is_file():
        raise ReleaseError(f"{release} has no manifest.json")
    local_manifest = json.loads(manifest_path.read_bytes())
    built_count = local_manifest.get("fund_count")
    if not isinstance(built_count, int):
        raise ReleaseError(f"{release}/manifest.json has invalid fund_count {built_count!r}")

    pointer, status = _pointer_document(public, LIVE_POINTER, origin)
    if pointer is None:
        if status == 404:
            return built_count, None
        raise ReleaseError(f"could not read {LIVE_POINTER} (HTTP {status}) to verify fund_count")
    manifest_rel = ((pointer.get("objects") or {}).get("manifest") or {}).get("path")
    if not manifest_rel:
        live_as_of = pointer.get("as_of")
        if not live_as_of:
            return built_count, None
        manifest_rel = f"releases/{live_as_of}/manifest.json"
    live_manifest, _ = _public_json(public, manifest_rel, origin)
    live_count = live_manifest.get("fund_count")
    if not isinstance(live_count, int) or live_count <= 0:
        return built_count, None
    floor = int(live_count * (1.0 - max_drop_pct / 100.0))
    if built_count < floor:
        drop_pct = 100.0 * (live_count - built_count) / live_count
        raise ReleaseError(
            f"built release has {built_count:,} funds vs {live_count:,} live "
            f"(-{drop_pct:.1f}%, exceeds {max_drop_pct:.1f}% shrink limit; floor {floor:,})"
        )
    return built_count, live_count


# -- CLI ---------------------------------------------------------------------
def _print_report(report: UploadReport) -> None:
    if report.unchanged:
        print("  result: unchanged — the pointer already names these bytes; no objects written")
        return
    if report.day_objects is not None:
        print(f"  today: {report.day_objects:,} object(s) published under this date so far")
    if report.window_objects is not None:
        print(f"  this period: {report.window_objects:,} Class A operation(s) recorded")
    # A 13,750-object release cannot print one line per object and still be read.
    # Under 40 objects the per-object list is the report; above that it is a summary
    # plus every failure, because a failure is the only line that needs acting on.
    if len(report.objects) > 40:
        groups: dict[str, list[UploadedObject]] = {}
        for item in report.objects:
            relative = item.key.split("/", 2)[-1]
            group = relative.split("/")[0] if "/" in relative else "root"
            groups.setdefault(group, []).append(item)
        for group in sorted(groups):
            items = groups[group]
            bad = [item for item in items if not item.verified and not report.dry_run]
            state = "dry-run" if report.dry_run else ("ok" if not bad else f"FAIL {len(bad)}")
            print(
                f"  {group + '/':<24} {len(items):>6,} object(s)  "
                f"{sum(item.size for item in items):>12,} B  {state}"
            )
        for item in report.objects:
            if not item.verified and not report.dry_run:
                print(f"  FAIL {item.key}  {item.problem}")
    else:
        for item in report.objects:
            state = "dry-run" if report.dry_run else ("ok" if item.verified else f"FAIL {item.problem}")
            print(f"  {item.key:<52} {item.size:>9,} B  {item.cache_control:<32} {state}")
    if report.pointer:
        item = report.pointer
        if report.dry_run:
            state = "dry-run"
        elif item.problem:
            state = f"FAIL {item.problem}"
        elif not item.verified:
            # `--skip-verify`: uploaded, never read back. Saying "ok" would claim a
            # check that did not run, and "FAIL None" claims one that did.
            state = "uploaded (unverified)"
        else:
            state = "ok"
        print(f"  {item.key:<52} {item.size:>9,} B  {item.cache_control:<32} {state}")
    if report.live_pointer_status is not None:
        if report.live_pointer_status == 200:
            print(f"  live pointer: {LIVE_POINTER} serves {report.live_pointer_release}")
        elif report.live_pointer_edge:
            # The pointer was just written; the edge is serving a cached 404 for it.
            print(f"  live pointer: {LIVE_POINTER} serves {report.live_pointer_release} ({report.live_pointer_edge})")
        else:
            print(f"  live pointer: {LIVE_POINTER} absent (HTTP {report.live_pointer_status})")
    print(
        f"\n{report.release}: {len(report.objects)} release object(s) + pointer, "
        f"{report.total_bytes:,} B, {len(report.failures)} failure(s)"
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m pipeline.release", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    upload = sub.add_parser("upload", help="upload a built release and verify it publicly")
    upload.add_argument("--release", required=True, help="release id under artifacts/releases/ or a directory")
    upload.add_argument("--prefix", default=None, help="object prefix (default releases/<as_of>)")
    upload.add_argument("--pointer-prefix", default=DEFAULT_POINTER_PREFIX, help="pointer prefix (non-live by default)")
    upload.add_argument("--public-base", default=DEFAULT_PUBLIC_BASE)
    upload.add_argument("--origin", default=DEFAULT_ORIGIN, help="Origin header for the CORS check; '' to skip")
    upload.add_argument("--env-file", type=Path, default=None)
    upload.add_argument("--allow-live", action="store_true", help="permit writing under latest/ (production)")
    upload.add_argument(
        "--pointer-name",
        default=DEFAULT_POINTER_NAME,
        help="pointer object name under --pointer-prefix (default release.json)",
    )
    upload.add_argument("--dry-run", action="store_true")
    upload.add_argument("--skip-verify", action="store_true", help="upload without the public read-back")
    upload.add_argument(
        "--concurrency",
        type=int,
        default=DEFAULT_CONCURRENCY,
        help=f"objects in flight (default {DEFAULT_CONCURRENCY})",
    )

    next_id = sub.add_parser(
        "next-id",
        help="print the first free release id for a data date, e.g. 2026-10-31.2",
    )
    next_id.add_argument("--as-of", required=True, help="data date, YYYY-MM-DD")
    next_id.add_argument("--prefix-root", default="releases", help="root prefix (default releases)")
    next_id.add_argument("--env-file", type=Path, default=None)

    verify = sub.add_parser("verify", help="re-check an already-published prefix")
    verify.add_argument("--release", required=True)
    verify.add_argument("--prefix", default=None)
    verify.add_argument("--public-base", default=DEFAULT_PUBLIC_BASE)
    verify.add_argument("--origin", default=DEFAULT_ORIGIN)
    verify.add_argument("--env-file", type=Path, default=None)
    verify.add_argument("--verbose", action="store_true", help="print every object, not just failures")


    promote = sub.add_parser("promote", help="move the live pointer onto an already-published release")
    promote.add_argument("--release", required=True, help="release id already published, e.g. 2026-10-31.1")
    promote.add_argument("--prefix", default=None, help="object prefix (default releases/<release>)")
    promote.add_argument("--pointer-prefix", default="latest", help="pointer prefix (default latest)")
    promote.add_argument("--pointer-name", default=DEFAULT_POINTER_NAME)
    promote.add_argument("--public-base", default=DEFAULT_PUBLIC_BASE)
    promote.add_argument("--origin", default=DEFAULT_ORIGIN, help="Origin header for the CORS check; '' to skip")
    promote.add_argument("--env-file", type=Path, default=None)
    promote.add_argument(
        "--allow-live",
        action="store_true",
        help="required: a promotion writes the pointer the live site reads",
    )
    promote.add_argument(
        "--allow-downgrade",
        action="store_true",
        help="permit moving the pointer back to an older release id (rollback)",
    )
    promote.add_argument("--dry-run", action="store_true", help="prove the release is promotable, write nothing")
    promote.add_argument("--skip-verify", action="store_true", help="write the pointer without the public read-back")

    check_shrink = sub.add_parser(
        "check-shrink",
        help="refuse a built release whose fund_count dropped sharply below the live release",
    )
    check_shrink.add_argument("--release", required=True)
    check_shrink.add_argument("--public-base", default=DEFAULT_PUBLIC_BASE)
    check_shrink.add_argument("--origin", default=DEFAULT_ORIGIN)
    check_shrink.add_argument("--env-file", type=Path, default=None)
    check_shrink.add_argument(
        "--max-drop-pct",
        type=float,
        default=10.0,
        help="maximum allowed percentage drop in fund_count relative to live (default 10.0)",
    )

    args = parser.parse_args(argv)
    try:
        loaded = load_env(args.env_file)

        if args.command == "next-id":
            credentials, endpoint, bucket = credentials_from_env()
            client = R2Client(endpoint, bucket, credentials)
            print(next_release_id(client, args.prefix_root, args.as_of))
            return 0

        if args.command == "promote":
            public = PublicReader(args.public_base)
            client = None
            if not args.dry_run:
                credentials, endpoint, bucket = credentials_from_env()
                client = R2Client(endpoint, bucket, credentials)
            promotion = promote_release(
                args.release,
                client=client,
                public=public,
                prefix=args.prefix,
                pointer_prefix=args.pointer_prefix,
                pointer_name=args.pointer_name,
                origin=args.origin or None,
                allow_live=args.allow_live,
                allow_downgrade=args.allow_downgrade,
                dry_run=args.dry_run,
                verify=not args.skip_verify,
            )
            if loaded:
                print(f"  credentials from .env: {', '.join(loaded)}")
            arrow = f"{promotion['from'] or '(empty)'} -> {promotion['to']}"
            print(f"\nrelease {promotion['to']}  {arrow}  under {promotion['pointer_key']}")
            if promotion["action"] == "already-live":
                print("  the pointer already names this release; nothing written")
                return 0
            if promotion["dry_run"]:
                print("  dry run: the release is consistent and promotable; the pointer was not written")
                return 0
            state = "verified public read-back" if promotion["verified"] else "written, read-back skipped"
            print(f"  pointer moved: {state}")
            return 0

        if args.command == "check-shrink":
            release = paths.release_dir(args.release)
            if release is None or not release.is_dir():
                raise ReleaseError(f"{args.release} does not exist under artifacts/releases/")
            public = PublicReader(args.public_base)
            built_count, live_count = check_live_shrink(
                release,
                public=public,
                origin=args.origin or None,
                max_drop_pct=args.max_drop_pct,
            )
            if live_count is None:
                print(f"ok   fund_count {built_count:,} (no live release to compare against)")
            else:
                print(
                    f"ok   fund_count {built_count:,} vs live {live_count:,} "
                    f"(within {args.max_drop_pct:.1f}% limit)"
                )
            return 0

        release = paths.release_dir(args.release)
        if release is None or not release.is_dir():
            raise ReleaseError(f"{args.release} does not exist under artifacts/releases/")
        manifest, _, _ = read_release(release)
        prefix = args.prefix or f"releases/{manifest['as_of']}"

        if args.command == "verify":
            public = PublicReader(args.public_base)
            _, objects, _ = read_release(release)
            failures = 0
            for relative, _body, digest in objects:
                key = f"{prefix.strip('/')}/{relative}"
                response = public.fetch(key, origin=args.origin or None)
                published_digest = sha256_hex(response.body)
                ok = response.status == 200 and published_digest == digest
                if not ok or args.verbose:
                    print(f"  {'ok  ' if ok else 'FAIL'} {key}  HTTP {response.status}  {published_digest[:12]}…")
                failures += 0 if ok else 1
            print(f"\n{len(objects) - failures}/{len(objects)} object(s) verified under {prefix}")
            return 1 if failures else 0

        credentials, endpoint, bucket = credentials_from_env()
        client = R2Client(endpoint, bucket, credentials)
        public = PublicReader(args.public_base)
        report = upload_release(
            release,
            client=client,
            public=public,
            prefix=prefix,
            pointer_prefix=args.pointer_prefix,
            origin=args.origin or None,
            dry_run=args.dry_run,
            verify=not args.skip_verify,
            allow_live=args.allow_live,
            report_dir=release,
            concurrency=args.concurrency,
        )
        if loaded:
            print(f"  credentials from .env: {', '.join(loaded)}")
        _print_report(report)
        return 1 if report.failures else 0
    except (ReleaseError, CostCeilingError) as error:
        print(f"FAIL: {error}")
        return 1


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
