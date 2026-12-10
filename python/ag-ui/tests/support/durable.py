# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Durable runs behind the router (ADR 0008, section 8).

The reference's `packages/elysia/test/support/durable.ts`: router instances over one approval
store and one `memory_run_store`, each standing for a process. A test kills an instance right
after a run store write it chooses is applied: that write, and every later run store call of the
instance, never settles, so the instance's run stops there, as if its process had died.
"""

import asyncio
from collections.abc import Callable, Sequence
from typing import Literal

from lugos.ag_ui import (
    AguiApprovals,
    AguiAssignContext,
    AguiStart,
    AguiStartContext,
    Serve,
    agui_router,
)
from lugos.core import (
    AbortController,
    ApprovalAnswer,
    ApprovalRecord,
    Budget,
    HttpResponse,
    Interrupted,
    JsonValue,
    Lease,
    ModelPort,
    ModelStreamPart,
    RunRecord,
    RunStore,
    RunWrite,
    define_agent,
)
from lugos.hitl import (
    ApprovalDesk,
    DurableRuns,
    RecordOptions,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import FakeModel, fake_model, fixed_clock, sequential_ids

from .router import (
    DAY,
    FUTURE,
    Ctx,
    Latch,
    Log,
    MovableClock,
    approval_tool,
    header_actor,
    new_run_body,
    raw_request,
    resume_body,
)

LEASE_MS = 60_000
"""The lease length of every instance's desk."""


def after_settle(update: RunWrite) -> bool:
    """Kill an instance once a write applies an outcome to a journal entry: a settle."""
    return update.entry is not None and update.entry.outcome is not None


def after_begin(update: RunWrite) -> bool:
    """Kill an instance once a write adds an entry without outcome: a begin."""
    return update.entry is not None and update.entry.outcome is None


def after_interrupt(update: RunWrite) -> bool:
    """Kill an instance once a write saves an interrupt state."""
    return update.status == "interrupted"


async def _never() -> None:
    """Never return, as a process that died never answers."""
    await asyncio.get_running_loop().create_future()


class _KillableRuns:
    """A `RunStore` over the shared one that stops answering once its instance is killed."""

    def __init__(self, inner: RunStore, killed: Latch) -> None:
        self._inner = inner
        self._killed = killed
        self.dead = False
        self.kill_after: Callable[[RunWrite], bool] | None = None

    async def create(self, record: RunRecord) -> Literal["ok", "conflict"]:
        if self.dead:
            await _never()
        return await self._inner.create(record)

    async def load(self, run_id: str) -> RunRecord | None:
        if self.dead:
            await _never()
        return await self._inner.load(run_id)

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        if self.dead:
            await _never()
        return await self._inner.acquire(run_id, version, lease, now)

    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        if self.dead:
            await _never()
        written = await self._inner.write(run_id, owner, version, update)
        if self.kill_after is None or not self.kill_after(update):
            return written
        self.dead = True
        self._killed.open()
        await _never()
        return written


class Instance:
    """A router serving the agent `writer`, with a desk over the world's shared stores.

    Its lease owners and run ids carry `name`. `start` gives a new run `desk.durable_run()` and the
    next queued model, if any. The actor is the `x-actor` header, else 401; only `editor` may
    answer, and every request is assigned to `editor` for a day.
    """

    def __init__(self, world: "DurableWorld", name: str) -> None:
        """Build the instance `name` of `world`."""
        self.killed = Latch()
        """Opened once the instance is killed."""
        self._runs = _KillableRuns(world.run_store, self.killed)
        self.desk: ApprovalDesk = create_approvals(
            store=world.approval_store,
            clock=world.clock,
            runs=DurableRuns(
                store=self._runs, ids=sequential_ids(f"{name}-owner-"), lease_ms=LEASE_MS
            ),
        )
        writer = define_agent(
            name="writer",
            model=fake_model([]),
            tools=[approval_tool(tool, world.log) for tool in world.tools],
            budget=Budget(max_steps=6),
            clock=fixed_clock(0),
            ids=sequential_ids(f"{name}-"),
        )
        self.queue: list[ModelPort] = []
        desk = self.desk

        def start(ctx: AguiStartContext) -> AguiStart:
            model = self.queue.pop(0) if self.queue else None
            durable = None if ctx.resuming else desk.durable_run()
            return AguiStart(
                input="Publish the summary.", context=Ctx(name), model=model, durable=durable
            )

        def assign(events: Sequence[Interrupted], ctx: AguiAssignContext) -> RecordOptions:
            requests: list[JsonValue] = [event.request.request_id for event in events]
            world.assigned.append({"actor": ctx.actor, "requests": requests})
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        def can_answer(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> bool:
            return actor == "editor"

        self.app: Serve = agui_router(
            agents={"writer": writer},
            start=start,
            approvals=AguiApprovals(
                desk=desk, actor=header_actor, can_answer=can_answer, assign=assign
            ),
        )

    def kill_after(self, when: Callable[[RunWrite], bool]) -> None:
        """Kill the instance right after the first later write that `when` matches is applied."""
        self._runs.kill_after = when

    def next(self, *turns: Sequence[ModelStreamPart]) -> FakeModel:
        """Queue a scripted model for the next run of this instance and return it."""
        model = fake_model(turns)
        self.queue.append(model)
        return model

    async def new_run(self, run_id: str, actor: str = "editor") -> HttpResponse:
        """Post a raw new run as `actor`."""
        request = raw_request("/agents/writer/runs", new_run_body(run_id), actor)
        return await self.app(request, AbortController().signal)

    async def resume(
        self, entries: Sequence[JsonValue], run_id: str, actor: str = "editor"
    ) -> HttpResponse:
        """Post a raw resume as `actor`."""
        request = raw_request("/agents/writer/runs", resume_body(run_id, entries), actor)
        return await self.app(request, AbortController().signal)


class DurableWorld:
    """Stores, a movable clock at 2200-01-01 and a tool log shared by every instance.

    `assigned` records each `assign` call: the actor it saw and the request ids it assigned.
    """

    def __init__(self, tools: Sequence[str] = ("publish",)) -> None:
        """Make the shared stores; `tools` are the approval tools of every instance's agent."""
        self.tools = tuple(tools)
        self.clock = MovableClock(FUTURE)
        self.approval_store = memory_approval_store()
        self.run_store = memory_run_store()
        self.log = Log()
        self.assigned: list[JsonValue] = []

    def instance(self, name: str) -> Instance:
        """Return a new instance named `name` over the shared stores."""
        return Instance(self, name)

    async def lease(self, run_id: str) -> Lease | None:
        """Return the lease the run store holds for `run_id`, if any."""
        record = await self.run_store.load(run_id)
        return None if record is None else record.lease

    async def record(self, request_id: str) -> ApprovalRecord | None:
        """Return the stored approval record of `request_id`."""
        return await self.approval_store.get(request_id)
