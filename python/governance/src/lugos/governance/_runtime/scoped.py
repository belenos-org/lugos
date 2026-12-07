# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Scoped views (ADR 0017, section 4): a managed store bound to one scope.

A view has the core port's methods and the lifecycle methods, with no `scope` argument, so it goes
wherever a core store goes, and it cannot be scoped again.
"""

from collections.abc import Sequence
from typing import Literal, Protocol, TypeGuard, overload

from lugos.core import (
    ApprovalRecord,
    ApprovalUpdate,
    ApprovalWrite,
    ConversationExchange,
    Lease,
    LugosConfigError,
    RunClaim,
    RunRecord,
    RunWrite,
    SerializedRunState,
    StoredRun,
)

from .._domain.stores import ListPage, ListQuery, PruneQuery, Scope
from .managed import Lifecycle, ManagedApprovalStore, ManagedConversationStore, ManagedRunStore


class ScopedLifecycle(Protocol):
    """The lifecycle methods of a view: those of its store, under the view's scope."""

    async def delete(self, id: str) -> Literal["ok", "missing"]:
        """Delete the record `id`; `missing` when there is none."""
        ...

    async def prune(self, query: PruneQuery) -> Sequence[str]:
        """Delete the records last written before `query["before"]`; return their ids."""
        ...

    async def list(self, query: ListQuery) -> ListPage:
        """Return one page of summaries ordered by `(updated_at, id)`."""
        ...


class _View:
    """The lifecycle methods every view shares, under its scope."""

    def __init__(self, store: Lifecycle, scope: Scope) -> None:
        self._lifecycle = store
        self._scope = scope

    async def delete(self, id: str) -> Literal["ok", "missing"]:
        """Delete the record `id` under the view's scope; `missing` when there is none."""
        return await self._lifecycle.delete(id, scope=self._scope)

    async def prune(self, query: PruneQuery) -> Sequence[str]:
        """Delete the records last written before `query["before"]` under the view's scope."""
        return await self._lifecycle.prune(query, scope=self._scope)

    async def list(self, query: ListQuery) -> ListPage:
        """Return one page of the view's summaries ordered by `(updated_at, id)`."""
        return await self._lifecycle.list(query, scope=self._scope)


class RunStoreView(_View):
    """A run store bound to one scope: it goes wherever a `RunStore` goes."""

    def __init__(self, store: ManagedRunStore, scope: Scope) -> None:
        """Bind `store` to `scope`; use `scoped`."""
        super().__init__(store, scope)
        self._store = store

    async def create(self, record: RunRecord) -> Literal["ok", "conflict"]:
        """Store a new record under the view's scope."""
        return await self._store.create(record, scope=self._scope)

    async def load(self, run_id: str) -> RunRecord | None:
        """Return the run's record under the view's scope, or None."""
        return await self._store.load(run_id, scope=self._scope)

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Take the run's lease at `version` under the view's scope."""
        return await self._store.acquire(run_id, version, lease, now, scope=self._scope)

    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        """Apply `update` under the lease of `owner` at `version`, under the view's scope."""
        return await self._store.write(run_id, owner, version, update, scope=self._scope)


class ApprovalStoreView(_View):
    """An approval store bound to one scope: it goes wherever an `ApprovalStore` goes."""

    def __init__(self, store: ManagedApprovalStore, scope: Scope) -> None:
        """Bind `store` to `scope`; use `scoped`."""
        super().__init__(store, scope)
        self._store = store

    async def save_run(self, run_id: str, state: SerializedRunState) -> None:
        """Store a new latest state of the run under the view's scope."""
        await self._store.save_run(run_id, state, scope=self._scope)

    async def load_run(self, run_id: str) -> StoredRun | None:
        """Return the run's latest state under the view's scope, or None."""
        return await self._store.load_run(run_id, scope=self._scope)

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Claim the run under the view's scope."""
        return await self._store.claim_run(run_id, version, scope=self._scope)

    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Store a new record under the view's scope."""
        return await self._store.put(record, scope=self._scope)

    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Return the record of `request_id` under the view's scope, or None."""
        return await self._store.get(request_id, scope=self._scope)

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Apply `update` when `version` is current, under the view's scope."""
        return await self._store.answer(request_id, version, update, scope=self._scope)

    async def pending_for(self, assignee: str | None = None) -> Sequence[ApprovalRecord]:
        """List the pending records under the view's scope, for one assignee or all."""
        return await self._store.pending_for(assignee, scope=self._scope)

    async def for_run(self, run_id: str) -> Sequence[ApprovalRecord]:
        """List the records of one run under the view's scope."""
        return await self._store.for_run(run_id, scope=self._scope)


class ConversationStoreView(_View):
    """A conversation store bound to one scope: it goes wherever a `ConversationStore` goes."""

    def __init__(self, store: ManagedConversationStore, scope: Scope) -> None:
        """Bind `store` to `scope`; use `scoped`."""
        super().__init__(store, scope)
        self._store = store

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges of the conversation under the view's scope."""
        return await self._store.load(conversation_id, last, scope=self._scope)

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append one exchange under the view's scope."""
        await self._store.append(conversation_id, exchange, scope=self._scope)


def is_runs(store: object) -> TypeGuard[ManagedRunStore]:
    """Whether a managed store is a run store: it has `acquire`."""
    return hasattr(store, "acquire")


def is_approvals(store: object) -> TypeGuard[ManagedApprovalStore]:
    """Whether a managed store is an approval store: it has `claim_run`."""
    return hasattr(store, "claim_run")


def is_view(store: object) -> bool:
    """Whether `store` is a view, which has no kind (divergence D-30)."""
    return isinstance(store, _View)


def is_conversations(store: object) -> TypeGuard[ManagedConversationStore]:
    """Whether a managed store is a conversation store: it has `append`."""
    return hasattr(store, "append")


@overload
def scoped(store: ManagedRunStore, scope: Scope) -> RunStoreView: ...
@overload
def scoped(store: ManagedApprovalStore, scope: Scope) -> ApprovalStoreView: ...
@overload
def scoped(store: ManagedConversationStore, scope: Scope) -> ConversationStoreView: ...
def scoped(store: Lifecycle, scope: Scope) -> _View:
    """Return a view of `store` bound to `scope`: each method forwards to the store with `scope`.

    Build one per request, where the tenant and the subject are known. A view is bound to its
    scope: scoping it again raises `LugosConfigError` (divergence D-30).
    """
    if is_view(store):
        raise LugosConfigError("a view is bound to its scope: it cannot be scoped again")
    if is_runs(store):
        return RunStoreView(store, scope)
    if is_approvals(store):
        return ApprovalStoreView(store, scope)
    assert is_conversations(store)
    return ConversationStoreView(store, scope)
