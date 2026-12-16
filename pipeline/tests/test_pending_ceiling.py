"""The pending object's size ceiling admits the 2026-12-16 release.

The 2026-12-16 refresh built 1,044 pending funds and a 516,255 B ``pending.json``, which the
old 500,000 B ceiling refused during validation even though every row was legitimate. The
operator approved raising the ceiling to 1,000,000 B (ADR-0029 amended 2026-12-16). The
gate still refuses a file over the new ceiling.
"""

from __future__ import annotations

from pipeline import pending


def test_a_516_kilobyte_pending_release_is_under_the_new_ceiling():
    problems = pending.validate_document(
        {}, as_of="2026-12-16.1", published=[], size=516_255
    )

    assert not [problem for problem in problems if "ceiling" in problem]


def test_the_new_ceiling_is_one_megabyte_and_still_refuses_above_it():
    assert pending.MAX_PENDING_BYTES == 1_000_000
    at_limit = pending.validate_document(
        {}, as_of="2026-12-16.1", published=[], size=1_000_000
    )
    over_limit = pending.validate_document(
        {}, as_of="2026-12-16.1", published=[], size=1_000_001
    )

    assert not [problem for problem in at_limit if "ceiling" in problem]
    assert [problem for problem in over_limit if "ceiling" in problem]
