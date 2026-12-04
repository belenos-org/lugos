# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/check-a-run-store-with-the-contract.test.ts
"""Task: check the durable run store your application writes with run_store_contract.

`make_store()` returns a fresh, empty store. Every loaded record must equal itself after a JSON
round trip; journal order is free. Here an application's own store, written in the tests
(`MapRunStore`), passes, and stores that break one rule each fail the case that names it.
"""

from collections.abc import Sequence
from typing import Literal

from lugos.core import Lease, RunRecord, RunWrite
from lugos.testing import ContractCase, OfflineAsyncTestCase, run_store_contract

from ..support.stores import MapRunStore


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Run every case and return the names of those that raised."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


class ApplicationRunStoreTest(OfflineAsyncTestCase):
    """given an application run store, when each contract case is registered as a test, then
    each passes
    """

    async def run_case(self, name: str) -> None:
        """Run the case named `name` against the application's store."""
        cases = {case.name: case for case in run_store_contract(MapRunStore)}
        await cases[name].run()

    async def test_all(self) -> None:
        """it(name, run)"""
        for case in run_store_contract(MapRunStore):
            with self.subTest(case.name):
                await case.run()

    async def test_create(self) -> None:
        """create: stores a new record, which load returns whole, unchanged by a JSON round trip;
        an existing runId gives conflict and is not overwritten
        """
        await self.run_case(
            "create: stores a new record, which load returns whole, unchanged by a JSON round trip;"
            " an existing runId gives conflict and is not overwritten"
        )

    async def test_acquire(self) -> None:
        """acquire: with the current version and a free or expired lease, increments the version,
        sets the lease and the status running; an unknown run gives missing
        """
        await self.run_case(
            "acquire: with the current version and a free or expired lease, increments the"
            " version, sets the lease and the status running; an unknown run gives missing"
        )

    async def test_compare_and_set(self) -> None:
        """acquire: compare-and-set: a live lease or a stale version gives conflict with the
        stored record and changes nothing
        """
        await self.run_case(
            "acquire: compare-and-set: a live lease or a stale version gives conflict with the"
            " stored record and changes nothing"
        )

    async def test_write(self) -> None:
        """write: under the lease, applies the update and renews or releases the lease without
        changing the version
        """
        await self.run_case(
            "write: under the lease, applies the update and renews or releases the lease without"
            " changing the version"
        )

    async def test_fencing(self) -> None:
        """write: fencing: after a takeover, a write with the old owner or version gives lost and
        changes nothing
        """
        await self.run_case(
            "write: fencing: after a takeover, a write with the old owner or version gives lost"
            " and changes nothing"
        )

    async def test_ended(self) -> None:
        """ended: an ended record never changes: write gives lost, even under its lease, and
        acquire gives conflict
        """
        await self.run_case(
            "ended: an ended record never changes: write gives lost, even under its lease, and"
            " acquire gives conflict"
        )

    async def test_journal_entry(self) -> None:
        """write: a journal entry replaces the one with the same key, or is added, whole with its
        attempt and outcome
        """
        await self.run_case(
            "write: a journal entry replaces the one with the same key, or is added, whole with"
            " its attempt and outcome"
        )

    async def test_concurrent_writes(self) -> None:
        """write: concurrent writes of distinct journal entries under one lease both persist"""
        await self.run_case(
            "write: concurrent writes of distinct journal entries under one lease both persist"
        )


class StrictLease(MapRunStore):
    """The bug: a lease stays live until strictly after `expires_at`."""

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Take the lease as if it were one millisecond earlier."""
        return await super().acquire(run_id, version, lease, now - 1)


class Unfenced(MapRunStore):
    """The bug: it writes under the stored lease instead of checking the caller's."""

    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        """Write whatever the caller's lease."""
        stored = await self.load(run_id)
        held = "" if stored is None or stored.lease is None else stored.lease.owner
        return await super().write(run_id, held, 0 if stored is None else stored.version, update)


class CheckARunStoreTest(OfflineAsyncTestCase):
    """Check a run store with the contract."""

    async def test_strict_lease(self) -> None:
        """given a store that treats a lease as live until strictly after expiresAt, when the
        contract runs, then the acquire case fails: a lease whose expiresAt equals now is expired
        """
        failed = await failing(run_store_contract(StrictLease))
        self.assertTrue(
            any(
                name.startswith("acquire: with the current version and a free or expired lease")
                for name in failed
            )
        )

    async def test_unfenced(self) -> None:
        """given a store that lets a write through whatever its lease, when another owner took the
        run over, then the stale write is applied and the fencing case fails
        """
        failed = await failing(run_store_contract(Unfenced))
        self.assertTrue(any(name.startswith("write: fencing: after a takeover") for name in failed))
