# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The run writer of the `interop` stage: from Python to the reference (ADR 0018, section 5).

Each case runs in Python up to its interrupt, its kill point or its abort, and its record (and
conversation) is written to `conformance/out/python/runs/<case>/`, where the `interop` stage has
the reference resume it (`scripts/conformance/interop.ts`). The two media cases of
`conformance/fixtures/media/runs/` (M21, ADR 0026 §6) are written the same way to
`conformance/out/python/media/<case>/`.
"""

import shutil

from lugos.core import run_record_to_json
from lugos.testing import OfflineAsyncTestCase, canonical

from ..support.runs import MEDIA_RUNS, RUNS, as_object, read_json, write_record

OUT = RUNS.parents[1] / "out" / "python" / "runs"
"""Where the records go: `conformance/out/` is git-ignored."""
MEDIA_OUT = RUNS.parents[1] / "out" / "python" / "media"
"""Where the media records go."""


class WriteRunsTest(OfflineAsyncTestCase):
    """Python writes the records the reference resumes."""

    async def test_writes_each_case(self) -> None:
        """FR-LANG12: given the scenarios of the six run cases, in Python, when py-test runs each
        up to its interrupt, kill point or abort and writes
        conformance/out/python/runs/<case>/record.json, then each written record equals the
        reference's record.json canonically
        """
        cases = sorted(path.name for path in RUNS.iterdir() if path.is_dir())
        self.assertEqual(len(cases), 10)
        for name in cases:
            with self.subTest(name):
                case = RUNS / name
                written = await write_record(as_object(read_json(case / "resume.json")))
                folder = OUT / name
                folder.mkdir(parents=True, exist_ok=True)
                record = f"{canonical(run_record_to_json(written.record))}\n"
                (folder / "record.json").write_text(record, "utf-8")
                self.assertEqual(record, (case / "record.json").read_text("utf-8"))
                if (case / "conversation.json").exists():
                    conversation = f"{canonical(written.conversation)}\n"
                    (folder / "conversation.json").write_text(conversation, "utf-8")
                    self.assertEqual(conversation, (case / "conversation.json").read_text("utf-8"))

    async def test_writes_each_media_case(self) -> None:
        """FR-PMD7: given the two media cases of fixtures/media/runs/, in Python, when py-test runs
        each up to its interrupt and writes conformance/out/python/media/<case>/record.json, then
        each written record equals the reference's record.json canonically
        """
        shutil.rmtree(MEDIA_OUT, ignore_errors=True)
        cases = sorted(path.name for path in MEDIA_RUNS.iterdir() if path.is_dir())
        self.assertEqual(cases, ["tool-content", "user-image"])
        for name in cases:
            with self.subTest(name):
                case = MEDIA_RUNS / name
                written = await write_record(as_object(read_json(case / "resume.json")))
                folder = MEDIA_OUT / name
                folder.mkdir(parents=True, exist_ok=True)
                record = f"{canonical(run_record_to_json(written.record))}\n"
                (folder / "record.json").write_text(record, "utf-8")
                self.assertEqual(record, (case / "record.json").read_text("utf-8"))

    async def test_abort_during_a_write(self) -> None:
        """a run aborted while a write call is executing ends aborted at once: its result resolves
        before the call settles, the call executed once and its late result is discarded
        """
        written = await write_record(
            as_object(read_json(RUNS / "abort-during-write" / "resume.json"))
        )
        self.assertEqual(written.result.stop_reason, "aborted")
        self.assertEqual(written.process.log, ["execute publish", "result", "settled publish"])
        self.assertEqual([each.tool for each in written.process.executions], ["publish"])
        self.assertEqual([entry.outcome for entry in written.record.journal], [None])
