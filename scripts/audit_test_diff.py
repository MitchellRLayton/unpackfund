#!/usr/bin/env python3
"""Non-blocking test-diff audit for PRs and CI.

Flags diffs that modify, rename, or delete existing test/fixture files or add
test-skip, test-only, or lint/type suppression markers so R3 reviewers inspect
them against an explicit, operator-approved spec or ADR change.

Always exits 0 on audit completion (non-blocking by design); see
docs/05-build-log/2026-12-01.md and AGENTS.md ("Never edit tests to make them pass").
"""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys

# Exempt only from bypass-pattern scanning so regex definitions and synthetic
# test strings do not self-trigger. Structural modifications still count.
SELF_EXEMPT_BYPASS_PATHS = frozenset({
    "scripts/audit_test_diff.py",
    "pipeline/tests/test_audit_test_diff.py",
})

TEST_CONFIG_PATHS = frozenset({
    "pipeline/pipeline/fixtures.py",
    "web/vitest.config.ts",
    "web/vitest.setup.ts",
    "web/playwright.config.ts",
})

TEST_BASENAME_RE = re.compile(
    r"(?:\.(?:test|spec)\.(?:[cm]?[jt]sx?)|^test_.*\.py$|.*_test\.py$)"
)
HUNK_HEADER_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")

ASSERTION_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^\s*assert\b"),
    re.compile(r"\bpytest\.raises\b"),
    re.compile(r"\bself\.assert[A-Z]\w*\b"),
    re.compile(r"\bexpect\s*\("),
    re.compile(r"\bassert(?:\.\w+)?\s*\("),
)

TEST_SKIP_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\.(?:skip|todo)\s*\("),
    re.compile(r"\b(?:xit|xdescribe|xtest)\s*\("),
    re.compile(r"@pytest\.mark\.(?:skip|skipif|xfail)\b"),
    re.compile(r"\bpytest\.(?:skip|xfail)\s*\("),
    re.compile(r"@unittest\.skip\b"),
)

TEST_ONLY_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\.only\s*\("),
    re.compile(r"\b(?:fit|fdescribe|ftest)\s*\("),
)

LINT_TYPE_BYPASS_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\beslint-disable\b"),
    re.compile(r"@ts-ignore\b"),
    re.compile(r"@ts-expect-error\b"),
    re.compile(r"@ts-nocheck\b"),
    re.compile(r"#\s*noqa\b"),
    re.compile(r"#\s*type:\s*ignore\b"),
    re.compile(r"pragma:\s*no\s*cover\b"),
)


@dataclass(frozen=True)
class FileChange:
    status: str
    path: str
    old_path: str | None = None


@dataclass(frozen=True)
class BypassHit:
    path: str
    line: int
    kind: str
    text: str


@dataclass
class TestFileAudit:
    status: str
    path: str
    old_path: str | None = None
    added_lines: int = 0
    removed_lines: int = 0
    assertions_removed: int = 0
    assertions_added: int = 0


@dataclass(frozen=True)
class AuditReport:
    base: str
    head: str
    modified_test_files: list[TestFileAudit]
    added_test_files: list[str]
    bypass_hits: list[BypassHit]

    @property
    def flagged(self) -> bool:
        return bool(self.modified_test_files or self.bypass_hits)


def is_test_or_fixture_path(path: str) -> bool:
    """Return True when ``path`` is a test, fixture, e2e spec, or test config."""
    norm = path.lstrip("/")
    if not norm:
        return False
    if norm in TEST_CONFIG_PATHS:
        return True
    posix = PurePosixPath(norm)
    parts = posix.parts
    if len(parts) >= 2 and parts[0] == "pipeline" and parts[1] == "tests":
        return True
    if len(parts) >= 2 and parts[0] == "web" and parts[1] == "e2e":
        return True
    if any(seg in {"fixtures", "__fixtures__"} for seg in parts[:-1]):
        return True
    return bool(TEST_BASENAME_RE.search(posix.name))


def _is_docs_path(path: str) -> bool:
    norm = path.lstrip("/")
    return norm.endswith(".md") or norm.startswith("docs/") or "/docs/" in norm


def parse_name_status(output: str) -> list[FileChange]:
    """Parse ``git diff --name-status`` output into normalized FileChange records."""
    changes: list[FileChange] = []
    for raw_line in output.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        status_char = parts[0][0]
        if status_char in {"R", "C"} and len(parts) >= 3:
            changes.append(FileChange(status=status_char, path=parts[2], old_path=parts[1]))
        else:
            changes.append(FileChange(status=status_char, path=parts[1]))
    return changes


def _matches_any(patterns: tuple[re.Pattern[str], ...], line: str) -> bool:
    return any(p.search(line) for p in patterns)


def analyze_unified_diff(
    diff_text: str,
    changes: list[FileChange],
    base: str = "",
    head: str = "",
) -> AuditReport:
    """Inspect a unified diff and file-status list for test edits and bypass markers."""
    modified_map: dict[str, TestFileAudit] = {}
    added_tests: list[str] = []

    for ch in changes:
        if not is_test_or_fixture_path(ch.path):
            continue
        if ch.status == "A":
            added_tests.append(ch.path)
        elif ch.status in {"M", "D", "R"}:
            modified_map[ch.path] = TestFileAudit(
                status=ch.status,
                path=ch.path,
                old_path=ch.old_path,
            )

    bypass_hits: list[BypassHit] = []
    current_file: str | None = None
    old_header_file: str | None = None
    new_line_no: int | None = None

    for line in diff_text.splitlines():
        if line.startswith("diff --git "):
            current_file = None
            old_header_file = None
            new_line_no = None
            continue
        if line.startswith("--- "):
            raw = line[4:]
            old_header_file = raw[2:] if raw.startswith("a/") else None
            continue
        if line.startswith("+++ "):
            raw = line[4:]
            current_file = old_header_file if raw == "/dev/null" else (raw[2:] if raw.startswith("b/") else raw)
            new_line_no = None
            continue

        hunk = HUNK_HEADER_RE.match(line)
        if hunk:
            new_line_no = int(hunk.group(1))
            continue

        if current_file is None or new_line_no is None:
            continue
        if line.startswith("\\ No newline"):
            continue

        if line.startswith("+"):
            content = line[1:]
            audit = modified_map.get(current_file)
            if audit is not None:
                audit.added_lines += 1
                if _matches_any(ASSERTION_PATTERNS, content):
                    audit.assertions_added += 1

            if current_file not in SELF_EXEMPT_BYPASS_PATHS:
                snippet = content.strip()[:120]
                if is_test_or_fixture_path(current_file):
                    if _matches_any(TEST_SKIP_PATTERNS, content):
                        bypass_hits.append(BypassHit(current_file, new_line_no, "test-skip", snippet))
                    elif _matches_any(TEST_ONLY_PATTERNS, content):
                        bypass_hits.append(BypassHit(current_file, new_line_no, "test-only", snippet))
                if not _is_docs_path(current_file) and _matches_any(LINT_TYPE_BYPASS_PATTERNS, content):
                    bypass_hits.append(BypassHit(current_file, new_line_no, "lint-or-type-bypass", snippet))

            new_line_no += 1
        elif line.startswith("-"):
            content = line[1:]
            audit = modified_map.get(current_file)
            if audit is not None:
                audit.removed_lines += 1
                if _matches_any(ASSERTION_PATTERNS, content):
                    audit.assertions_removed += 1
        elif line.startswith(" "):
            new_line_no += 1
        else:
            new_line_no = None

    return AuditReport(
        base=base,
        head=head,
        modified_test_files=list(modified_map.values()),
        added_test_files=added_tests,
        bypass_hits=bypass_hits,
    )


def _status_label(status: str) -> str:
    return {"M": "modified", "D": "deleted", "R": "renamed"}.get(status, status)


def render_markdown(report: AuditReport) -> str:
    """Format the audit report as concise GitHub-flavored Markdown."""
    if not report.flagged:
        lines = ["No existing test/fixture files modified or deleted; no skip or suppression markers added."]
        if report.added_test_files:
            listed = ", ".join(f"`{p}`" for p in report.added_test_files)
            lines.append(f"\nNew test files added (informational): {listed}")
        return "\n".join(lines)

    lines = [
        "**Test-diff audit — R3 review required**",
        "",
        "Never edit tests to make them pass. Every modified/deleted test or fixture below must match an explicit, operator-approved spec/ADR change cited in this PR.",
    ]

    if report.modified_test_files:
        lines.extend([
            "",
            "| Status | File | Lines (+/-) | Assertions (-/+) |",
            "|---|---|---|---|",
        ])
        for item in report.modified_test_files:
            label = _status_label(item.status)
            name = f"`{item.old_path}` → `{item.path}`" if item.old_path else f"`{item.path}`"
            lines.append(
                f"| {label} | {name} | +{item.added_lines}/-{item.removed_lines} | -{item.assertions_removed}/+{item.assertions_added} |"
            )

    if report.bypass_hits:
        lines.extend(["", "**Skip / focus / suppression markers added:**"])
        for hit in report.bypass_hits:
            safe_snippet = hit.text.replace("`", "'")
            lines.append(f"- `{hit.path}:{hit.line}` · `{hit.kind}` · `` {safe_snippet} ``")

    if report.added_test_files:
        listed = ", ".join(f"`{p}`" for p in report.added_test_files)
        lines.append(f"\nNew test files added (informational): {listed}")

    return "\n".join(lines)


def render_github_annotations(report: AuditReport) -> list[str]:
    """Emit GitHub Actions ::warning workflow commands for flagged items."""
    out: list[str] = []
    for item in report.modified_test_files:
        label = _status_label(item.status)
        out.append(
            f"::warning file={item.path},title=Test-diff audit::"
            f"Existing test/fixture file {label} (+{item.added_lines}/-{item.removed_lines} lines, "
            f"-{item.assertions_removed}/+{item.assertions_added} assertions) — "
            f"verify against an operator-approved spec/ADR change (never edit tests to pass)."
        )
    for hit in report.bypass_hits:
        out.append(
            f"::warning file={hit.path},line={hit.line},title=Test-diff audit ({hit.kind})::"
            f"{hit.kind} marker added: {hit.text}"
        )
    return out


def run_git_audit(repo: Path, base: str, head: str) -> AuditReport:
    """Run git diff between ``base`` and ``head`` inside ``repo`` and analyze it."""
    rev_range = f"{base}...{head}"
    name_status = subprocess.run(
        ["git", "-C", str(repo), "diff", "--name-status", rev_range],
        capture_output=True,
        text=True,
        check=True,
    )
    diff_out = subprocess.run(
        ["git", "-C", str(repo), "diff", "-U0", "--no-color", rev_range],
        capture_output=True,
        text=True,
        check=True,
    )
    changes = parse_name_status(name_status.stdout)
    return analyze_unified_diff(diff_out.stdout, changes, base=base, head=head)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Non-blocking PR/CI test-diff audit")
    parser.add_argument("--repo", type=Path, default=Path("."), help="Git repository root")
    parser.add_argument("--base", default="origin/main", help="Base ref or SHA")
    parser.add_argument("--head", default="HEAD", help="Head ref or SHA")
    parser.add_argument("--format", choices=("markdown", "json", "text"), default="markdown")
    parser.add_argument("--github-annotations", action="store_true")
    parser.add_argument("--summary-file", type=Path, default=None)
    parser.add_argument("--strict-git", action="store_true", help="Exit 2 on git errors")
    args = parser.parse_args(argv)

    try:
        report = run_git_audit(args.repo, args.base, args.head)
    except subprocess.CalledProcessError as exc:
        msg = exc.stderr.strip() or str(exc)
        print(f"audit_test_diff: git diff skipped ({msg})", file=sys.stderr)
        return 2 if args.strict_git else 0

    md = render_markdown(report)
    if args.format == "json":
        payload = asdict(report)
        payload["flagged"] = report.flagged
        print(json.dumps(payload, indent=2))
    else:
        print(md)

    if args.summary_file is not None:
        args.summary_file.parent.mkdir(parents=True, exist_ok=True)
        with args.summary_file.open("a", encoding="utf-8") as handle:
            handle.write(f"## Test-diff audit\n\n{md}\n\n")

    if args.github_annotations:
        for line in render_github_annotations(report):
            print(line)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
