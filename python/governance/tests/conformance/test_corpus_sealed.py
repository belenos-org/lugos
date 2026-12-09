# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The sealed stores of the data corpus, opened by the current Python (ADR 0023, Q5).

Each published release with governance sealed the approval store of its clear input with its own
`encrypted`, and the corpus keeps what its inner store then held, `sealed/store.json`, with that
input, `sealed/input.json` (`scripts/corpus-write.ts`). Python opens each store with the input's
test key and the test AES-GCM of `tests/support`: every run and record must open to the input.
The `interop` stage runs this module (`scripts/interop-corpus.ts python`).
"""

import json
import shutil
import tempfile
from pathlib import Path

from lugos.core import JsonValue
from lugos.testing import OfflineAsyncTestCase, canonical

from ..support.runs import as_list, as_object, as_str
from .test_sealed_interop import CONFORMANCE, clear, opened, scope_of, sealed_record, stores

CORPUS = CONFORMANCE / "corpus"
"""The corpus: one folder per published release."""
SEALED = ("python-0.1.0", "rust-0.1.1")
"""The releases with governance, whose sealed store the corpus keeps."""


def name_of(path: Path, corpus: Path) -> str:
    """Return `path` as the problems name it: from the repository root."""
    return path.relative_to(corpus.parents[1]).as_posix()


async def store_problems(folder: Path, corpus: Path) -> list[str]:
    """Return the problems of one sealed store of the corpus, opened against its input."""
    name = name_of(folder / "store.json", corpus)
    try:
        data = dict(as_object(json.loads((folder / "input.json").read_text("utf-8"))))
        sealed = as_object(json.loads((folder / "store.json").read_text("utf-8")))
        inner, store = stores(data)
        for entry in as_list(sealed["runs"]):
            scope, _ = scope_of(entry)
            fields = as_object(entry)
            await inner.save_run(as_str(fields["runId"]), fields["state"], scope=scope)
        for entry in as_list(sealed["approvals"]):
            scope, _ = scope_of(entry)
            await inner.put(sealed_record(as_object(entry)["record"]), scope=scope)
        found: JsonValue = await opened(data, store)
    except Exception as error:
        return [f"{name}: Python could not open it ({error!r})"]
    if canonical(found) != canonical(clear(data)):
        return [f"{name}: opened by Python, its records differ from input.json"]
    return []


async def corpus_problems(corpus: Path) -> tuple[list[str], list[str]]:
    """Return the problems of every sealed store of `corpus`, and the stores read without one."""
    problems: list[str] = []
    read: list[str] = []
    for release in sorted(path for path in corpus.iterdir() if path.is_dir()):
        folder = release / "sealed"
        if not (folder / "store.json").exists():
            continue
        found = await store_problems(folder, corpus)
        problems.extend(found)
        if not found:
            read.append(name_of(folder / "store.json", corpus))
    return problems, read


class CorpusSealedTest(OfflineAsyncTestCase):
    """Python opens the stores every published release with governance sealed."""

    async def test_opens_every_store_of_the_corpus(self) -> None:
        """given the sealed stores the published releases wrote under conformance/corpus/, when
        Python opens each with its input's key, then every run and record equals the input
        """
        problems, read = await corpus_problems(CORPUS)
        self.assertEqual(problems, [])
        self.assertEqual(
            read, [f"conformance/corpus/{release}/sealed/store.json" for release in SEALED]
        )

    async def test_names_a_store_it_cannot_open(self) -> None:
        """given a copy of the corpus where one sealed run's ciphertext is changed, when Python
        opens that store, then the problem names it
        """
        with tempfile.TemporaryDirectory() as folder:
            corpus = Path(folder) / "conformance" / "corpus"
            shutil.copytree(CORPUS, corpus)
            path = corpus / "python-0.1.0" / "sealed" / "store.json"
            store = json.loads(path.read_text("utf-8"))
            state = store["runs"][0]["state"]
            state["ct"] = ("B" if state["ct"].startswith("A") else "A") + state["ct"][1:]
            path.write_text(json.dumps(store), "utf-8")
            problems, _ = await corpus_problems(corpus)
        self.assertEqual(len(problems), 1, problems)
        self.assertTrue(
            problems[0].startswith("conformance/corpus/python-0.1.0/sealed/store.json: "),
            problems[0],
        )
