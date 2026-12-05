# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Contract outcomes, and planted memory approval stores that each break one rule."""

from collections.abc import Sequence
from dataclasses import replace

from lugos.core import ApprovalRecord, ApprovalUpdate, ApprovalWrite, RunClaim
from lugos.hitl import MemoryApprovalStore
from lugos.testing import ContractCase


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Run every case; return the names of those that raised, in order."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


class VersionBlindStore(MemoryApprovalStore):
    """Answers and claims with whatever version it holds, ignoring the caller's."""

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Answer at the stored version."""
        stored = await self.get(request_id)
        return await super().answer(request_id, 0 if stored is None else stored.version, update)

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Claim at the stored version."""
        run = await self.load_run(run_id)
        return await super().claim_run(run_id, 0 if run is None else run.version)


class DroppingStore(MemoryApprovalStore):
    """Drops `field` from every record it is given."""

    def __init__(self, field: str) -> None:
        """Drop `field`: `effect`, `request_reason` or `outcome_unknown`."""
        super().__init__()
        self._field = field

    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Store the record without the field."""
        match self._field:
            case "effect":
                dropped = replace(record, effect=None)
            case "request_reason":
                dropped = replace(record, request_reason=None)
            case _:
                dropped = replace(record, outcome_unknown=None)
        return await super().put(dropped)
