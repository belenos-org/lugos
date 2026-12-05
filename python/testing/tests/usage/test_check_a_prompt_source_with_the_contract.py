# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/check-a-prompt-source-with-the-contract.test.ts
"""Task: check the prompt source your application reads its instructions from with the contract.

A registry client or files: run `prompt_source_contract` on it, and use `memory_prompt_source` in
tests. `make(prompts)` returns a source holding exactly `prompts`.
"""

from collections.abc import Sequence

from lugos.core import AbortSignal, LugosError
from lugos.testing import (
    ContractCase,
    OfflineAsyncTestCase,
    Prompt,
    PromptEntry,
    PromptRef,
    PromptSourceShape,
    memory_prompt_source,
    prompt_source_contract,
)


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Run every case and return the names of those that raised."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


class MemoryPromptSourceTest(OfflineAsyncTestCase):
    """given memoryPromptSource, when each contract case is registered as a test, then each
    passes
    """

    async def run_case(self, prefix: str) -> None:
        """Run the case whose name starts with `prefix` against the memory source."""
        cases = prompt_source_contract(memory_prompt_source)
        named = [case for case in cases if case.name.startswith(prefix)]
        self.assertEqual(len(named), 1, prefix)
        await named[0].run()

    async def test_all(self) -> None:
        """it(name, run)"""
        cases = prompt_source_contract(memory_prompt_source)
        self.assertEqual(len(cases), 7)
        for case in cases:
            with self.subTest(case.name):
                await case.run()

    async def test_version(self) -> None:
        """version: a name and a version give that entry, its text unmodified, and no label"""
        await self.run_case("version: a name and a version give that entry")

    async def test_label(self) -> None:
        """label: a name and a label give the version the label points to, with label set"""
        await self.run_case("label: a name and a label give the version")

    async def test_bare_name(self) -> None:
        """bare name: a bare name gives a concrete version, whose fetch gives the same text"""
        await self.run_case("bare name: a bare name gives a concrete version")

    async def test_missing(self) -> None:
        """missing: an unknown name, version or label rejects with a LugosError coded
        prompt_not_found, never another version
        """
        await self.run_case("missing: an unknown name, version or label rejects")

    async def test_reference(self) -> None:
        """reference: a version and a label together reject with a LugosError coded
        config_invalid
        """
        await self.run_case("reference: a version and a label together reject")

    async def test_repeat(self) -> None:
        """repeat: two fetches of one version are deep-equal and JSON-safe"""
        await self.run_case("repeat: two fetches of one version are deep-equal")

    async def test_abort(self) -> None:
        """abort: a fetch with an aborted signal rejects with signal.reason, unwrapped"""
        await self.run_case("abort: a fetch with an aborted signal rejects")


class NewestForUnknownLabel:
    """A source that falls back to the newest version of the name for an unknown label."""

    def __init__(self, entries: Sequence[PromptEntry]) -> None:
        """Wrap a memory source."""
        self._inner = memory_prompt_source(entries)

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Fetch, or the newest version of the name."""
        try:
            return await self._inner.get(ref, signal)
        except LugosError:
            return await self._inner.get(PromptRef(name=ref.name), signal)


class CheckAPromptSourceTest(OfflineAsyncTestCase):
    """check a prompt source with the contract"""

    async def test_memory_prompt_source(self) -> None:
        """given memoryPromptSource, when prompts are read by version, label and bare name, then
        each resolves to a concrete version and a missing one rejects with prompt_not_found
        """
        prompts = memory_prompt_source(
            [
                PromptEntry(
                    name="triage", version="1", text="Sort the ticket.", labels=["staging"]
                ),
                PromptEntry(
                    name="triage",
                    version="2",
                    text="Sort the ticket by urgency.",
                    labels=["production"],
                ),
            ]
        )
        self.assertEqual(
            await prompts.get(PromptRef(name="triage", label="production")),
            Prompt(
                name="triage", version="2", text="Sort the ticket by urgency.", label="production"
            ),
        )
        # The last one listed.
        self.assertEqual((await prompts.get(PromptRef(name="triage"))).version, "2")
        self.assertEqual(
            (await prompts.get(PromptRef(name="triage", version="1"))).text, "Sort the ticket."
        )
        with self.assertRaises(LugosError) as raised:
            await prompts.get(PromptRef(name="triage", label="canary"))
        self.assertEqual(raised.exception.code, "prompt_not_found")

    async def test_newest_for_unknown_label(self) -> None:
        """given a source that falls back to the newest version for an unknown label, when the
        contract runs, then the missing case fails
        """
        # The error a source author meets most: an unknown label quietly serves another version.
        self.assertIn(
            "missing: an unknown name, version or label rejects with a LugosError coded"
            " prompt_not_found, never another version",
            await failing(prompt_source_contract(NewestForUnknownLabel)),
        )
        self.assertEqual(await failing(prompt_source_contract(memory_prompt_source)), [])
        source: PromptSourceShape = NewestForUnknownLabel([])
        self.assertIsInstance(source, NewestForUnknownLabel)
