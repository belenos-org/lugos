# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The run records of the data corpus, read by the current Python (ADR 0023, Q5).

Each published release wrote, under `conformance/corpus/<release>/runs/<case>/`, the record its
run store held after the case's writing part (`scripts/corpus-write.ts`). Python loads each into
its test file stores and resumes it with the case's `resume.json`, as a second process would: the
events, record and conversation must equal the case's fixtures, as for a record written today.
The `interop` stage runs this module (`scripts/interop-corpus.ts python`).
"""

import json
import shutil
import tempfile
from pathlib import Path

from lugos.core import run_record_from_json, run_record_to_json
from lugos.testing import OfflineAsyncTestCase, canonical

from ..support.file_stores import FileConversationStore, FileRunStore
from ..support.runs import (
    RUNS,
    as_list,
    as_object,
    as_str,
    exchange_from_json,
    read_json,
    resume_record,
)

CORPUS = RUNS.parents[1] / "corpus"
"""The corpus: one folder per published release."""
RELEASES = ("python-0.1.0", "rust-0.1.1", "typescript-0.9.0")
"""The releases whose records the corpus keeps, as `scripts/lib/corpus.ts` names them."""


def name_of(path: Path, corpus: Path) -> str:
    """Return `path` as the problems name it: from the repository root."""
    return path.relative_to(corpus.parents[1]).as_posix()


async def record_problems(folder: Path, runs: Path, corpus: Path, scratch: Path) -> list[str]:
    """Return the problems of one record of the corpus, resumed against its case's fixture."""
    case = runs / folder.name
    if not (case / "resume.json").exists():
        return [f"{name_of(folder, corpus)}: no such case in conformance/fixtures/runs"]
    name = name_of(folder / "record.json", corpus)
    try:
        setup = as_object(read_json(case / "resume.json"))
        record = run_record_from_json(read_json(folder / "record.json"))
        store = FileRunStore(scratch / "runs")
        if await store.create(record) != "ok":
            return [f"{name}: the store refused it"]
        conversations: FileConversationStore | None = None
        conversation_id: str | None = None
        if (case / "conversation.json").exists():
            held = as_object(read_json(folder / "conversation.json"))
            conversation_id = as_str(held["id"])
            conversations = FileConversationStore(scratch / "conversations")
            for exchange in as_list(held["exchanges"]):
                await conversations.append(conversation_id, exchange_from_json(exchange))
        resumed = await resume_record(setup, store, record.run_id, conversations, conversation_id)
    except Exception as error:
        return [f"{name}: Python could not resume it ({error!r})"]
    problems: list[str] = []
    if resumed.lines != (case / "expected.jsonl").read_text("utf-8").splitlines():
        problems.append(f"{name}: resumed by Python, its events differ from expected.jsonl")
    final = f"{canonical(run_record_to_json(resumed.record))}\n"
    if final != (case / "final-record.json").read_text("utf-8"):
        problems.append(f"{name}: resumed by Python, its record differs from final-record.json")
    if conversation_id is not None and f"{canonical(resumed.conversation)}\n" != (
        case / "final-conversation.json"
    ).read_text("utf-8"):
        problems.append(
            f"{name}: resumed by Python, its conversation differs from final-conversation.json"
        )
    return problems


async def corpus_problems(corpus: Path, runs: Path) -> tuple[list[str], list[str]]:
    """Return the problems of every record of `corpus`, and the records read without one."""
    problems: list[str] = []
    read: list[str] = []
    with tempfile.TemporaryDirectory() as scratch:
        for release in sorted(path for path in corpus.iterdir() if path.is_dir()):
            for folder in sorted(path for path in (release / "runs").iterdir() if path.is_dir()):
                found = await record_problems(
                    folder, runs, corpus, Path(scratch) / release.name / folder.name
                )
                problems.extend(found)
                if not found:
                    read.append(name_of(folder / "record.json", corpus))
    return problems, read


class CorpusRunsTest(OfflineAsyncTestCase):
    """Python resumes the records every published release wrote."""

    async def test_resumes_every_record_of_the_corpus(self) -> None:
        """given the run records each published release wrote under conformance/corpus/, when
        Python resumes each with its case's resume.json, then the events, record and conversation
        equal the case's fixtures, for every release
        """
        problems, read = await corpus_problems(CORPUS, RUNS)
        self.assertEqual(problems, [])
        for release in RELEASES:
            self.assertIn(f"conformance/corpus/{release}/runs/approval-approved/record.json", read)

    async def test_names_a_record_it_cannot_read(self) -> None:
        """given a copy of the corpus where one record holds a state of version 2, when Python
        resumes it, then the problem names that record
        """
        with tempfile.TemporaryDirectory() as folder:
            corpus = Path(folder) / "conformance" / "corpus"
            shutil.copytree(CORPUS, corpus)
            path = corpus / "rust-0.1.1" / "runs" / "approval-denied" / "record.json"
            record = json.loads(path.read_text("utf-8"))
            record["state"]["version"] = 2
            path.write_text(json.dumps(record), "utf-8")
            problems, _ = await corpus_problems(corpus, RUNS)
        self.assertEqual(len(problems), 1)
        self.assertTrue(
            problems[0].startswith(
                "conformance/corpus/rust-0.1.1/runs/approval-denied/record.json: "
            ),
            problems[0],
        )
