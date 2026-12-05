# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/contracts/store-cases.test.ts
"""The cases of approval_store_contract: a planted store fails the case that names its violation.

These guard the contract suite itself; how an adapter author uses it is in tests/usage/. The vector
port and conversation store entries of the reference file come with later tasks.
"""

from collections.abc import Callable, Sequence
from dataclasses import replace

from lugos.core import (
    ApprovalRecord,
    ApprovalStore,
    ApprovalUpdate,
    ApprovalWrite,
    RunClaim,
    SerializedRunState,
)
from lugos.testing import ContractCase, OfflineAsyncTestCase, approval_store_contract

from ..support.approval_stores import MapApprovalStore


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Return the names of the failing cases."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


PLANTED = ApprovalRecord(
    request_id="planted",
    run_id="planted",
    assignees=(),
    created_at=0,
    expires_at=0,
    status="pending",
    version=0,
)


class OverwritingPut(MapApprovalStore):
    """Overwrites an existing record and answers ok."""

    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Store the record whatever is stored."""
        self.records[record.request_id] = record
        return ApprovalWrite(kind="ok", record=record)


class KeepsVersion(MapApprovalStore):
    """Applies an answer without incrementing the version it returns."""

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Answer, then give the record back at the old version."""
        written = await super().answer(request_id, version, update)
        if written is None or written.kind != "ok":
            return written
        return ApprovalWrite(kind="ok", record=replace(written.record, version=version))


class ConflictForMissing(MapApprovalStore):
    """Answers conflict for an unknown request id."""

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Answer, or a conflict with a planted record."""
        written = await super().answer(request_id, version, update)
        return ApprovalWrite(kind="conflict", record=PLANTED) if written is None else written


class SavesOnce(MapApprovalStore):
    """Keeps the first state saved of a run."""

    async def save_run(self, run_id: str, state: SerializedRunState) -> None:
        """Save only a new run."""
        if await self.load_run(run_id) is None:
            await super().save_run(run_id, state)


class ClaimsAgain(MapApprovalStore):
    """Claims a run at its version whether or not it is claimed."""

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Claim without looking at the claim."""
        run = await self.load_run(run_id)
        if run is None:
            return None
        if run.version != version:
            return RunClaim(kind="conflict", run=run)
        return RunClaim(kind="ok", run=replace(run, claimed=True))


class ReversedPending(MapApprovalStore):
    """Lists pending records newest first."""

    async def pending_for(self, assignee: str | None = None) -> Sequence[ApprovalRecord]:
        """List them in reverse."""
        return list(reversed(await super().pending_for(assignee)))


class EmptyForRun(MapApprovalStore):
    """Lists no record of any run."""

    async def for_run(self, run_id: str) -> Sequence[ApprovalRecord]:
        """List nothing."""
        return []


CASES: list[tuple[str, Callable[[], ApprovalStore]]] = [
    (
        "put: stores a new record, and returns conflict with the stored record for an existing"
        " requestId, without overwriting it",
        OverwritingPut,
    ),
    (
        "answer: with the current version, applies the update and increments the version",
        KeepsVersion,
    ),
    ("answer: an unknown requestId returns missing", ConflictForMissing),
    (
        "saveRun: loadRun returns the latest state, unclaimed, with a new version on each save",
        SavesOnce,
    ),
    (
        "claimRun: a second claimRun on the same version returns conflict, and an unknown run"
        " returns missing",
        ClaimsAgain,
    ),
    (
        "pendingFor: lists pending records by createdAt, for one assignee or all, expired or not",
        ReversedPending,
    ),
    ("forRun: lists every record of the run, and only those", EmptyForRun),
]


class ApprovalStoreContractCasesTest(OfflineAsyncTestCase):
    """approvalStoreContract."""

    async def test_planted_stores(self) -> None:
        """fails "%s" for a store that breaks it"""
        for name, make_store in CASES:
            with self.subTest(name):
                self.assertIn(name, await failing(approval_store_contract(make_store)))
