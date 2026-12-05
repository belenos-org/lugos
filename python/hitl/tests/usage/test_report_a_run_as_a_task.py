# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/usage/report-a-run-as-a-task.test.ts
"""Task: answer "what is my run doing?" from a status endpoint, and serve runs as MCP or A2A tasks.

`run_status` reads a run's record from the `RunStore` at a given time; `mcp_task_status` and
`a2a_task_state` map that status to each standard's value. The mapping table is in the README
(python/hitl/README.md, "Run status and task statuses").
"""

import asyncio
from collections.abc import AsyncIterable, Sequence
from dataclasses import dataclass, replace

from lugos.core import (
    AgentEvent,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    JsonValue,
    RunFailed,
    RunRecord,
    RunStarted,
    SerializableError,
    StopEnd,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import (
    A2aTaskState,
    DurableRuns,
    Failed,
    Finished,
    FinishedStopReason,
    McpTaskStatus,
    RunStatus,
    Unfinished,
    a2a_task_state,
    create_approvals,
    mcp_task_status,
    memory_approval_store,
    memory_run_store,
    run_status,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

LEASE_MS = 10_000


@dataclass(frozen=True, slots=True, kw_only=True)
class TaskView:
    """What a status endpoint returns for one run."""

    status: RunStatus
    mcp: McpTaskStatus
    a2a: A2aTaskState


def task_view(record: RunRecord, now: int) -> TaskView:
    """Return the run's status and its task values."""
    status = run_status(record, now)
    return TaskView(status=status, mcp=mcp_task_status(status), a2a=a2a_task_state(status))


def run_id_of(events: Sequence[AgentEvent]) -> str:
    """Return the run id of a run's events."""
    return next((event.run_id for event in events if isinstance(event, RunStarted)), "")


async def events_of(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in run]


class Now:
    """A clock the test moves."""

    def __init__(self, time: int) -> None:
        """Start at `time`."""
        self.time = time

    def now(self) -> int:
        """Return the time the test set."""
        return self.time


def call(name: str) -> list[ToolCall | FinishPart]:
    """Return a reply that calls `name`."""
    return [
        ToolCall(call_id="call-1", name=name, input="{}"),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


def text(reply: str) -> list[TextDeltaPart | FinishPart]:
    """Return a final text reply."""
    return [TextDeltaPart(delta=reply), FinishPart(finish_reason=FinishReason(unified="stop"))]


class ReportARunAsATaskTest(OfflineAsyncTestCase):
    """report a run as a task."""

    async def test_durable_runs(self) -> None:
        """given durable runs that paused for approval, ended with an output, failed, and died
        holding a lease, when a status endpoint reads their records, then they read
        input_required, completed with the output, failed with the error of the run, and working
        until the lease expires
        """
        clock = Now(1_000)
        run_store = memory_run_store()
        desk = create_approvals(
            store=memory_approval_store(),
            clock=clock,
            runs=DurableRuns(store=run_store, ids=sequential_ids("lease-"), lease_ms=LEASE_MS),
        )

        def published(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
            return "published"

        publish: Tool[JsonValue] = Tool(
            name="publish",
            description="Publishes.",
            input_schema={"type": "object"},
            effect="external",
            needs_approval=True,
            execute=published,
        )
        agent = define_agent(
            name="writer",
            model=fake_model([call("publish"), text("Draft ready.")]),
            tools=[publish],
            budget=Budget(max_steps=4),
            ids=sequential_ids("run-"),
        )

        async def read(run_id: str) -> TaskView:
            record = await run_store.load(run_id)
            assert record is not None, f"no record for {run_id}"
            return task_view(record, clock.now())

        paused = run_id_of(
            await events_of(agent.run("Publish the draft.", durable=desk.durable_run()))
        )
        self.assertEqual(
            await read(paused),
            TaskView(
                status=Unfinished(kind="interrupted"),
                mcp="input_required",
                a2a="TASK_STATE_INPUT_REQUIRED",
            ),
        )

        ended = run_id_of(await events_of(agent.run("Write a draft.", durable=desk.durable_run())))
        self.assertEqual(
            await read(ended),
            TaskView(
                status=Finished(stop_reason="end", output="Draft ready."),
                mcp="completed",
                a2a="TASK_STATE_COMPLETED",
            ),
        )

        # A run whose model fails ends with run.error: the task completed (MCP) or failed (A2A).
        broken = define_agent(
            name="writer",
            model=fake_model([[ErrorPart(error=RuntimeError("The upstream service is down."))]]),
            budget=Budget(max_steps=2),
            ids=sequential_ids("broken-"),
        )
        failed_events = await events_of(broken.run("Write.", durable=desk.durable_run()))
        last = failed_events[-1]
        assert isinstance(last, RunFailed), f"no run.error: {last}"
        self.assertEqual(
            await read(run_id_of(failed_events)),
            TaskView(status=Failed(error=last.error), mcp="completed", a2a="TASK_STATE_FAILED"),
        )

        # A run whose process is busy in a tool call holds a lease: working while it is live,
        # then stranded once it expires (its process died or stopped writing).
        started = asyncio.Event()

        async def render(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
            started.set()
            await asyncio.Event().wait()  # never returns: the process dies here
            return None

        slow = define_agent(
            name="writer",
            model=fake_model([call("render")]),
            tools=[
                Tool(
                    name="render",
                    description="Renders the draft.",
                    input_schema={"type": "object"},
                    effect="read",
                    execute=render,
                )
            ],
            budget=Budget(max_steps=2),
            ids=sequential_ids("slow-"),
        )
        task = asyncio.create_task(
            events_of(slow.run("Render the draft.", durable=desk.durable_run()))
        )
        await started.wait()
        record = await run_store.load("slow-1")
        assert record is not None and record.lease is not None
        working = TaskView(
            status=Unfinished(kind="running"), mcp="working", a2a="TASK_STATE_WORKING"
        )
        self.assertEqual(await read("slow-1"), working)
        clock.time = record.lease.expires_at - 1
        self.assertEqual((await read("slow-1")).status, Unfinished(kind="running"))
        clock.time += 1  # expires_at: from this instant any resume_options may take the run over
        self.assertEqual(
            await read("slow-1"),
            TaskView(status=Unfinished(kind="stranded"), mcp="working", a2a="TASK_STATE_WORKING"),
        )
        task.cancel()

    async def test_mapping(self) -> None:
        """given each way a run can finish or fail, when it is mapped, then MCP reads completed
        except cancelled for an abort, and A2A tells success, failure, refusal and cancellation
        apart
        """

        def finished(stop_reason: FinishedStopReason) -> RunStatus:
            return Finished(stop_reason=stop_reason)

        failed = Failed(
            error=SerializableError(
                name="LugosError", message="The model failed.", code="model_failed"
            )
        )
        table: list[tuple[RunStatus, McpTaskStatus, A2aTaskState]] = [
            (finished("end"), "completed", "TASK_STATE_COMPLETED"),
            (finished("max_steps"), "completed", "TASK_STATE_FAILED"),
            (finished("budget"), "completed", "TASK_STATE_FAILED"),
            (finished("denied"), "completed", "TASK_STATE_REJECTED"),
            (finished("aborted"), "cancelled", "TASK_STATE_CANCELED"),
            (failed, "completed", "TASK_STATE_FAILED"),
        ]
        for status, mcp, a2a in table:
            with self.subTest(status):
                self.assertEqual((mcp_task_status(status), a2a_task_state(status)), (mcp, a2a))

    async def test_records_of_another_writer(self) -> None:
        """given records a run store may hold from another writer, when runStatus reads them, then
        an end without output is finished without output, an end that says interrupted is
        interrupted, and an ended record without its end is failed
        """
        run_store = memory_run_store()
        desk = create_approvals(
            store=memory_approval_store(),
            clock=fixed_clock(0),
            runs=DurableRuns(store=run_store, ids=sequential_ids("lease-"), lease_ms=LEASE_MS),
        )
        agent = define_agent(
            name="writer",
            model=fake_model([text("Hi.")]),
            budget=Budget(max_steps=2),
            ids=sequential_ids("run-"),
        )
        await events_of(agent.run("Hello.", durable=desk.durable_run()))
        stored = await run_store.load("run-1")
        assert stored is not None
        self.assertEqual(
            run_status(replace(stored, end=StopEnd(stop_reason="budget")), 0),
            Finished(stop_reason="budget"),
        )
        self.assertEqual(
            run_status(replace(stored, end=StopEnd(stop_reason="interrupted")), 0),
            Unfinished(kind="interrupted"),
        )
        self.assertEqual(
            run_status(replace(stored, end=None), 0),
            Failed(
                error=SerializableError(
                    name="Error", message="The run record ended without its end."
                )
            ),
        )
