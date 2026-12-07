# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Audited stores (ADR 0017, section 6): `delete` and `prune` give an entry each.

Every other method passes through to the store.
"""

from collections.abc import Sequence
from typing import Generic, Literal, TypeVar, overload

from lugos.core import ApprovalUpdate, ConversationExchange, Lease
from lugos.hitl import ManagedApprovalStoreBase, ManagedRunStoreBase

from .._domain.audit import AuditFields
from .._domain.stores import ListPage, ListQuery, PruneQuery, Scope, StoreKind
from .audit import AuditOptions, send
from .managed import Lifecycle, ManagedConversationStore
from .scoped import is_approvals, is_conversations, is_runs

Record = TypeVar("Record")
Write = TypeVar("Write")
State = TypeVar("State")
Stored = TypeVar("Stored")
Claim = TypeVar("Claim")
Request = TypeVar("Request")
Written = TypeVar("Written")


class _Audited:
    """The lifecycle methods every audited store shares."""

    def __init__(self, store: Lifecycle, kind: StoreKind, options: AuditOptions) -> None:
        self._lifecycle = store
        self._kind: StoreKind = kind
        self._options = options

    async def delete(self, id: str, *, scope: Scope | None = None) -> Literal["ok", "missing"]:
        """Delete the record `id`, then give a `store.deleted` entry."""
        outcome = await self._lifecycle.delete(id, scope=scope)
        kind = self._kind
        fields: AuditFields = {"type": "store.deleted", "store": kind, "id": id, "outcome": outcome}
        await send(self._options, fields, scope or {})
        return outcome

    async def prune(self, query: PruneQuery, *, scope: Scope | None = None) -> Sequence[str]:
        """Prune the records, then give a `store.pruned` entry with their count."""
        deleted = await self._lifecycle.prune(query, scope=scope)
        count, before = len(deleted), query["before"]
        fields: AuditFields = {"type": "store.pruned", "store": self._kind, "count": count}
        fields["before"] = before
        await send(self._options, fields, scope or {})
        return deleted

    async def list(self, query: ListQuery, *, scope: Scope | None = None) -> ListPage:
        """Return one page of summaries, as the store does."""
        return await self._lifecycle.list(query, scope=scope)


class AuditedRunStore(_Audited, Generic[Record, Write]):
    """A managed run store whose `delete` and `prune` give audit entries."""

    def __init__(self, store: ManagedRunStoreBase[Record, Write], options: AuditOptions) -> None:
        """Wrap `store`; use `audited`."""
        super().__init__(store, "run", options)
        self._store = store

    async def create(
        self, record: Record, *, scope: Scope | None = None
    ) -> Literal["ok", "conflict"]:
        """Store a new record, as the store does."""
        return await self._store.create(record, scope=scope)

    async def load(self, run_id: str, *, scope: Scope | None = None) -> Record | None:
        """Return the run's record, as the store does."""
        return await self._store.load(run_id, scope=scope)

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int, *, scope: Scope | None = None
    ) -> tuple[Literal["ok", "conflict"], Record] | None:
        """Take the run's lease, as the store does."""
        return await self._store.acquire(run_id, version, lease, now, scope=scope)

    async def write(
        self, run_id: str, owner: str, version: int, update: Write, *, scope: Scope | None = None
    ) -> Literal["ok", "lost"]:
        """Apply `update` under a lease, as the store does."""
        return await self._store.write(run_id, owner, version, update, scope=scope)


class AuditedApprovalStore(_Audited, Generic[State, Stored, Claim, Request, Written]):
    """A managed approval store whose `delete` and `prune` give audit entries."""

    def __init__(
        self,
        store: ManagedApprovalStoreBase[State, Stored, Claim, Request, Written],
        options: AuditOptions,
    ) -> None:
        """Wrap `store`; use `audited`."""
        super().__init__(store, "approval", options)
        self._store = store

    async def save_run(self, run_id: str, state: State, *, scope: Scope | None = None) -> None:
        """Store a new latest state of the run, as the store does."""
        await self._store.save_run(run_id, state, scope=scope)

    async def load_run(self, run_id: str, *, scope: Scope | None = None) -> Stored | None:
        """Return the run's latest state, as the store does."""
        return await self._store.load_run(run_id, scope=scope)

    async def claim_run(
        self, run_id: str, version: int, *, scope: Scope | None = None
    ) -> Claim | None:
        """Claim the run, as the store does."""
        return await self._store.claim_run(run_id, version, scope=scope)

    async def put(self, record: Request, *, scope: Scope | None = None) -> Written:
        """Store a new record, as the store does."""
        return await self._store.put(record, scope=scope)

    async def get(self, request_id: str, *, scope: Scope | None = None) -> Request | None:
        """Return the record of `request_id`, as the store does."""
        return await self._store.get(request_id, scope=scope)

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate, *, scope: Scope | None = None
    ) -> Written | None:
        """Apply `update` when `version` is current, as the store does."""
        return await self._store.answer(request_id, version, update, scope=scope)

    async def pending_for(
        self, assignee: str | None = None, *, scope: Scope | None = None
    ) -> Sequence[Request]:
        """List the pending records, as the store does."""
        return await self._store.pending_for(assignee, scope=scope)

    async def for_run(self, run_id: str, *, scope: Scope | None = None) -> Sequence[Request]:
        """List the records of one run, as the store does."""
        return await self._store.for_run(run_id, scope=scope)


class AuditedConversationStore(_Audited):
    """A managed conversation store whose `delete` and `prune` give audit entries."""

    def __init__(self, store: ManagedConversationStore, options: AuditOptions) -> None:
        """Wrap `store`; use `audited`."""
        super().__init__(store, "conversation", options)
        self._store = store

    async def load(
        self, conversation_id: str, last: int, *, scope: Scope | None = None
    ) -> Sequence[ConversationExchange]:
        """Return the last exchanges of the conversation, as the store does."""
        return await self._store.load(conversation_id, last, scope=scope)

    async def append(
        self, conversation_id: str, exchange: ConversationExchange, *, scope: Scope | None = None
    ) -> None:
        """Append one exchange, as the store does."""
        await self._store.append(conversation_id, exchange, scope=scope)


@overload
def audited(
    store: ManagedRunStoreBase[Record, Write], options: AuditOptions
) -> AuditedRunStore[Record, Write]: ...
@overload
def audited(
    store: ManagedApprovalStoreBase[State, Stored, Claim, Request, Written], options: AuditOptions
) -> AuditedApprovalStore[State, Stored, Claim, Request, Written]: ...
@overload
def audited(store: ManagedConversationStore, options: AuditOptions) -> AuditedConversationStore: ...
def audited(store: Lifecycle, options: AuditOptions) -> _Audited:
    """Return `store`, whose `delete` gives a `store.deleted` entry and `prune` a `store.pruned`.

    The entry carries the tenant of the call's scope, once the operation is done: none for an
    unscoped call, whatever `options.tenant` says, since an absent tenant is its own partition. A
    sink failure then raises `audit_failed`: the deletion stands.
    """
    if is_runs(store):
        return AuditedRunStore(store, options)
    if is_approvals(store):
        return AuditedApprovalStore(store, options)
    assert is_conversations(store)
    return AuditedConversationStore(store, options)
