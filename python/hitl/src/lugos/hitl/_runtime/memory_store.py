# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The reference in-memory ApprovalStore (ADR 0004, section 4).

`to_json` and `from_json` let a test simulate a restart; durable stores are the caller's adapters.
"""

from collections.abc import Sequence
from dataclasses import replace

from lugos.core import (
    ApprovalRecord,
    ApprovalUpdate,
    ApprovalWrite,
    JsonValue,
    LugosError,
    RunClaim,
    SerializedRunState,
    StoredRun,
    approval_record_from_json,
    approval_record_to_json,
    run_state_from_json,
    run_state_to_json,
)

_META = ("tenant", "labels", "updatedAt")
"""What a row of the JSON form may keep beside its value: a managed store's tenant, labels and
time. The plain store keeps a row's tenant apart, and writes no labels and no time."""

_Key = tuple[str | None, str]
"""A row's tenant (None: unscoped) and id."""


class MemoryApprovalStore:
    """An in-memory `ApprovalStore` that serializes to JSON, for tests and single processes.

    Each method reads, decides and writes without awaiting, so concurrent writes never lose one
    another. Rows keep the order in which their ids were first written, as the reference's.
    """

    def __init__(self) -> None:
        """Start empty; use `memory_approval_store` or `from_json`."""
        self._runs: dict[_Key, StoredRun] = {}
        self._records: dict[_Key, ApprovalRecord] = {}

    async def save_run(self, run_id: str, state: SerializedRunState) -> None:
        """Store a new latest state of the run, unclaimed, with a new version."""
        held = self._runs.get((None, run_id))
        version = (0 if held is None else held.version) + 1
        self._runs[(None, run_id)] = StoredRun(state=state, version=version, claimed=False)

    async def load_run(self, run_id: str) -> StoredRun | None:
        """Return the run's latest state, or None."""
        return self._runs.get((None, run_id))

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Claim the run when `version` is current and unclaimed; None for an unknown run."""
        run = self._runs.get((None, run_id))
        if run is None:
            return None
        if run.claimed or run.version != version:
            return RunClaim(kind="conflict", run=run)
        claimed = replace(run, claimed=True)
        self._runs[(None, run_id)] = claimed
        return RunClaim(kind="ok", run=claimed)

    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Store a new record; `conflict` with the stored one when its `request_id` exists."""
        stored = self._records.get((None, record.request_id))
        if stored is not None:
            return ApprovalWrite(kind="conflict", record=stored)
        self._records[(None, record.request_id)] = record
        return ApprovalWrite(kind="ok", record=record)

    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Return the record of `request_id`, or None."""
        return self._records.get((None, request_id))

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Apply `update` and increment the version when `version` is current; None if unknown."""
        stored = self._records.get((None, request_id))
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
            version=version + 1,
        )
        self._records[(None, request_id)] = record
        return ApprovalWrite(kind="ok", record=record)

    async def pending_for(self, assignee: str | None = None) -> Sequence[ApprovalRecord]:
        """List the stored pending records by `created_at`, for one assignee or all."""
        pending = [
            record
            for (tenant, _), record in self._records.items()
            if tenant is None
            and record.status == "pending"
            and (assignee is None or assignee in record.assignees)
        ]
        return sorted(pending, key=lambda record: record.created_at)

    async def for_run(self, run_id: str) -> Sequence[ApprovalRecord]:
        """List the records of one run."""
        return [
            record
            for (tenant, _), record in self._records.items()
            if tenant is None and record.run_id == run_id
        ]

    def to_json(self) -> JsonValue:
        """Return the store's JSON form, the reference's: `{ runs, records }`, rows in order."""
        runs: list[JsonValue] = [
            _scoped(
                tenant,
                {
                    "runId": run_id,
                    "state": run_state_to_json(run.state),
                    "version": run.version,
                    "claimed": run.claimed,
                },
            )
            for (tenant, run_id), run in self._runs.items()
        ]
        records: list[JsonValue] = [
            _scoped(tenant, approval_record_to_json(record))
            for (tenant, _), record in self._records.items()
        ]
        return {"runs": runs, "records": records}

    @staticmethod
    def from_json(value: JsonValue) -> "MemoryApprovalStore":
        """Return a store holding what `to_json` returned, for example after a JSON round trip.

        A form written by a managed store keeps each row's tenant apart and drops its labels and
        time. Any other form raises `LugosError` with the code `wire_invalid`.
        """
        store = MemoryApprovalStore()
        if not isinstance(value, dict) or set(value) != {"runs", "records"}:
            raise LugosError("wire_invalid", "store must be an object { runs, records }")
        runs, records = value["runs"], value["records"]
        if not isinstance(runs, list) or not isinstance(records, list):
            raise LugosError("wire_invalid", "store.runs and store.records must be arrays")
        for index, row in enumerate(runs):
            where = f"store.runs[{index}]"
            tenant, fields = _unscoped(row, where)
            run_id, version, claimed = (
                fields.get("runId"),
                fields.get("version"),
                fields.get("claimed"),
            )
            if (
                set(fields) != {"runId", "state", "version", "claimed"}
                or not isinstance(run_id, str)
                or not isinstance(version, int)
                or isinstance(version, bool)
                or not isinstance(claimed, bool)
            ):
                raise LugosError("wire_invalid", f"{where} is not a stored run")
            state = run_state_from_json(fields["state"], f"{where}.state")
            store._runs[(tenant, run_id)] = StoredRun(state=state, version=version, claimed=claimed)
        for index, row in enumerate(records):
            where = f"store.records[{index}]"
            tenant, fields = _unscoped(row, where)
            record = approval_record_from_json(fields, where)
            store._records[(tenant, record.request_id)] = record
        return store


def _scoped(tenant: str | None, row: dict[str, JsonValue]) -> JsonValue:
    return row if tenant is None else {**row, "tenant": tenant}


def _unscoped(row: JsonValue, where: str) -> tuple[str | None, dict[str, JsonValue]]:
    """Return a row's tenant, and its fields without the managed store's tenant, labels and time."""
    if not isinstance(row, dict):
        raise LugosError("wire_invalid", f"{where} must be an object")
    tenant = row.get("tenant")
    if tenant is not None and not isinstance(tenant, str):
        raise LugosError("wire_invalid", f"{where}.tenant must be a string")
    return tenant, {key: item for key, item in row.items() if key not in _META}


def memory_approval_store() -> MemoryApprovalStore:
    """Return an empty in-memory `ApprovalStore`, for tests and single-process applications."""
    return MemoryApprovalStore()
