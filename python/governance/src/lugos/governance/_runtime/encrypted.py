# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Encrypting store wrappers (ADR 0017, section 7; ADR 0021, sections 5 and 6).

Content is sealed on the way in and opened on the way out; what a store compares, filters or
orders on stays clear. A write re-seals only the fields it writes, with the ring's current key.
A string slot holds an envelope's JSON text, a JSON slot the envelope itself.
"""

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, replace
from typing import Generic, Literal, TypeAlias, TypeGuard, TypeVar, overload

from lugos.core import (
    UNSET,
    Absent,
    ApprovalAction,
    ApprovalRecord,
    ApprovalStatus,
    ApprovalUpdate,
    ApprovalWrite,
    Attached,
    Coded,
    ContentPart,
    ConversationExchange,
    Effect,
    Elicitation,
    ErrorEnd,
    FilePart,
    ImagePart,
    JournalEntry,
    JsonValue,
    Lease,
    LugosConfigError,
    LugosError,
    OutcomeUnknown,
    Returned,
    RunClaim,
    RunEnd,
    RunInput,
    RunRecord,
    RunStatus,
    RunWrite,
    SerializedRunState,
    StoredRun,
    TextPart,
    json_text,
    part_from_json,
    part_to_json,
    run_state_from_json,
    run_state_to_json,
)
from lugos.hitl import (
    ApprovalRecordOf,
    ManagedApprovalStoreOf,
    ManagedRunStoreOf,
    RunRecordOf,
    StoredRunOf,
)

from .._domain.stores import ListPage, ListQuery, PruneQuery, Scope, StoreKind
from .cipher import Place, checked_factory, open_sealed, seal
from .keys import AeadFactory, KeyRing
from .managed import Lifecycle, ManagedConversationStore
from .scoped import is_conversations, is_view

S = TypeVar("S")
T = TypeVar("T")
Change: TypeAlias = Callable[[str, T], Awaitable[T]]
Parts: TypeAlias = tuple[ContentPart, ...]
Text: TypeAlias = Callable[[str, str], Awaitable[str]]


@dataclass(frozen=True, slots=True, kw_only=True)
class EncryptOptions:
    """The options of `encrypted`.

    `keys` is the caller's key ring, read at every operation. `aead` builds the AES-256-GCM of one
    32-byte key, such as `cryptography`'s `AESGCM`; `encrypted` checks it once against two CAVP
    known-answer vectors, sealing and opening each and refusing each with a bit flipped, and raises
    `LugosConfigError` if it does not match.
    """

    keys: KeyRing
    aead: AeadFactory


class _Box:
    """Seals and opens the values of one store kind and record under one scope."""

    def __init__(
        self, options: EncryptOptions, kind: StoreKind, id: str, scope: Scope | None
    ) -> None:
        self._options, self._id, self._scope = options, id, scope
        self._kind: StoreKind = kind

    async def seal(self, field: str, value: JsonValue) -> JsonValue:
        place = Place(self._kind, self._id, field)
        return await seal(value, self._options.keys, self._options.aead, self._scope, place)

    async def text(self, field: str, value: JsonValue) -> str:
        """Seal `value` (a text, or parts as JSON) as the JSON text of its envelope."""
        return json_text(await self.seal(field, value))

    async def json(self, field: str, sealed: JsonValue) -> JsonValue:
        place = Place(self._kind, self._id, field)
        return await open_sealed(sealed, self._options.keys, self._options.aead, self._scope, place)

    async def string(self, field: str, sealed: str) -> str:
        value = await self.json(field, sealed)
        if not isinstance(value, str):
            raise LugosError("wire_invalid", f"the sealed {field} of {self._id} is not a string")
        return value

    async def input(self, field: str, sealed: JsonValue) -> RunInput:
        """Open a run input: a text, or its parts."""
        value = await self.json(field, sealed)
        return value if isinstance(value, str) else await self.parts(field, value)

    async def parts(self, field: str, value: JsonValue) -> tuple[ContentPart, ...]:
        """Read opened parts; anything else is `wire_invalid`."""
        found = tuple(part_from_json(each) for each in value) if isinstance(value, list) else ()
        if not found or not all(isinstance(p, (TextPart, ImagePart, FilePart)) for p in found):
            raise LugosError("wire_invalid", f"the sealed {field} of {self._id} is not parts")
        return tuple(p for p in found if isinstance(p, (TextPart, ImagePart, FilePart)))

    async def seal_parts(self, field: str, content: tuple[ContentPart, ...]) -> Parts:
        """Seal parts as one text part holding the JSON text of their envelope."""
        return (TextPart(text=await self.text(field, [part_to_json(p) for p in content])),)

    async def open_parts(self, field: str, content: tuple[ContentPart, ...]) -> Parts:
        """Open parts sealed by `seal_parts`."""
        sealed = content[0] if len(content) == 1 else None
        if not isinstance(sealed, TextPart):
            raise LugosError("wire_invalid", f"the sealed {field} of {self._id} is not one text")
        return await self.parts(field, await self.json(field, sealed.text))

    async def state(self, sealed: JsonValue) -> SerializedRunState:
        return run_state_from_json(await self.json("state", sealed))

    async def maybe(
        self, field: str, value: JsonValue | Absent, sealing: bool
    ) -> JsonValue | Absent:
        if value is UNSET:
            return UNSET
        return await (self.seal if sealing else self.json)(field, value)

    async def words(self, field: str, value: str | None, sealing: bool) -> str | None:
        if value is None:
            return None
        return await (self.text if sealing else self.string)(field, value)


@dataclass(frozen=True, slots=True, kw_only=True)
class _Run(Generic[S]):
    run_id: str
    state: S
    status: RunStatus
    version: int
    journal: tuple[JournalEntry, ...]
    end: RunEnd | None = None
    lease: Lease | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class _Write(Generic[S]):
    expires_at: int | None
    state: S | None = None
    status: RunStatus | None = None
    end: RunEnd | None = None
    entry: JournalEntry | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class _Request(Generic[S]):
    request_id: str
    run_id: str
    assignees: tuple[str, ...]
    created_at: int
    expires_at: int
    status: ApprovalStatus
    version: int
    call_id: str | None = None
    tool_name: str | None = None
    input: JsonValue | Absent = UNSET
    effect: Effect | None = None
    answered_by: str | None = None
    answered_at: int | None = None
    reason: str | None = None
    request_reason: str | None = None
    edited_input: JsonValue | Absent = UNSET
    elicitation: S | None = None
    content: JsonValue | Absent = UNSET
    action: ApprovalAction | None = None
    outcome_unknown: OutcomeUnknown | None = None


async def _entry(
    entry: JournalEntry, change: Change[JsonValue], text: Text, parts: Change[Parts]
) -> JournalEntry:
    """Return `entry`, its outcome sealed or opened by `change` or `text` on its content slot.

    Tool content's parts go through `parts`, sealed as one text part holding the JSON text of their
    envelope, at `content:<key>`.
    """
    outcome, field = entry.outcome, f"journal:{entry.key}"
    if outcome is None:
        return entry
    if isinstance(outcome, Returned):
        return replace(entry, outcome=replace(outcome, value=await change(field, outcome.value)))
    if isinstance(outcome, Coded):
        return replace(entry, outcome=replace(outcome, message=await text(field, outcome.message)))
    if isinstance(outcome, Attached):
        value = await change(field, outcome.value)
        content = await parts(f"content:{entry.key}", outcome.content)
        return replace(entry, outcome=replace(outcome, value=value, content=content))
    error = replace(outcome.error, message=await text(field, outcome.error.message))
    return replace(entry, outcome=replace(outcome, error=error))


def _input_json(input: RunInput) -> JsonValue:
    return input if isinstance(input, str) else [part_to_json(part) for part in input]


async def _end(end: RunEnd, change: Change[JsonValue], text: Text) -> RunEnd:
    """Return `end`, sealed or opened: its output or its error message."""
    if isinstance(end, ErrorEnd):
        return ErrorEnd(error=replace(end.error, message=await text("end", end.error.message)))
    return end if end.output is UNSET else replace(end, output=await change("end", end.output))


async def _journal(
    journal: Sequence[JournalEntry], change: Change[JsonValue], text: Text, parts: Change[Parts]
) -> tuple[JournalEntry, ...]:
    return tuple([await _entry(entry, change, text, parts) for entry in journal])


class _Encrypted:
    """The lifecycle methods every encrypted store passes through: they read no content."""

    def __init__(self, store: Lifecycle, kind: StoreKind, options: EncryptOptions) -> None:
        self._lifecycle, self._options = store, options
        self._kind: StoreKind = kind

    def _box(self, id: str, scope: Scope | None) -> _Box:
        return _Box(self._options, self._kind, id, scope)

    async def delete(self, id: str, *, scope: Scope | None = None) -> Literal["ok", "missing"]:
        """Delete the record `id`, as the store does."""
        return await self._lifecycle.delete(id, scope=scope)

    async def prune(self, query: PruneQuery, *, scope: Scope | None = None) -> Sequence[str]:
        """Prune the records, as the store does."""
        return await self._lifecycle.prune(query, scope=scope)

    async def list(self, query: ListQuery, *, scope: Scope | None = None) -> ListPage:
        """Return one page of summaries, as the store does: they hold no content."""
        return await self._lifecycle.list(query, scope=scope)


class EncryptedRunStore(_Encrypted):
    """A managed run store whose states, journal outcomes and ends are sealed in its inner store."""

    def __init__(self, store: ManagedRunStoreOf[JsonValue], options: EncryptOptions) -> None:
        """Wrap `store`; use `encrypted`."""
        super().__init__(store, "run", options)
        self._store = store

    async def _sealed(self, record: RunRecord, scope: Scope | None) -> _Run[JsonValue]:
        box = self._box(record.run_id, scope)
        return _Run(
            run_id=record.run_id,
            state=await box.seal("state", run_state_to_json(record.state)),
            status=record.status,
            version=record.version,
            journal=await _journal(record.journal, box.seal, box.text, box.seal_parts),
            end=None if record.end is None else await _end(record.end, box.seal, box.text),
            lease=record.lease,
        )

    async def _opened(self, record: RunRecordOf[JsonValue], scope: Scope | None) -> RunRecord:
        box = self._box(record.run_id, scope)
        return RunRecord(
            run_id=record.run_id,
            state=await box.state(record.state),
            status=record.status,
            version=record.version,
            journal=await _journal(record.journal, box.json, box.string, box.open_parts),
            end=None if record.end is None else await _end(record.end, box.json, box.string),
            lease=record.lease,
        )

    async def create(
        self, record: RunRecord, *, scope: Scope | None = None
    ) -> Literal["ok", "conflict"]:
        """Store a new record, its content sealed."""
        return await self._store.create(await self._sealed(record, scope), scope=scope)

    async def load(self, run_id: str, *, scope: Scope | None = None) -> RunRecord | None:
        """Return the run's record, its content opened, or None."""
        record = await self._store.load(run_id, scope=scope)
        return None if record is None else await self._opened(record, scope)

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int, *, scope: Scope | None = None
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Take the run's lease, as the store does; the record comes back opened."""
        acquired = await self._store.acquire(run_id, version, lease, now, scope=scope)
        if acquired is None:
            return None
        return (acquired[0], await self._opened(acquired[1], scope))

    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite, *, scope: Scope | None = None
    ) -> Literal["ok", "lost"]:
        """Apply `update` under a lease, sealing the state, entry and end it writes."""
        box = self._box(run_id, scope)
        state, entry, end = update.state, update.entry, update.end
        sealed = _Write(
            expires_at=update.expires_at,
            state=None if state is None else await box.seal("state", run_state_to_json(state)),
            status=update.status,
            end=None if end is None else await _end(end, box.seal, box.text),
            entry=None
            if entry is None
            else await _entry(entry, box.seal, box.text, box.seal_parts),
        )
        return await self._store.write(run_id, owner, version, sealed, scope=scope)


def _ask_of(value: JsonValue) -> Elicitation:
    """Return the elicitation an opened ask slot holds."""
    if isinstance(value, dict):
        message, schema = value.get("message"), value.get("requestedSchema")
        if isinstance(message, str) and isinstance(schema, dict):
            return Elicitation(message=message, requested_schema=schema)
    raise LugosError("wire_invalid", "a sealed elicitation must hold message and requestedSchema")


class EncryptedApprovalStore(_Encrypted):
    """A managed approval store whose run states, inputs, answers and asks are sealed."""

    def __init__(
        self, store: ManagedApprovalStoreOf[JsonValue, JsonValue], options: EncryptOptions
    ) -> None:
        """Wrap `store`; use `encrypted`."""
        super().__init__(store, "approval", options)
        self._store = store

    async def _answer(self, box: _Box, update: ApprovalUpdate) -> ApprovalUpdate:
        """Return `update`, its answer fields sealed."""
        return replace(
            update,
            reason=await box.words("reason", update.reason, True),
            edited_input=await box.maybe("editedInput", update.edited_input, True),
            content=await box.maybe("content", update.content, True),
        )

    async def _sealed(self, record: ApprovalRecord, scope: Scope | None) -> _Request[JsonValue]:
        box, ask = self._box(record.request_id, scope), record.elicitation
        return _Request(
            request_id=record.request_id,
            run_id=record.run_id,
            assignees=record.assignees,
            created_at=record.created_at,
            expires_at=record.expires_at,
            status=record.status,
            version=record.version,
            call_id=record.call_id,
            tool_name=record.tool_name,
            input=await box.maybe("input", record.input, True),
            effect=record.effect,
            answered_by=record.answered_by,
            answered_at=record.answered_at,
            reason=await box.words("reason", record.reason, True),
            request_reason=await box.words("requestReason", record.request_reason, True),
            edited_input=await box.maybe("editedInput", record.edited_input, True),
            elicitation=None
            if ask is None
            else await box.seal(
                "elicitation", {"message": ask.message, "requestedSchema": ask.requested_schema}
            ),
            content=await box.maybe("content", record.content, True),
            action=record.action,
            outcome_unknown=record.outcome_unknown,
        )

    async def _opened(
        self, record: ApprovalRecordOf[JsonValue], scope: Scope | None
    ) -> ApprovalRecord:
        box, ask = self._box(record.request_id, scope), record.elicitation
        return ApprovalRecord(
            request_id=record.request_id,
            run_id=record.run_id,
            assignees=tuple(record.assignees),
            created_at=record.created_at,
            expires_at=record.expires_at,
            status=record.status,
            version=record.version,
            call_id=record.call_id,
            tool_name=record.tool_name,
            input=await box.maybe("input", record.input, False),
            effect=record.effect,
            answered_by=record.answered_by,
            answered_at=record.answered_at,
            reason=await box.words("reason", record.reason, False),
            request_reason=await box.words("requestReason", record.request_reason, False),
            edited_input=await box.maybe("editedInput", record.edited_input, False),
            elicitation=None if ask is None else _ask_of(await box.json("elicitation", ask)),
            content=await box.maybe("content", record.content, False),
            action=record.action,
            outcome_unknown=record.outcome_unknown,
        )

    async def _run(
        self, stored: StoredRunOf[JsonValue], run_id: str, scope: Scope | None
    ) -> StoredRun:
        state = await self._box(run_id, scope).state(stored.state)
        return StoredRun(state=state, version=stored.version, claimed=stored.claimed)

    async def _records(
        self, found: Sequence[ApprovalRecordOf[JsonValue]], scope: Scope | None
    ) -> list[ApprovalRecord]:
        return [await self._opened(record, scope) for record in found]

    async def save_run(
        self, run_id: str, state: SerializedRunState, *, scope: Scope | None = None
    ) -> None:
        """Store a new latest state of the run, sealed."""
        sealed = await self._box(run_id, scope).seal("state", run_state_to_json(state))
        await self._store.save_run(run_id, sealed, scope=scope)

    async def load_run(self, run_id: str, *, scope: Scope | None = None) -> StoredRun | None:
        """Return the run's latest state, opened, or None."""
        stored = await self._store.load_run(run_id, scope=scope)
        return None if stored is None else await self._run(stored, run_id, scope)

    async def claim_run(
        self, run_id: str, version: int, *, scope: Scope | None = None
    ) -> RunClaim | None:
        """Claim the run, as the store does; the run comes back opened."""
        claim = await self._store.claim_run(run_id, version, scope=scope)
        if claim is None:
            return None
        return RunClaim(kind=claim.kind, run=await self._run(claim.run, run_id, scope))

    async def put(self, record: ApprovalRecord, *, scope: Scope | None = None) -> ApprovalWrite:
        """Store a new record, its content sealed; the stored record comes back opened."""
        written = await self._store.put(await self._sealed(record, scope), scope=scope)
        return ApprovalWrite(kind=written.kind, record=await self._opened(written.record, scope))

    async def get(self, request_id: str, *, scope: Scope | None = None) -> ApprovalRecord | None:
        """Return the record of `request_id`, opened, or None."""
        record = await self._store.get(request_id, scope=scope)
        return None if record is None else await self._opened(record, scope)

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate, *, scope: Scope | None = None
    ) -> ApprovalWrite | None:
        """Apply `update`, its answer fields sealed; the record comes back opened."""
        sealed = await self._answer(self._box(request_id, scope), update)
        written = await self._store.answer(request_id, version, sealed, scope=scope)
        if written is None:
            return None
        return ApprovalWrite(kind=written.kind, record=await self._opened(written.record, scope))

    async def pending_for(
        self, assignee: str | None = None, *, scope: Scope | None = None
    ) -> Sequence[ApprovalRecord]:
        """List the pending records, opened."""
        return await self._records(await self._store.pending_for(assignee, scope=scope), scope)

    async def for_run(self, run_id: str, *, scope: Scope | None = None) -> Sequence[ApprovalRecord]:
        """List the records of one run, opened."""
        return await self._records(await self._store.for_run(run_id, scope=scope), scope)


class EncryptedConversationStore(_Encrypted):
    """A managed conversation store whose exchanges' inputs and outputs are sealed."""

    def __init__(self, store: ManagedConversationStore, options: EncryptOptions) -> None:
        """Wrap `store`; use `encrypted`."""
        super().__init__(store, "conversation", options)
        self._store = store

    async def load(
        self, conversation_id: str, last: int, *, scope: Scope | None = None
    ) -> Sequence[ConversationExchange]:
        """Return the last exchanges of the conversation, opened."""
        box = self._box(conversation_id, scope)
        return [
            ConversationExchange(
                run_id=held.run_id,
                input=await box.input(f"input:{held.run_id}", _input_json(held.input)),
                output=await box.json(f"output:{held.run_id}", held.output),
            )
            for held in await self._store.load(conversation_id, last, scope=scope)
        ]

    async def append(
        self, conversation_id: str, exchange: ConversationExchange, *, scope: Scope | None = None
    ) -> None:
        """Append one exchange, its input and output sealed."""
        box, run_id = self._box(conversation_id, scope), exchange.run_id
        sealed = ConversationExchange(
            run_id=run_id,
            input=await box.text(f"input:{run_id}", _input_json(exchange.input)),
            output=await box.seal(f"output:{run_id}", exchange.output),
        )
        await self._store.append(conversation_id, sealed, scope=scope)


def _holds_runs(store: object) -> TypeGuard[ManagedRunStoreOf[JsonValue]]:
    return hasattr(store, "acquire")


def _holds_approvals(store: object) -> TypeGuard[ManagedApprovalStoreOf[JsonValue, JsonValue]]:
    return hasattr(store, "claim_run")


@overload
def encrypted(
    store: ManagedRunStoreOf[JsonValue], options: EncryptOptions
) -> EncryptedRunStore: ...
@overload
def encrypted(
    store: ManagedApprovalStoreOf[JsonValue, JsonValue], options: EncryptOptions
) -> EncryptedApprovalStore: ...
@overload
def encrypted(
    store: ManagedConversationStore, options: EncryptOptions
) -> EncryptedConversationStore: ...
def encrypted(store: Lifecycle, options: EncryptOptions) -> _Encrypted:
    """Return `store` with its content sealed: its inner store holds envelopes, opened on reads.

    The run and approval stores it wraps have `JsonValue` slots, such as the memory stores built
    with `opaque=True`. `options.aead` is checked first against two CAVP known-answer vectors; a
    key that is not 32 bytes raises `LugosConfigError` when it is used. A value that does not
    open, or that moved to another record, field, tenant or store kind, raises
    `store_decrypt_failed`; a key id the ring does not know, `store_key_unavailable`. A view has
    no kind and cannot be encrypted (`LugosConfigError`, divergence D-46).
    """
    if is_view(store):
        raise LugosConfigError("a view has no kind: it cannot be encrypted")
    checked_factory(options.aead)
    if _holds_runs(store):
        return EncryptedRunStore(store, options)
    if _holds_approvals(store):
        return EncryptedApprovalStore(store, options)
    assert is_conversations(store)
    return EncryptedConversationStore(store, options)
