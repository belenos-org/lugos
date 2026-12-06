# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The shapes of managed stores (ADR 0017, sections 2 to 5), declared structurally.

`lugos.hitl` declares the same shapes, as typed dicts and protocols, so that its memory stores fit
these without a dependency between the two distributions. Also the paging and validation that
`memory_conversation_store` uses.
"""

import math
from collections.abc import Mapping, Sequence
from typing import Literal, NotRequired, Protocol, TypedDict

from lugos.core import (
    ApprovalRecord,
    ApprovalUpdate,
    ApprovalWrite,
    ConversationExchange,
    Lease,
    LugosConfigError,
    RunClaim,
    RunRecord,
    RunStatus,
    RunWrite,
    SerializedRunState,
    StoredRun,
)


class ScopeShape(TypedDict, total=False):
    """A managed store method's scope: `tenant` partitions every method, absent included."""

    tenant: str
    labels: Mapping[str, str]


class SummaryShape(TypedDict):
    """One listed unit: its id, last write time and labels, and a run's status."""

    id: str
    updated_at: int
    labels: Mapping[str, str]
    status: NotRequired[RunStatus]


class ListQueryShape(TypedDict):
    """`list`'s query: an integer `limit` from 1 to 1,000, an opaque `cursor`, closed filters."""

    limit: int
    cursor: NotRequired[str]
    labels: NotRequired[Mapping[str, str]]
    updated_before: NotRequired[float]
    updated_after: NotRequired[float]
    status: NotRequired[Sequence[RunStatus]]


class PruneQueryShape(TypedDict):
    """`prune`'s query: units last written before a finite `before`, at most `limit` of them."""

    before: float
    limit: NotRequired[int]
    status: NotRequired[Sequence[Literal["ended", "interrupted"]]]


class PageShape(TypedDict):
    """One page of `list`: its summaries, and the cursor of the next page unless it is the last."""

    items: Sequence[SummaryShape]
    cursor: NotRequired[str]


class LifecycleShape(Protocol):
    """The lifecycle methods of a managed store."""

    async def delete(self, id: str, *, scope: ScopeShape | None = None) -> Literal["ok", "missing"]:
        """Delete the unit `id`; `missing` when there is none."""
        ...

    async def prune(
        self, query: PruneQueryShape, *, scope: ScopeShape | None = None
    ) -> Sequence[str]:
        """Delete the units last written before `query["before"]`; return their ids."""
        ...

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """Return one page of summaries ordered by `(updated_at, id)`."""
        ...


class ManagedRunStoreShape(LifecycleShape, Protocol):
    """A managed run store: the `RunStore` port, each method under an optional scope."""

    async def create(
        self, record: RunRecord, *, scope: ScopeShape | None = None
    ) -> Literal["ok", "conflict"]:
        """Store a new record; `conflict` when its `run_id` exists."""
        ...

    async def load(self, run_id: str, *, scope: ScopeShape | None = None) -> RunRecord | None:
        """Return the run's record, or None."""
        ...

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int, *, scope: ScopeShape | None = None
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Take the run's lease at `version`; None for an unknown run."""
        ...

    async def write(
        self,
        run_id: str,
        owner: str,
        version: int,
        update: RunWrite,
        *,
        scope: ScopeShape | None = None,
    ) -> Literal["ok", "lost"]:
        """Apply `update` under the lease of `owner` at `version`."""
        ...


class ManagedApprovalStoreShape(LifecycleShape, Protocol):
    """A managed approval store: the `ApprovalStore` port, each method under an optional scope.

    Its unit is a run id: the stored run and every approval record of the run.
    """

    async def save_run(
        self, run_id: str, state: SerializedRunState, *, scope: ScopeShape | None = None
    ) -> None:
        """Store a new latest state of the run, unclaimed, with a new version."""
        ...

    async def load_run(self, run_id: str, *, scope: ScopeShape | None = None) -> StoredRun | None:
        """Return the run's latest state, or None."""
        ...

    async def claim_run(
        self, run_id: str, version: int, *, scope: ScopeShape | None = None
    ) -> RunClaim | None:
        """Claim the run when `version` is current and unclaimed; None for an unknown run."""
        ...

    async def put(
        self, record: ApprovalRecord, *, scope: ScopeShape | None = None
    ) -> ApprovalWrite:
        """Store a new record; `conflict` with the stored one when its `request_id` exists."""
        ...

    async def get(
        self, request_id: str, *, scope: ScopeShape | None = None
    ) -> ApprovalRecord | None:
        """Return the record of `request_id`, or None."""
        ...

    async def answer(
        self,
        request_id: str,
        version: int,
        update: ApprovalUpdate,
        *,
        scope: ScopeShape | None = None,
    ) -> ApprovalWrite | None:
        """Apply `update` when `version` is current; None for an unknown request."""
        ...

    async def pending_for(
        self, assignee: str | None = None, *, scope: ScopeShape | None = None
    ) -> Sequence[ApprovalRecord]:
        """List the pending records by `created_at`, for one assignee or all."""
        ...

    async def for_run(
        self, run_id: str, *, scope: ScopeShape | None = None
    ) -> Sequence[ApprovalRecord]:
        """List the records of one run."""
        ...


class ManagedConversationStoreShape(LifecycleShape, Protocol):
    """A managed conversation store: the `ConversationStore` port under an optional scope."""

    async def load(
        self, conversation_id: str, last: int, *, scope: ScopeShape | None = None
    ) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges of the conversation, in append order."""
        ...

    async def append(
        self,
        conversation_id: str,
        exchange: ConversationExchange,
        *,
        scope: ScopeShape | None = None,
    ) -> None:
        """Append one exchange, unless the conversation holds its run already."""
        ...


def _fail(what: str) -> LugosConfigError:
    return LugosConfigError(f"memory store: {what}")


def stamp(time: object) -> int:
    """Return a time the clock read; one that is not an integer raises `LugosConfigError` (D-20)."""
    if not isinstance(time, int) or isinstance(time, bool):
        raise _fail("the clock gives integer milliseconds")
    return time


def tenant_of(scope: ScopeShape | None) -> str | None:
    """Return the tenant of a scope; the empty tenant raises `LugosConfigError`."""
    tenant = None if scope is None else scope.get("tenant")
    if tenant == "":
        raise _fail("the tenant is the empty string")
    return tenant


def _is_limit(limit: int) -> bool:
    return 1 <= limit <= 1_000


def check_prune(query: PruneQueryShape) -> None:
    """Raise `LugosConfigError` unless `before` is finite and `limit` from 1 to 1,000."""
    if not math.isfinite(query["before"]):
        raise _fail("prune needs a finite `before`")
    limit = query.get("limit")
    if limit is not None and not _is_limit(limit):
        raise _fail("`limit` is an integer from 1 to 1,000")


def _after(cursor: str | None) -> tuple[int, str] | None:
    """Read a cursor `updated_at:id`; its time must write back as it reads."""
    if cursor is None:
        return None
    at, colon, id = cursor.partition(":")
    try:
        time = int(at)
    except ValueError:
        time = None
    if not colon or time is None or str(time) != at:
        raise _fail("the cursor was not issued by this store")
    return time, id


def page(summaries: Sequence[SummaryShape], query: ListQueryShape) -> PageShape:
    """Return one page of `summaries` for `query`, ordered by `(updated_at, id)`.

    Raise `LugosConfigError` for an invalid limit, time filter or cursor.
    """
    limit = query["limit"]
    if not _is_limit(limit):
        raise _fail("`limit` is an integer from 1 to 1,000")
    before, after_time = query.get("updated_before"), query.get("updated_after")
    for time in (before, after_time):
        if time is not None and not math.isfinite(time):
            raise _fail("a time filter is not finite")
    after = _after(query.get("cursor"))
    labels = query.get("labels", {})
    status = query.get("status")
    kept = sorted(
        (
            item
            for item in summaries
            if all(item["labels"].get(key) == value for key, value in labels.items())
            and (before is None or item["updated_at"] < before)
            and (after_time is None or item["updated_at"] >= after_time)
            and (status is None or item.get("status") in status)
            and (after is None or (item["updated_at"], item["id"]) > after)
        ),
        key=lambda item: (item["updated_at"], item["id"]),
    )
    items = kept[:limit]
    if len(kept) > limit:
        last = items[-1]
        return {"items": items, "cursor": f"{last['updated_at']}:{last['id']}"}
    return {"items": items}
