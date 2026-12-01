"""Unit and end-to-end tests for ``scripts/audit_test_diff.py``."""

from __future__ import annotations

import importlib.util
import pathlib
import subprocess
import sys

import pytest

SCRIPT = pathlib.Path(__file__).resolve().parents[2] / "scripts" / "audit_test_diff.py"


def load_script():
    """Load ``scripts/audit_test_diff.py`` as a module."""
    spec = importlib.util.spec_from_file_location("audit_test_diff_script", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec is not None and spec.loader is not None
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


MOD = load_script()


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("pipeline/tests/test_fees.py", True),
        ("pipeline/pipeline/fixtures.py", True),
        ("web/e2e/axe-baseline.json", True),
        ("web/lib/theme.test.ts", True),
        ("web/components/LedgerView.test.tsx", True),
        ("scripts/test_fee_coverage_probe.py", True),
        ("web/vitest.config.ts", True),
        ("web/components/__fixtures__/sample.json", True),
        ("web/lib/data.ts", False),
        ("pipeline/pipeline/build.py", False),
        ("AGENTS.md", False),
        ("docs/platform/platform-spec.yaml", False),
    ],
)
def test_is_test_or_fixture_path(path: str, expected: bool) -> None:
    assert MOD.is_test_or_fixture_path(path) is expected


def test_clean_app_diff_not_flagged() -> None:
    changes = MOD.parse_name_status("M\tweb/lib/data.ts\n")
    diff = """diff --git a/web/lib/data.ts b/web/lib/data.ts
--- a/web/lib/data.ts
+++ b/web/lib/data.ts
@@ -10,0 +11,1 @@
+export const answer = 42;
"""
    report = MOD.analyze_unified_diff(diff, changes)
    assert report.flagged is False
    assert report.modified_test_files == []
    assert report.bypass_hits == []
    assert "No existing test/fixture files modified or deleted" in MOD.render_markdown(report)


def test_added_clean_test_file_is_informational_only() -> None:
    changes = MOD.parse_name_status("A\tweb/lib/new_feature.test.ts\n")
    diff = """diff --git a/web/lib/new_feature.test.ts b/web/lib/new_feature.test.ts
--- /dev/null
+++ b/web/lib/new_feature.test.ts
@@ -0,0 +1,3 @@
+it("works", () => {
+  expect(1 + 1).toBe(2);
+});
"""
    report = MOD.analyze_unified_diff(diff, changes)
    assert report.flagged is False
    assert report.added_test_files == ["web/lib/new_feature.test.ts"]
    md = MOD.render_markdown(report)
    assert "New test files added (informational)" in md
    assert "R3 review required" not in md


def test_added_test_file_with_skip_flags_exact_line() -> None:
    changes = MOD.parse_name_status("A\tpipeline/tests/test_new.py\n")
    diff = """diff --git a/pipeline/tests/test_new.py b/pipeline/tests/test_new.py
--- /dev/null
+++ b/pipeline/tests/test_new.py
@@ -0,0 +1,4 @@
+import pytest
+
+@pytest.mark.xfail(reason="todo")
+def test_pending():
"""
    report = MOD.analyze_unified_diff(diff, changes)
    assert report.flagged is True
    assert len(report.bypass_hits) == 1
    hit = report.bypass_hits[0]
    assert hit.path == "pipeline/tests/test_new.py"
    assert hit.line == 3
    assert hit.kind == "test-skip"


def test_modified_test_counts_removed_and_added_assertions() -> None:
    changes = MOD.parse_name_status("M\tweb/lib/theme.test.ts\n")
    diff = """diff --git a/web/lib/theme.test.ts b/web/lib/theme.test.ts
--- a/web/lib/theme.test.ts
+++ b/web/lib/theme.test.ts
@@ -20,2 +20,1 @@
-  expect(contrast).toBeGreaterThanOrEqual(4.5);
-  expect(deltaE).toBeGreaterThanOrEqual(25);
+  expect(contrast).toBeGreaterThanOrEqual(3.0);
"""
    report = MOD.analyze_unified_diff(diff, changes)
    assert report.flagged is True
    assert len(report.modified_test_files) == 1
    item = report.modified_test_files[0]
    assert item.status == "M"
    assert item.removed_lines == 2
    assert item.added_lines == 1
    assert item.assertions_removed == 2
    assert item.assertions_added == 1
    annotations = MOD.render_github_annotations(report)
    assert len(annotations) == 1
    assert annotations[0].startswith("::warning file=web/lib/theme.test.ts,")


def test_deleted_test_and_modified_fixture_are_flagged() -> None:
    changes = MOD.parse_name_status("D\tpipeline/tests/test_old.py\nM\tweb/e2e/axe-baseline.json\n")
    diff = """diff --git a/pipeline/tests/test_old.py b/pipeline/tests/test_old.py
--- a/pipeline/tests/test_old.py
+++ /dev/null
@@ -1,2 +0,0 @@
-def test_old():
-    assert True
diff --git a/web/e2e/axe-baseline.json b/web/e2e/axe-baseline.json
--- a/web/e2e/axe-baseline.json
+++ b/web/e2e/axe-baseline.json
@@ -2,1 +2,1 @@
-  "violations": 0
+  "violations": 1
"""
    report = MOD.analyze_unified_diff(diff, changes)
    assert report.flagged is True
    assert [(m.status, m.path) for m in report.modified_test_files] == [
        ("D", "pipeline/tests/test_old.py"),
        ("M", "web/e2e/axe-baseline.json"),
    ]
    assert report.modified_test_files[0].assertions_removed == 1


def test_lint_and_type_bypass_detected_in_code_not_docs() -> None:
    changes = MOD.parse_name_status("M\tweb/lib/x.ts\nM\tpipeline/pipeline/y.py\nM\tdocs/notes.md\n")
    diff = """diff --git a/web/lib/x.ts b/web/lib/x.ts
--- a/web/lib/x.ts
+++ b/web/lib/x.ts
@@ -5,0 +6,2 @@
+// eslint-disable-next-line @typescript-eslint/no-explicit-any
+const x = 1 as any; // @ts-ignore
diff --git a/pipeline/pipeline/y.py b/pipeline/pipeline/y.py
--- a/pipeline/pipeline/y.py
+++ b/pipeline/pipeline/y.py
@@ -1,0 +2,1 @@
+z = bad()  # type: ignore  # noqa: E501
diff --git a/docs/notes.md b/docs/notes.md
--- a/docs/notes.md
+++ b/docs/notes.md
@@ -1,0 +2,1 @@
+Never add eslint-disable or @ts-ignore in app code.
"""
    report = MOD.analyze_unified_diff(diff, changes)
    assert report.flagged is True
    assert [(h.path, h.line, h.kind) for h in report.bypass_hits] == [
        ("web/lib/x.ts", 6, "lint-or-type-bypass"),
        ("web/lib/x.ts", 7, "lint-or-type-bypass"),
        ("pipeline/pipeline/y.py", 2, "lint-or-type-bypass"),
    ]


def test_end_to_end_git_repo_audit_and_summary(tmp_path: pathlib.Path, capsys: pytest.CaptureFixture[str]) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()

    def git(*args: str) -> None:
        subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True)

    git("init", "-b", "main")
    git("config", "user.name", "Test")
    git("config", "user.email", "test@example.invalid")

    test_file = repo / "web" / "lib" / "sample.test.ts"
    test_file.parent.mkdir(parents=True)
    test_file.write_text('it("a", () => {\n  expect(1).toBe(1);\n});\n', encoding="utf-8")
    git("add", ".")
    git("commit", "-m", "base")

    git("checkout", "-b", "feat/change")
    test_file.write_text('it.skip("a", () => {\n  expect(1).toBe(2);\n});\n', encoding="utf-8")
    git("add", ".")
    git("commit", "-m", "edit test")

    summary = tmp_path / "summary.md"
    exit_code = MOD.main([
        "--repo",
        str(repo),
        "--base",
        "main",
        "--head",
        "HEAD",
        "--github-annotations",
        "--summary-file",
        str(summary),
    ])
    assert exit_code == 0
    out = capsys.readouterr().out
    assert "::warning file=web/lib/sample.test.ts," in out
    assert "::warning file=web/lib/sample.test.ts,line=1,title=Test-diff audit (test-skip)::" in out
    summary_text = summary.read_text(encoding="utf-8")
    assert "## Test-diff audit" in summary_text
    assert "`web/lib/sample.test.ts`" in summary_text
