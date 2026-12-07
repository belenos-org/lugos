# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The reference in-memory ApprovalStore (ADR 0004, section 4), managed (ADR 0017, section 5).

`to_json` and `from_json` let a test simulate a restart; durable stores are the caller's adapters.
"""

from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Generic, Literal, TypedDict, TypeVar, overload

from lugos.core import (
    ApprovalRecord,
    ApprovalUpdate,
    ApprovalWrite,
    Clock,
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

from .._domain.slots import ApprovalRecordOf, ApprovalWriteOf, RunClaimOf, StoredRunOf
from .managed import (
    LabelsShape,
    ListQueryShape,
    ManagedApprovalStoreOf,
    PageShape,
    PruneQueryShape,
    Row,
    ScopeShape,
    SummaryShape,
    Table,
    check_prune,
    page,
    zero_clock,
)

_META = ("tenant", "labels", "updatedAt")
"""What a row of the JSON form keeps beside its value; absent in a form written before M14."""

V = TypeVar("V")
State = TypeVar("State")
Stored = TypeVar("Stored", bound=StoredRunOf[object])
Claim = TypeVar("Claim")
Request = TypeVar("Request", bound=ApprovalRecordOf[object])
Written = TypeVar("Written")


class _Meta(TypedDict):
    tenant: str | None
    labels: LabelsShape
    updated_at: int


class MemoryApprovalStoreOf(Generic[State, Stored, Claim, Request, Written]):
    """An in-memory approval store over the state and record classes given.

    See `MemoryApprovalStore`. It copies a record with `dataclasses.replace`, so it keeps whatever
    its slots hold; a subclass builds its stored runs, claims and writes.
    """

    def __init__(
        self,
        clock: Clock | None = None,
        runs: Sequence[Row[Stored]] = (),
        records: Sequence[Row[Request]] = (),
    ) -> None:
        """Start with `runs` and `records`; use `memory_approval_store`."""
        stamp = zero_clock() if clock is None else clock
        self._runs = Table[Stored](stamp, runs)
        self._records = Table[Request](stamp, records)

    def _stored(self, state: State, version: int) -> Stored:
        """Return an unclaimed stored run."""
        raise NotImplementedError

    def _claim(self, kind: Literal["ok", "conflict"], run: Stored) -> Claim:
        """Return the outcome of `claim_run`."""
        raise NotImplementedError

    def _written(self, kind: Literal["ok", "conflict"], record: Request) -> Written:
        """Return the outcome of `put` or `answer`."""
        raise NotImplementedError

    def _for_run(self, run_id: str, scope: ScopeShape | None) -> list[Row[Request]]:
        return [row for row in self._records.rows(scope) if row.value.run_id == run_id]

    def _units(self, scope: ScopeShape | None) -> list[SummaryShape]:
        """One summary per run id: its last write, and the labels of its first written part."""
        units: dict[str, SummaryShape] = {}
        parts: list[tuple[str, Row[Stored] | Row[Request]]] = [
            *((row.id, row) for row in self._runs.rows(scope)),
            *((row.value.run_id, row) for row in self._records.rows(scope)),
        ]
        for id, row in parts:
            unit = units.get(id)
            updated_at = max(0 if unit is None else unit["updated_at"], row.updated_at)
            labels = row.labels if unit is None else unit["labels"]
            units[id] = {"id": id, "updated_at": updated_at, "labels": labels}
        return list(units.values())

    def _remove(self, run_id: str, scope: ScopeShape | None) -> bool:
        """Delete a run id's unit, its stored run and its records; whether any was there."""
        parts = self._for_run(run_id, scope)
        stored = self._runs.delete(run_id, scope)
        for row in parts:
            self._records.delete(row.id, scope)
        return stored or len(parts) > 0

    async def save_run(self, run_id: str, state: State, *, scope: ScopeShape | None = None) -> None:
        """Store a new latest state of the run, unclaimed, with a new version."""
        held = self._runs.get(run_id, scope)
        self._runs.set(
            run_id, self._stored(state, (0 if held is None else held.version) + 1), scope
        )

    async def load_run(self, run_id: str, *, scope: ScopeShape | None = None) -> Stored | None:
        """Return the run's latest state, or None."""
        return self._runs.get(run_id, scope)

    async def claim_run(
        self, run_id: str, version: int, *, scope: ScopeShape | None = None
    ) -> Claim | None:
        """Claim the run when `version` is current and unclaimed; None for an unknown run."""
        run = self._runs.get(run_id, scope)
        if run is None:
            return None
        if run.claimed or run.version != version:
            return self._claim("conflict", run)
        claimed = replace(run, claimed=True)
        self._runs.set(run_id, claimed, scope)
        return self._claim("ok", claimed)

    async def put(self, record: Request, *, scope: ScopeShape | None = None) -> Written:
        """Store a new record; `conflict` with the stored one when its `request_id` exists."""
        stored = self._records.get(record.request_id, scope)
        if stored is not None:
            return self._written("conflict", stored)
        self._records.set(record.request_id, record, scope)
        return self._written("ok", record)

    async def get(self, request_id: str, *, scope: ScopeShape | None = None) -> Request | None:
        """Return the record of `request_id`, or None."""
        return self._records.get(request_id, scope)

    async def answer(
        self,
        request_id: str,
        version: int,
        update: ApprovalUpdate,
        *,
        scope: ScopeShape | None = None,
    ) -> Written | None:
        """Apply `update` and increment the version when `version` is current; None if unknown."""
        stored = self._records.get(request_id, scope)
        if stored is None:
            return None
        if stored.version != version:
            return self._written("conflict", stored)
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
        self._records.set(request_id, record, scope)
        return self._written("ok", record)

    async def pending_for(
        self, assignee: str | None = None, *, scope: ScopeShape | None = None
    ) -> Sequence[Request]:
        """List the stored pending records by `created_at`, for one assignee or all."""
        pending = [
            row.value
            for row in self._records.rows(scope)
            if row.value.status == "pending"
            and (assignee is None or assignee in row.value.assignees)
        ]
        return sorted(pending, key=lambda record: record.created_at)

    async def for_run(self, run_id: str, *, scope: ScopeShape | None = None) -> Sequence[Request]:
        """List the records of one run."""
        return [row.value for row in self._for_run(run_id, scope)]

    async def delete(self, id: str, *, scope: ScopeShape | None = None) -> Literal["ok", "missing"]:
        """Delete the unit of a run id: its stored run and records; `missing` when none."""
        return "ok" if self._remove(id, scope) else "missing"

    async def prune(
        self, query: PruneQueryShape, *, scope: ScopeShape | None = None
    ) -> Sequence[str]:
        """Delete the old units that hold a stored run and no request answerable at `before`.

        A unit goes when it was last written before `before`; at most `limit` go. Return their run
        ids. Raise `LugosConfigError` for an invalid query.
        """
        check_prune(query)
        before = query["before"]
        old = [
            unit["id"]
            for unit in self._units(scope)
            if unit["updated_at"] < before
            and self._runs.get(unit["id"], scope) is not None
            and not any(
                row.value.status == "pending" and row.value.expires_at > before
                for row in self._for_run(unit["id"], scope)
            )
        ]
        deleted = old[: query.get("limit", len(old))]
        for id in deleted:
            self._remove(id, scope)
        return deleted

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """Return one page of unit summaries, ordered by `(updated_at, id)`.

        Raise `LugosConfigError` for an invalid limit, cursor or time filter.
        """
        return page(self._units(scope), query)


class MemoryApprovalStore(
    MemoryApprovalStoreOf[SerializedRunState, StoredRun, RunClaim, ApprovalRecord, ApprovalWrite]
):
    """An in-memory `ApprovalStore` that serializes to JSON, for tests and single processes.

    Each method reads, decides and writes without awaiting, so concurrent writes never lose one
    another. Rows keep the order in which their ids were first written, as the reference's. Every
    method takes a keyword `scope` whose tenant is a partition of its own; `delete`, `prune` and
    `list` act on run ids: a run's stored run and every approval record of the run.
    """

    def __init__(
        self,
        clock: Clock | None = None,
        runs: Sequence[Row[StoredRun]] = (),
        records: Sequence[Row[ApprovalRecord]] = (),
    ) -> None:
        """Start with `runs` and `records`; use `memory_approval_store` or `from_json`."""
        super().__init__(clock, runs, records)
        self._managed = clock is not None

    def _stored(self, state: SerializedRunState, version: int) -> StoredRun:
        return StoredRun(state=state, version=version, claimed=False)

    def _claim(self, kind: Literal["ok", "conflict"], run: StoredRun) -> RunClaim:
        return RunClaim(kind=kind, run=run)

    def _written(self, kind: Literal["ok", "conflict"], record: ApprovalRecord) -> ApprovalWrite:
        return ApprovalWrite(kind=kind, record=record)

    def to_json(self) -> JsonValue:
        """Return the store's JSON form, the reference's: `{ runs, records }`, rows in order.

        A store given a clock writes each row's tenant, labels and `updatedAt`; one given none
        writes only a row's tenant, as a store written before M14.
        """
        runs: list[JsonValue] = [
            self._meta(
                row,
                {
                    "runId": row.id,
                    "state": run_state_to_json(row.value.state),
                    "version": row.value.version,
                    "claimed": row.value.claimed,
                },
            )
            for row in self._runs.all()
        ]
        records: list[JsonValue] = [
            self._meta(row, approval_record_to_json(row.value)) for row in self._records.all()
        ]
        return {"runs": runs, "records": records}

    def _meta(self, row: Row[V], fields: dict[str, JsonValue]) -> JsonValue:
        if row.tenant is not None:
            fields["tenant"] = row.tenant
        if self._managed:
            fields["labels"] = dict(row.labels)
            fields["updatedAt"] = row.updated_at
        return fields

    @staticmethod
    def from_json(value: JsonValue, clock: Clock | None = None) -> "MemoryApprovalStore":
        """Return a store holding what `to_json` returned, for example after a JSON round trip.

        A form written before M14 loads as unscoped rows with no labels and `updated_at` 0. Given a
        `clock`, the store is managed, as `memory_approval_store`'s. Any other form raises
        `LugosError` with the code `wire_invalid`.
        """
        if not isinstance(value, dict) or set(value) != {"runs", "records"}:
            raise LugosError("wire_invalid", "store must be an object { runs, records }")
        runs, records = value["runs"], value["records"]
        if not isinstance(runs, list) or not isinstance(records, list):
            raise LugosError("wire_invalid", "store.runs and store.records must be arrays")
        stored: list[Row[StoredRun]] = []
        for index, row in enumerate(runs):
            where = f"store.runs[{index}]"
            fields, meta = _split(row, where)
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
            run = StoredRun(state=state, version=version, claimed=claimed)
            stored.append(Row(id=run_id, value=run, **meta))
        requests: list[Row[ApprovalRecord]] = []
        for index, row in enumerate(records):
            where = f"store.records[{index}]"
            fields, meta = _split(row, where)
            record = approval_record_from_json(fields, where)
            requests.append(Row(id=record.request_id, value=record, **meta))
        return MemoryApprovalStore(clock, stored, requests)


def _split(row: JsonValue, where: str) -> tuple[dict[str, JsonValue], _Meta]:
    """Return a row's fields without its tenant, labels and time, and those three."""
    if not isinstance(row, dict):
        raise LugosError("wire_invalid", f"{where} must be an object")
    tenant, labels, updated_at = row.get("tenant"), row.get("labels", {}), row.get("updatedAt", 0)
    if tenant is not None and not isinstance(tenant, str):
        raise LugosError("wire_invalid", f"{where}.tenant must be a string")
    if not isinstance(labels, dict) or not all(isinstance(v, str) for v in labels.values()):
        raise LugosError("wire_invalid", f"{where}.labels must map strings to strings")
    if not isinstance(updated_at, int) or isinstance(updated_at, bool):
        raise LugosError("wire_invalid", f"{where}.updatedAt must be an integer")
    meta: _Meta = {
        "tenant": tenant,
        "labels": {key: str(item) for key, item in labels.items()},
        "updated_at": updated_at,
    }
    return {key: item for key, item in row.items() if key not in _META}, meta


@dataclass(frozen=True, slots=True, kw_only=True)
class _Stored(Generic[State]):
    state: State
    version: int
    claimed: bool


@dataclass(frozen=True, slots=True, kw_only=True)
class _Claim(Generic[State]):
    kind: Literal["ok", "conflict"]
    run: StoredRunOf[State]


@dataclass(frozen=True, slots=True, kw_only=True)
class _Written(Generic[State]):
    kind: Literal["ok", "conflict"]
    record: ApprovalRecordOf[State]


class _Opaque(
    MemoryApprovalStoreOf[
        JsonValue,
        StoredRunOf[JsonValue],
        RunClaimOf[JsonValue],
        ApprovalRecordOf[JsonValue],
        ApprovalWriteOf[JsonValue],
    ]
):
    """A memory approval store whose state and ask slots are `JsonValue`."""

    def _stored(self, state: JsonValue, version: int) -> StoredRunOf[JsonValue]:
        return _Stored(state=state, version=version, claimed=False)

    def _claim(
        self, kind: Literal["ok", "conflict"], run: StoredRunOf[JsonValue]
    ) -> RunClaimOf[JsonValue]:
        return _Claim(kind=kind, run=run)

    def _written(
        self, kind: Literal["ok", "conflict"], record: ApprovalRecordOf[JsonValue]
    ) -> ApprovalWriteOf[JsonValue]:
        return _Written(kind=kind, record=record)


@overload
def memory_approval_store(
    clock: Clock | None = None, *, opaque: Literal[False] = False
) -> MemoryApprovalStore: ...
@overload
def memory_approval_store(
    clock: Clock | None = None, *, opaque: Literal[True]
) -> ManagedApprovalStoreOf[JsonValue, JsonValue]: ...
def memory_approval_store(
    clock: Clock | None = None, *, opaque: bool = False
) -> MemoryApprovalStore | ManagedApprovalStoreOf[JsonValue, JsonValue]:
    """Return an empty in-memory `ApprovalStore`, for tests and single-process applications.

    Given a `clock`, it is a managed store whose JSON form carries each row's labels and
    `updatedAt`: every write stamps `updated_at` with `clock`. Every method takes a keyword
    `scope` whose tenant is a partition of its own, the unscoped one included. With `opaque=True`
    its state and ask slots are `JsonValue`, as an encrypting wrapper's inner store needs; that
    store has no JSON form.
    """
    return _Opaque(clock) if opaque else MemoryApprovalStore(clock)
