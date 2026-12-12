# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The retry fixtures, from the reference to Python (ADR 0008 §4, amended on 12 December 2026).

Each case of `conformance/fixtures/retries/` is a run whose tool call runs again: after a crash,
or because it returned a form. The record the reference wrote is loaded into a fresh run store and
resumed with `resume.json`, as a second process would.
"""

from lugos.core import run_record_from_json, run_record_to_json
from lugos.testing import OfflineAsyncTestCase, canonical

from ..support.runs import RETRIES, as_object, read_json, resume_record
from ..support.stores import MapRunStore

# The cases Python does not resume as the reference yet (divergences D-62, `lugos-k8d`, and D-63,
# `lugos-5is`). Each must still differ from the reference: the port that corrects one takes it out
# of this list.
PENDING = [
    "rerun-refuses",
    "rerun-throws",
    "retry-throws",
    "tool-gone-approved",
    "tool-gone-begun",
    "tool-gone-settled",
    "tool-now-end",
    "tool-now-read",
]
CASES = sorted(path.name for path in RETRIES.iterdir() if path.is_dir())


class RetryFixturesTest(OfflineAsyncTestCase):
    """Python resumes the reference's retried calls."""

    async def test_resumes_the_retried_calls(self) -> None:
        """given the retry cases, when Python resumes each record with resume.json, then the events
        equal expected.jsonl and the record final-record.json canonically, but for the pending cases
        """
        self.assertEqual(
            CASES,
            [
                "edited-after-begin",
                "edited-then-form",
                "hook-asks-begun",
                "hook-denies-begun",
                "hook-denies-settled",
                "idempotent-form-answered",
                "idempotent-form-declined",
                *PENDING[:2],
                "retry-form-declined",
                *PENDING[2:],
            ],
        )
        for name in CASES:
            with self.subTest(name):
                case = RETRIES / name
                setup = as_object(read_json(case / "resume.json"))
                record = run_record_from_json(read_json(case / "record.json"))
                store = MapRunStore()
                self.assertEqual(await store.create(record), "ok")

                resumed = await resume_record(setup, store, record.run_id)

                lines = (case / "expected.jsonl").read_text("utf-8").splitlines()
                expected = (lines, (case / "final-record.json").read_text("utf-8"))
                final = f"{canonical(run_record_to_json(resumed.record))}\n"
                if name in PENDING:
                    self.assertNotEqual((resumed.lines, final), expected, "no longer pending")
                else:
                    self.assertEqual((resumed.lines, final), expected)
