# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The opaque-field contract (ADR 0017, section 7; ADR 0021, section 5).

A store whose state and ask slots are `JsonValue` keeps any JSON there, an object or a string,
equal after a JSON round trip. An adapter that maps a state to typed columns fails it, and cannot
be the inner store of an encrypting wrapper. It closes divergence D-19 (M18).
"""

import inspect
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from functools import partial
from typing import Generic, TypeAlias, TypeVar

from lugos.core import (
    UNSET,
    Absent,
    ApprovalAction,
    ApprovalStatus,
    ApprovalUpdate,
    Effect,
    JournalEntry,
    JsonValue,
    Lease,
    OutcomeUnknown,
    RunEnd,
    RunStatus,
)

from ._contracts import ContractCase
from ._managed import LifecycleShape, ManagedApprovalStoreOf, ManagedRunStoreOf

S = TypeVar("S")
Store = TypeVar("Store", bound=LifecycleShape)

_FAR = 10**12
_VALUES: tuple[JsonValue, ...] = ({"v": 1, "kid": "k", "iv": "aaaa", "ct": "bbbb"}, "sealed")
_ASK: JsonValue = ["a", 1, {"b": None}]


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


_Runs: TypeAlias = Callable[
    [], ManagedRunStoreOf[JsonValue] | Awaitable[ManagedRunStoreOf[JsonValue]]
]
_Approvals: TypeAlias = Callable[
    [],
    ManagedApprovalStoreOf[JsonValue, JsonValue]
    | Awaitable[ManagedApprovalStoreOf[JsonValue, JsonValue]],
]


def _same(what: str, actual: object, value: JsonValue) -> None:
    if actual != json.loads(json.dumps(value)):
        raise AssertionError(f"{what}: expected {value!r}, got {actual!r}")


async def _made(make: Callable[[], Store | Awaitable[Store]]) -> Store:
    made = make()
    return await made if inspect.isawaitable(made) else made


async def _runs(make: _Runs) -> None:
    store = await _made(make)
    for index, state in enumerate(_VALUES):
        run_id, lease = f"run-{index}", Lease(owner="o", expires_at=_FAR)
        record = _Run(run_id=run_id, state=state, status="running", version=0, journal=())
        _same("create", await store.create(replace(record, lease=lease)), "ok")
        loaded = await store.load(run_id)
        _same("state after create", loaded and loaded.state, state)
        rewritten = _VALUES[1 - index]
        written = await store.write(run_id, "o", 0, _Write(state=rewritten, expires_at=_FAR))
        _same("write", written, "ok")
        loaded = await store.load(run_id)
        _same("state after write", loaded and loaded.state, rewritten)


async def _approvals(make: _Approvals) -> None:
    store = await _made(make)
    for index, state in enumerate(_VALUES):
        run_id = f"run-{index}"
        await store.save_run(run_id, state)
        stored = await store.load_run(run_id)
        _same("state after save_run", stored and stored.state, state)
        claim = await store.claim_run(run_id, -1 if stored is None else stored.version)
        _same("state after claim_run", claim and claim.kind == "ok" and claim.run.state, state)
        record = _Request[JsonValue](
            request_id=f"req-{index}",
            run_id=run_id,
            assignees=("ana",),
            created_at=1_000,
            expires_at=61_000,
            status="pending",
            version=0,
            elicitation=_ASK,
        )
        _same("put", (await store.put(record)).kind, "ok")
        got = await store.get(record.request_id)
        _same("elicitation after get", got and got.elicitation, _ASK)
        answer = await store.answer(record.request_id, 0, ApprovalUpdate(status="approved"))
        asked = answer and answer.kind == "ok" and answer.record.elicitation
        _same("elicitation after answer", asked, _ASK)


def opaque_field_contract(
    *, runs: _Runs | None = None, approvals: _Approvals | None = None
) -> list[ContractCase]:
    """Return the opaque-field cases of the stores given, each store built fresh by its factory.

    A store whose state and ask slots are `JsonValue` keeps any JSON there, an envelope object or
    a string, equal after a JSON round trip, through `create`, `write` and `load` (`runs`), and
    `save_run`, `load_run`, `claim_run`, `put`, `get` and `answer` (`approvals`). An adapter that
    rebuilds a state from typed columns fails, and cannot be the inner store of an encrypting
    wrapper.
    """
    cases: list[ContractCase] = []
    if runs is not None:
        name = "a run store keeps any JSON in its state slot, through create, write and load"
        cases.append(ContractCase(name=f"opaque fields: {name}", run=partial(_runs, runs)))
    if approvals is not None:
        name = (
            "an approval store keeps any JSON in its state and ask slots, through saveRun,"
            " loadRun, claimRun, put, get and answer"
        )
        cases.append(
            ContractCase(name=f"opaque fields: {name}", run=partial(_approvals, approvals))
        )
    return cases
