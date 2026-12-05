# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""An application's approval store written for the contract tests, and ways to break it.

`MapApprovalStore` follows every rule of the approval store port (ADR 0004, section 4).
"""

from collections.abc import Sequence
from dataclasses import replace

from lugos.core import (
    UNSET,
    ApprovalRecord,
    ApprovalUpdate,
    ApprovalWrite,
    RunClaim,
    SerializedRunState,
    StoredRun,
)


class MapApprovalStore:
    """An application's approval store, held in two dicts."""

    def __init__(self) -> None:
        """Start empty."""
        self.runs: dict[str, StoredRun] = {}
        self.records: dict[str, ApprovalRecord] = {}
        self._versions = 0

    async def save_run(self, run_id: str, state: SerializedRunState) -> None:
        """Store a new latest state, unclaimed, with a new version."""
        self._versions += 1
        self.runs[run_id] = StoredRun(state=state, version=self._versions, claimed=False)

    async def load_run(self, run_id: str) -> StoredRun | None:
        """Return the latest state."""
        return self.runs.get(run_id)

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Claim the run at `version`."""
        run = self.runs.get(run_id)
        if run is None:
            return None
        if run.claimed or run.version != version:
            return RunClaim(kind="conflict", run=run)
        claimed = replace(run, claimed=True)
        self.runs[run_id] = claimed
        return RunClaim(kind="ok", run=claimed)

    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Store a new record."""
        stored = self.records.get(record.request_id)
        if stored is not None:
            return ApprovalWrite(kind="conflict", record=stored)
        self.records[record.request_id] = record
        return ApprovalWrite(kind="ok", record=record)

    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Return a record."""
        return self.records.get(request_id)

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Apply an answer at `version`."""
        stored = self.records.get(request_id)
        if stored is None:
            return None
        if stored.version != version:
            return ApprovalWrite(kind="conflict", record=stored)
        record = replace(
            stored,
            status=update.status,
            answered_by=update.answered_by,
            answered_at=update.answered_at,
            reason=update.reason,
            edited_input=update.edited_input,
            content=update.content,
            action=update.action,
            version=stored.version + 1,
        )
        self.records[request_id] = record
        return ApprovalWrite(kind="ok", record=record)

    async def pending_for(self, assignee: str | None = None) -> Sequence[ApprovalRecord]:
        """List the pending records by creation time."""
        pending = [
            record
            for record in self.records.values()
            if record.status == "pending" and (assignee is None or assignee in record.assignees)
        ]
        return sorted(pending, key=lambda record: record.created_at)

    async def for_run(self, run_id: str) -> Sequence[ApprovalRecord]:
        """List the records of one run."""
        return [record for record in self.records.values() if record.run_id == run_id]


def without(record: ApprovalRecord, field: str) -> ApprovalRecord:
    """Return `record` without `field`: `effect`, `request_reason`, `elicitation`, `content`,
    `action` or `outcome_unknown`.
    """
    match field:
        case "content":
            return replace(record, content=UNSET)
        case "effect":
            return replace(record, effect=None)
        case "request_reason":
            return replace(record, request_reason=None)
        case "elicitation":
            return replace(record, elicitation=None)
        case "action":
            return replace(record, action=None)
        case _:
            return replace(record, outcome_unknown=None)


class VersionBlind(MapApprovalStore):
    """Ignores the version given to `answer` and `claim_run`."""

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Answer at the stored version, whatever the caller's."""
        stored = await self.get(request_id)
        return await super().answer(request_id, 0 if stored is None else stored.version, update)

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Claim at the stored version, whatever the caller's."""
        run = await self.load_run(run_id)
        return await super().claim_run(run_id, 0 if run is None else run.version)


class Reclaiming(MapApprovalStore):
    """Lets a claimed run be claimed again on the same version."""

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Claim again a run claimed at `version`."""
        claim = await super().claim_run(run_id, version)
        if claim is not None and claim.kind == "conflict" and claim.run.version == version:
            return RunClaim(kind="ok", run=claim.run)
        return claim


class Dropping(MapApprovalStore):
    """Stores records without `field`, and loses it again from each answered record."""

    def __init__(self, field: str, on_answer: bool = True) -> None:
        """Drop `field` from each put record, and from answered ones when `on_answer`."""
        super().__init__()
        self.field = field
        self.on_answer = on_answer

    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Store the record without the field."""
        return await super().put(without(record, self.field))

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Answer, then drop the field from the answered record."""
        written = await super().answer(request_id, version, update)
        if written is None or not self.on_answer:
            return written
        return replace(written, record=without(written.record, self.field))
