# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The run fixtures, from the reference to Python (ADR 0018, section 5).

Each case's `record.json`, written by the reference, is loaded into the file-backed stores of the
test support, and resumed, recovered or reloaded as a second process would, with `resume.json`.
"""

import tempfile
from collections.abc import Mapping, Sequence
from pathlib import Path

from lugos.core import JsonValue, run_record_from_json, run_record_to_json
from lugos.testing import (
    ContractCase,
    OfflineAsyncTestCase,
    canonical,
    conversation_store_contract,
    run_store_contract,
)

from ..support.file_stores import FileConversationStore, FileRunStore
from ..support.runs import (
    RUNS,
    Execution,
    as_list,
    as_object,
    as_str,
    exchange_from_json,
    read_json,
    resume_record,
)

CASES = sorted(path.name for path in RUNS.iterdir() if path.is_dir())


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Run every case and return the names of those that raised."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


def effects(setup: Mapping[str, JsonValue]) -> set[str]:
    """Return the names of the case's tools whose effect is `write` or `external`."""
    return {
        as_str(as_object(tool)["name"])
        for tool in as_list(setup["tools"])
        if as_object(tool)["effect"] in ("write", "external")
    }


def keys_of(executions: Sequence[Execution], tools: set[str]) -> list[str]:
    """Return the idempotency keys of the executions of `tools`, in order."""
    return [execution.key for execution in executions if execution.tool in tools]


class RunFixturesTest(OfflineAsyncTestCase):
    """Python resumes the reference's records."""

    def setUp(self) -> None:
        """Give each test a folder of its own for the file stores."""
        super().setUp()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    async def test_file_stores_pass_the_contracts(self) -> None:
        """the file-backed test stores pass the run-store and conversation-store contracts"""
        made = iter(range(1_000))
        runs = run_store_contract(lambda: FileRunStore(self.folder / f"runs-{next(made)}"))
        conversations = conversation_store_contract(
            lambda: FileConversationStore(self.folder / f"conversations-{next(made)}")
        )
        self.assertGreater(len(runs), 0)
        self.assertGreater(len(conversations), 0)
        self.assertEqual(await failing(runs), [])
        self.assertEqual(await failing(conversations), [])

    async def test_resumes_the_reference_records(self) -> None:
        """FR-LANG11: given each fixtures/runs/<case>/, when Python loads record.json (and
        conversation.json) into its test file stores, which pass the ported run-store and
        conversation-store contracts, and resumes, recovers or reloads it with resume.json, then
        the events equal expected.jsonl, the record final-record.json and the conversation
        final-conversation.json canonically; each write call ran at most once per idempotency key;
        the abort case leaves the late result discarded and executes nothing on reload
        """
        self.assertEqual(len(CASES), 10)
        for name in CASES:
            with self.subTest(name):
                case = RUNS / name
                setup = as_object(read_json(case / "resume.json"))
                record = run_record_from_json(read_json(case / "record.json"))
                store = FileRunStore(self.folder / name / "runs")
                self.assertEqual(await store.create(record), "ok")
                conversations: FileConversationStore | None = None
                conversation_id: str | None = None
                if (case / "conversation.json").exists():
                    held = as_object(read_json(case / "conversation.json"))
                    conversation_id = as_str(held["id"])
                    conversations = FileConversationStore(self.folder / name / "conversations")
                    for exchange in as_list(held["exchanges"]):
                        await conversations.append(conversation_id, exchange_from_json(exchange))

                resumed = await resume_record(
                    setup, store, record.run_id, conversations, conversation_id
                )

                expected = (case / "expected.jsonl").read_text("utf-8").splitlines()
                self.assertEqual(resumed.lines, expected)
                self.assertEqual(
                    f"{canonical(run_record_to_json(resumed.record))}\n",
                    (case / "final-record.json").read_text("utf-8"),
                )
                if conversation_id is not None:
                    self.assertEqual(
                        f"{canonical(resumed.conversation)}\n",
                        (case / "final-conversation.json").read_text("utf-8"),
                    )
                keys = keys_of(resumed.process.executions, effects(setup))
                journaled = {entry.key for entry in record.journal}
                self.assertEqual(len(keys), len(set(keys)))
                self.assertEqual([key for key in keys if key in journaled], [])
                if name == "abort-during-write":
                    self.assertEqual(resumed.lines, [])
                    self.assertEqual(resumed.process.executions, [])
                    self.assertEqual(resumed.record, record)
