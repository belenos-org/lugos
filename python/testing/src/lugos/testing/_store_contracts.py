# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Runner-agnostic contract suites for `ConversationStore` and `RunStore` adapters.

They are the reference's (ADR 0007, section 3; ADR 0008, sections 1 and 6).

A case raises `AssertionError` naming the broken rule; the cases import no test runner.
"""

import asyncio
import inspect
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import replace

from lugos.core import (
    Coded,
    ConversationExchange,
    ConversationStore,
    JournalEntry,
    JsonValue,
    Lease,
    Returned,
    RunRecord,
    RunStore,
    RunWrite,
    SerializableError,
    SerializedRunState,
    StopEnd,
    TextPart,
    Threw,
    Usage,
    UserMessage,
    run_record_from_json,
    run_record_to_json,
)

from ._contracts import ContractCase


async def _conversation_store(
    make_store: Callable[[], ConversationStore | Awaitable[ConversationStore]],
) -> ConversationStore:
    made = make_store()
    return await made if inspect.isawaitable(made) else made


async def _run_store(make_store: Callable[[], RunStore | Awaitable[RunStore]]) -> RunStore:
    made = make_store()
    return await made if inspect.isawaitable(made) else made


def _same(what: str, actual: object, expected: object) -> None:
    if actual != expected:
        raise AssertionError(f"{what}: expected {expected!r}, got {actual!r}")


def _run_state(run_id: str, step: int) -> SerializedRunState:
    """Return a serialized run state at `step`, for the store contracts."""
    return SerializedRunState(
        run_id=run_id,
        agent="contract",
        messages=(UserMessage(content=(TextPart(text=f"step {step}"),)),),
        step=step,
        usage=Usage(input_tokens=step, output_tokens=0),
        pending_tool_calls=(),
        tool_results=(),
        approvals=(),
    )


def _exchange(run_id: str, *output: JsonValue) -> ConversationExchange:
    """Return an exchange of `run_id`, whose output is `answer to <run_id>` unless given."""
    return ConversationExchange(
        run_id=run_id,
        input=f"question of {run_id}",
        output=output[0] if output else f"answer to {run_id}",
    )


async def _append_all(
    store: ConversationStore, conversation_id: str, exchanges: Sequence[ConversationExchange]
) -> None:
    for exchange in exchanges:
        await store.append(conversation_id, exchange)


async def _loaded(
    store: ConversationStore, conversation_id: str, last: int
) -> list[ConversationExchange]:
    return list(await store.load(conversation_id, last))


def conversation_store_contract(
    make_store: Callable[[], ConversationStore | Awaitable[ConversationStore]],
) -> list[ContractCase]:
    """Return the `ConversationStore` contract cases.

    `make_store()` returns a fresh, empty store; each case calls it once. `last` is always a
    positive integer, as the core passes it.
    """

    async def whole() -> None:
        store = await _conversation_store(make_store)
        exchanges = [
            _exchange("run-1"),
            _exchange(
                "run-2", {"answer": "Paris", "sources": ["doc#0"], "score": 0.5, "final": True}
            ),
            _exchange("run-3", None),
        ]
        await _append_all(store, "conv-1", exchanges)
        _same("load", await _loaded(store, "conv-1", 10), exchanges)

    async def last() -> None:
        store = await _conversation_store(make_store)
        exchanges = [_exchange(run_id) for run_id in ("run-1", "run-2", "run-3", "run-4")]
        await _append_all(store, "conv-1", exchanges)
        _same("load of the last 2", await _loaded(store, "conv-1", 2), exchanges[2:])
        _same("load of the last 4", await _loaded(store, "conv-1", 4), exchanges)

    async def isolated() -> None:
        store = await _conversation_store(make_store)
        await _append_all(store, "conv-a", [_exchange("a-1")])
        await _append_all(store, "conv-b", [_exchange("b-1")])
        await _append_all(store, "conv-a", [_exchange("a-2")])
        _same(
            "load of conv-a",
            await _loaded(store, "conv-a", 10),
            [_exchange("a-1"), _exchange("a-2")],
        )
        _same("load of conv-b", await _loaded(store, "conv-b", 10), [_exchange("b-1")])

    async def unknown() -> None:
        store = await _conversation_store(make_store)
        _same("load from an empty store", await _loaded(store, "unknown", 10), [])
        await _append_all(store, "conv-1", [_exchange("run-1")])
        _same("load of an unknown id", await _loaded(store, "unknown", 10), [])

    async def duplicate() -> None:
        store = await _conversation_store(make_store)
        first = [_exchange("run-1"), _exchange("run-2")]
        await _append_all(store, "conv-1", [*first, _exchange("run-1", "answer of a retry")])
        _same("load", await _loaded(store, "conv-1", 10), first)

    return [
        ContractCase(name="load: returns the exchanges whole, in append order", run=whole),
        ContractCase(name="load: returns the last `last` exchanges, in append order", run=last),
        ContractCase(
            name="load: ids are isolated: each id returns only the exchanges appended to it",
            run=isolated,
        ),
        ContractCase(
            name="load: an unknown id returns [], in an empty store and beside other conversations",
            run=unknown,
        ),
        ContractCase(
            name=(
                "append: an exchange with the same runId as a stored one stores nothing, and the "
                "first is kept"
            ),
            run=duplicate,
        ),
    ]


async def _load(store: RunStore, run_id: str = "run-1") -> RunRecord | None:
    """Load a record, failing unless it is JSON data, equal to itself after a JSON round trip."""
    record = await store.load(run_id)
    if record is not None and run_record_from_json(run_record_to_json(record)) != record:
        raise AssertionError(f"load({run_id}) changes in a JSON round trip")
    return record


def _record(**fields: object) -> RunRecord:
    record = RunRecord(
        run_id="run-1",
        state=_run_state("run-1", 1),
        status="running",
        version=0,
        lease=Lease(owner="a", expires_at=100),
        journal=(),
    )
    return replace(record, **fields)


def _returned(key: str, attempt: str | None = None) -> JournalEntry:
    return JournalEntry(
        key=key, attempt=attempt, outcome=Returned(value={"id": key, "sent": [1, 2]})
    )


async def _journal(store: RunStore) -> list[JournalEntry]:
    record = await _load(store)
    return sorted(() if record is None else record.journal, key=lambda entry: entry.key)


def run_store_contract(
    make_store: Callable[[], RunStore | Awaitable[RunStore]],
) -> list[ContractCase]:
    """Return the `RunStore` contract cases.

    `make_store()` returns a fresh, empty store; each case calls it once. Every loaded record must
    equal itself after a JSON round trip; journal order is free.
    """

    async def create() -> None:
        store = await _run_store(make_store)
        _same("load of an unknown run", await _load(store), None)
        record = _record(journal=(_returned("k1", "req-1"), JournalEntry(key="k2")))
        _same("create", await store.create(record), "ok")
        _same("load", await _load(store), record)
        other = _record(state=_run_state("run-1", 2), version=5)
        _same("create of an existing runId", await store.create(other), "conflict")
        _same("load after a conflict", await _load(store), record)

    async def acquire() -> None:
        store = await _run_store(make_store)
        free = _record(status="interrupted", version=3, lease=None)
        await store.create(free)
        b = replace(free, version=4, status="running", lease=Lease(owner="b", expires_at=200))
        _same(
            "acquire",
            await store.acquire("run-1", 3, Lease(owner="b", expires_at=200), 50),
            ("ok", b),
        )
        _same("load after acquire", await _load(store), b)
        c = replace(b, version=5, lease=Lease(owner="c", expires_at=300))
        expired = await store.acquire("run-1", 4, Lease(owner="c", expires_at=300), 200)
        _same("acquire at expiresAt", expired, ("ok", c))
        missing = await store.acquire("run-2", 0, Lease(owner="c", expires_at=300), 0)
        _same("acquire of an unknown run", missing, None)

    async def compare_and_set() -> None:
        store = await _run_store(make_store)
        record = _record(version=2)
        await store.create(record)
        b = Lease(owner="b", expires_at=300)
        _same(
            "acquire of a live lease", await store.acquire("run-1", 2, b, 99), ("conflict", record)
        )
        stale = await store.acquire("run-1", 1, b, 100)
        _same("acquire with a stale version", stale, ("conflict", record))
        _same("load after the conflicts", await _load(store), record)

    async def write() -> None:
        store = await _run_store(make_store)
        await store.create(_record())
        state = _run_state("run-1", 2)
        update = RunWrite(state=state, status="interrupted", expires_at=150)
        _same("write", await store.write("run-1", "a", 0, update), "ok")
        renewed = _record(state=state, status="interrupted")
        _same("load", await _load(store), replace(renewed, lease=Lease(owner="a", expires_at=150)))
        _same("release", await store.write("run-1", "a", 0, RunWrite(expires_at=None)), "ok")
        _same("load after release", await _load(store), replace(renewed, lease=None))
        late = await store.write("run-1", "a", 0, RunWrite(expires_at=200))
        _same("write after release", late, "lost")

    async def fencing() -> None:
        store = await _run_store(make_store)
        await store.create(_record())
        taken = await store.acquire("run-1", 0, Lease(owner="b", expires_at=300), 100)
        if taken is None or taken[0] != "ok":
            raise AssertionError(f"acquire of an expired lease gave {taken}")
        update = RunWrite(status="ended", end=StopEnd(stop_reason="end"), expires_at=None)
        olds = [("a", 0), ("a", 1), ("b", 0)]
        writes = await asyncio.gather(
            *(store.write("run-1", owner, version, update) for owner, version in olds)
        )
        _same("writes with an old owner or version", writes, ["lost", "lost", "lost"])
        _same("load after the fenced writes", await _load(store), taken[1])
        _same("write of an unknown run", await store.write("run-2", "a", 0, update), "lost")

    async def ended() -> None:
        store = await _run_store(make_store)
        await store.create(_record())
        end = StopEnd(stop_reason="end", output={"answer": "Paris", "sources": ["doc#0"]})
        await store.write("run-1", "a", 0, RunWrite(status="ended", end=end, expires_at=100))
        done = _record(status="ended", end=end)
        _same("load", await _load(store), done)
        refused = await store.write("run-1", "a", 0, RunWrite(status="running", expires_at=200))
        _same("write of an ended run", refused, "lost")
        acquired = await store.acquire("run-1", 0, Lease(owner="b", expires_at=300), 1_000)
        _same("acquire of an ended run", acquired, ("conflict", done))
        _same("load after the refusals", await _load(store), done)

    async def entries() -> None:
        store = await _run_store(make_store)
        await store.create(_record())
        coded = Coded(code="tool_failed", message="quota")
        threw = Threw(error=SerializableError(name="Error", message="down"))
        written = [
            JournalEntry(key="k1", attempt="req-1"),
            _returned("k1", "req-1"),
            JournalEntry(key="k2", outcome=coded),
            JournalEntry(key="k3", outcome=threw),
        ]
        for entry in written:
            await store.write("run-1", "a", 0, RunWrite(entry=entry, expires_at=100))
        _same("journal", await _journal(store), written[1:])
        record = await _load(store)
        _same("state", None if record is None else record.state, _run_state("run-1", 1))

    async def concurrent() -> None:
        store = await _run_store(make_store)
        await store.create(_record())
        written = [_returned("k1"), _returned("k2")]
        writes = await asyncio.gather(
            *(
                store.write("run-1", "a", 0, RunWrite(entry=entry, expires_at=100))
                for entry in written
            )
        )
        _same("writes", writes, ["ok", "ok"])
        _same("journal", await _journal(store), written)

    return [
        ContractCase(
            name=(
                "create: stores a new record, which load returns whole, unchanged by a JSON round "
                "trip; an existing runId gives conflict and is not overwritten"
            ),
            run=create,
        ),
        ContractCase(
            name=(
                "acquire: with the current version and a free or expired lease, increments the "
                "version, sets the lease and the status running; an unknown run gives missing"
            ),
            run=acquire,
        ),
        ContractCase(
            name=(
                "acquire: compare-and-set: a live lease or a stale version gives conflict with "
                "the stored record and changes nothing"
            ),
            run=compare_and_set,
        ),
        ContractCase(
            name=(
                "write: under the lease, applies the update and renews or releases the lease "
                "without changing the version"
            ),
            run=write,
        ),
        ContractCase(
            name=(
                "write: fencing: after a takeover, a write with the old owner or version gives "
                "lost and changes nothing"
            ),
            run=fencing,
        ),
        ContractCase(
            name=(
                "ended: an ended record never changes: write gives lost, even under its lease, "
                "and acquire gives conflict"
            ),
            run=ended,
        ),
        ContractCase(
            name=(
                "write: a journal entry replaces the one with the same key, or is added, whole "
                "with its attempt and outcome"
            ),
            run=entries,
        ),
        ContractCase(
            name=(
                "write: concurrent writes of distinct journal entries under one lease both persist"
            ),
            run=concurrent,
        ),
    ]
