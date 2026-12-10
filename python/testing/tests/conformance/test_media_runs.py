# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The media run records, from the reference to Python (M21, ADR 0026 §6; FR-PMD7).

The two media cases of `conformance/fixtures/media/runs/` (an inline image in the run input,
tool content waiting in the state's tool results) are run fixtures outside the closed list of
`fixtures/runs/`. Each `record.json`, written by the reference, is loaded into a fresh run store
and resumed with its `resume.json`, as a second process would.
"""

from lugos.core import run_record_from_json, run_record_to_json
from lugos.testing import OfflineAsyncTestCase, canonical

from ..support.runs import MEDIA_RUNS, as_object, read_json, resume_record
from ..support.stores import MapRunStore

CASES = sorted(path.name for path in MEDIA_RUNS.iterdir() if path.is_dir())


class MediaRunsTest(OfflineAsyncTestCase):
    """Python resumes the reference's media records."""

    async def test_resumes_the_media_records(self) -> None:
        """FR-PMD7: given each fixtures/media/runs/<case>/, when Python loads record.json into a
        fresh run store and resumes it with resume.json, then the events equal expected.jsonl and
        the record final-record.json canonically
        """
        self.assertEqual(CASES, ["tool-content", "user-image"])
        for name in CASES:
            with self.subTest(name):
                case = MEDIA_RUNS / name
                setup = as_object(read_json(case / "resume.json"))
                record = run_record_from_json(read_json(case / "record.json"))
                store = MapRunStore()
                self.assertEqual(await store.create(record), "ok")

                resumed = await resume_record(setup, store, record.run_id)

                expected = (case / "expected.jsonl").read_text("utf-8").splitlines()
                self.assertEqual(resumed.lines, expected)
                self.assertEqual(
                    f"{canonical(run_record_to_json(resumed.record))}\n",
                    (case / "final-record.json").read_text("utf-8"),
                )
