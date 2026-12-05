# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/contracts/prompt-source-cases.test.ts
"""The cases of prompt_source_contract (ADR 0015, section 8).

`memory_prompt_source` passes every case, and each planted adapter fails the case that names its
violation.
"""

import re
from collections.abc import Sequence
from dataclasses import replace

from lugos.core import AbortSignal, LugosError
from lugos.testing import (
    ContractCase,
    OfflineAsyncTestCase,
    Prompt,
    PromptEntry,
    PromptRef,
    memory_prompt_source,
    prompt_source_contract,
)


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Return the names of the failing cases."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


class Planted:
    """A memory source; subclasses break one rule."""

    def __init__(self, entries: Sequence[PromptEntry]) -> None:
        """Wrap a memory source."""
        self.inner = memory_prompt_source(entries)

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Delegate."""
        return await self.inner.get(ref, signal)


class NewestForUnknownLabel(Planted):
    """An unknown label falls back to the newest version of the name."""

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Fetch, or the newest version for a label."""
        try:
            return await self.inner.get(ref, signal)
        except LugosError:
            if ref.label is None:
                raise
            return await self.inner.get(PromptRef(name=ref.name), signal)


class Trimming(Planted):
    """The text is trimmed."""

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Fetch, then trim."""
        prompt = await self.inner.get(ref, signal)
        return replace(prompt, text=prompt.text.strip())


class ResolvingUnknownName(Planted):
    """An unknown name resolves to an empty prompt."""

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Fetch, or an empty prompt for a bare name."""
        try:
            return await self.inner.get(ref, signal)
        except LugosError:
            if ref.version is not None or ref.label is not None:
                raise
            return Prompt(name=ref.name, version="1", text="")


class PromptSourceContractTest(OfflineAsyncTestCase):
    """promptSourceContract"""

    async def test_planted_adapters(self) -> None:
        """FR-RES23: given promptSourceContract, when it runs on memoryPromptSource and on three
        planted adapters (newest version for an unknown label, trimmed text, an unknown name
        resolved), then every case passes on memoryPromptSource and each planted adapter fails at
        least the case naming its violation
        """
        cases = prompt_source_contract(memory_prompt_source)
        prefixes = ["version", "label", "bare name", "missing", "reference", "repeat", "abort"]
        self.assertEqual(len(cases), len(prefixes))
        for case, prefix in zip(cases, prefixes, strict=True):
            self.assertRegex(case.name, f"^{re.escape(prefix)}: ")
        self.assertEqual(await failing(cases), [])
        newest = await failing(prompt_source_contract(NewestForUnknownLabel))
        self.assertTrue(any(name.startswith("missing: ") for name in newest), newest)
        trimming = await failing(prompt_source_contract(Trimming))
        self.assertTrue(any(name.startswith("version: ") for name in trimming), trimming)
        resolving = await failing(prompt_source_contract(ResolvingUnknownName))
        self.assertEqual([name.split(":")[0] for name in resolving], ["missing"])
