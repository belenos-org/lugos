# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The failure paths of the prompt source and lifecycle contracts.

Planted adapters that each break a rule the reference's planted adapters leave unbroken, so that
every check of the Python contracts is seen failing, not only passing.
"""

from collections.abc import Sequence
from dataclasses import replace
from typing import Literal

from lugos.core import AbortSignal, Clock, Lease, LugosError, RunRecord
from lugos.testing import (
    ContractCase,
    ListQueryShape,
    MemoryConversationStore,
    OfflineAsyncTestCase,
    PageShape,
    Prompt,
    PromptEntry,
    PromptRef,
    PruneQueryShape,
    ScopeShape,
    conversation_store_lifecycle_contract,
    memory_prompt_source,
    prompt_source_contract,
    run_store_lifecycle_contract,
)

from ..support.managed_stores import ReferenceManagedRunStore


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Return the names of the failing cases."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


def prefixes(names: Sequence[str]) -> list[str]:
    """Return each name up to its first colon."""
    return [name.split(":")[0] for name in names]


class Planted:
    """A memory prompt source; subclasses break one rule."""

    def __init__(self, entries: Sequence[PromptEntry]) -> None:
        """Wrap a memory source."""
        self.inner = memory_prompt_source(entries)

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Delegate."""
        return await self.inner.get(ref, signal)


class IgnoringSignal(Planted):
    """The signal is never read."""

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Fetch without the signal."""
        return await self.inner.get(ref)


class WrappingReason(Planted):
    """An aborted fetch raises another error than the signal's reason."""

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Fetch, wrapping any error."""
        try:
            return await self.inner.get(ref, signal)
        except LugosError:
            raise
        except Exception as error:
            raise RuntimeError("aborted") from error


class AcceptingBoth(Planted):
    """A version and a label together resolve the version."""

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Drop the label when a version is given."""
        if ref.version is not None:
            return await self.inner.get(replace(ref, label=None), signal)
        return await self.inner.get(ref, signal)


class Subclassed(Prompt):
    """A prompt of another class than the port's."""


class ReturningSubclass(Planted):
    """A prompt of version 2 is an instance of a subclass, equal field by field."""

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Fetch, then copy version 2 into the subclass."""
        prompt = await self.inner.get(ref, signal)
        if prompt.version != "2":
            return prompt
        return Subclassed(name=prompt.name, version=prompt.version, text=prompt.text)


class Conflicting(ReferenceManagedRunStore):
    """Its create gives conflict, so no unit can be written."""

    async def create(
        self, record: RunRecord, *, scope: ScopeShape | None = None
    ) -> Literal["ok", "conflict"]:
        """Refuse every record."""
        return "conflict"


class SmallPages(MemoryConversationStore):
    """Its pages hold at most two summaries, whatever the limit."""

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """List two at a time."""
        return await super().list({**query, "limit": min(query["limit"], 2)}, scope=scope)


class PrunesAll(MemoryConversationStore):
    """Its prune ignores `limit`."""

    async def prune(
        self, query: PruneQueryShape, *, scope: ScopeShape | None = None
    ) -> Sequence[str]:
        """Prune without the limit."""
        return await super().prune({"before": query["before"]}, scope=scope)


class HidesNew(MemoryConversationStore):
    """Its list never returns the conversation `new`."""

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """List without `new`."""
        page = await super().list(query, scope=scope)
        return {**page, "items": [item for item in page["items"] if item["id"] != "new"]}


class FallsBackToA(ReferenceManagedRunStore):
    """Its acquire of a run unknown under tenant B falls back to tenant A's run."""

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int, *, scope: ScopeShape | None = None
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Acquire, or under A for B."""
        taken = await super().acquire(run_id, version, lease, now, scope=scope)
        if taken is None and scope is not None and scope.get("tenant") == "B":
            return await super().acquire(run_id, version, lease, now, scope={"tenant": "A"})
        return taken


def conversations(store: type[MemoryConversationStore]) -> list[ContractCase]:
    """Return the conversation lifecycle cases over a planted store."""

    def make(clock: Clock) -> MemoryConversationStore:
        return store(clock)

    return conversation_store_lifecycle_contract(make)


class PromptSourceFailurePathsTest(OfflineAsyncTestCase):
    """The prompt source contract's failure paths."""

    async def test_planted_sources(self) -> None:
        """given planted prompt sources that ignore the signal, wrap its reason, accept a version
        and a label together or return a prompt of another class, when the contract runs, then
        each fails exactly the case of its rule
        """
        for planted, prefix in [
            (IgnoringSignal, "abort"),
            (WrappingReason, "abort"),
            (AcceptingBoth, "reference"),
            (ReturningSubclass, "repeat"),
        ]:
            with self.subTest(planted.__name__):
                failed = await failing(prompt_source_contract(planted))
                self.assertEqual(prefixes(failed), [prefix])


class LifecycleFailurePathsTest(OfflineAsyncTestCase):
    """The lifecycle contracts' failure paths."""

    async def test_unwritable_store(self) -> None:
        """given a run store whose create gives conflict, when the lifecycle contract runs, then
        every case fails: those that write a unit name the write, and the empty tenant's names the
        create that returned
        """
        cases = run_store_lifecycle_contract(Conflicting)
        self.assertEqual(await failing(cases), [case.name for case in cases])

    async def test_planted_conversation_stores(self) -> None:
        """given conversation stores whose pages hold two summaries, whose prune ignores limit,
        whose list hides a new conversation, and a run store whose claims fall back to another
        tenant, when the lifecycle contracts run, then each fails the cases of its rule
        """
        small = await failing(conversations(SmallPages))
        self.assertIn(
            "list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the"
            " last page without a cursor, and each summary only id, updatedAt, labels and a run"
            " status",
            small,
        )
        self.assertTrue(all(name.startswith("list") for name in small), small)
        self.assertEqual(
            await failing(conversations(PrunesAll)),
            [
                "prune: `limit` bounds the units one prune deletes",
                "list and prune: an invalid limit, cursor or time rejects and changes nothing",
            ],
        )
        hides = await failing(conversations(HidesNew))
        self.assertIn(
            "list: a unit written during a traversal is returned at least once, and every other"
            " exactly once",
            hides,
        )
        self.assertEqual(
            await failing(run_store_lifecycle_contract(FallsBackToA)),
            [
                "isolation: the same id under tenants A, B and none names three units, and every"
                " read under one tenant returns only its own"
            ],
        )
