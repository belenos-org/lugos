# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/usage/recover-a-run-after-a-crash.test.ts
"""Task: make runs survive a crash of their process, not only a pause.

A desk created with `runs` keeps each run's record in a `RunStore` under a lease; the next process
that calls `resume_options` after the lease expired takes the run over, and a `write` tool whose
outcome is unknown never runs again without a human's approval. The rules are in the README
(python/hitl/README.md, "Durable runs"); `memory_run_store` stands for your database here.
"""

import asyncio
from collections.abc import AsyncIterable, Callable, Sequence
from dataclasses import replace

from lugos.core import Agent as CoreAgent
from lugos.core import (
    AgentEvent,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    Interrupted,
    JsonValue,
    LugosConfigError,
    RunFailed,
    StopEnd,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import (
    AnswerInput,
    AnswerOutcome,
    DurableRuns,
    RecordOptions,
    ResumeEnded,
    ResumePending,
    ResumeReady,
    ResumeUnavailable,
    ResumeUnrecorded,
    Unfinished,
    create_approvals,
    memory_approval_store,
    memory_run_store,
    run_status,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

LEASE_MS = 30_000
DAY = 86_400_000
ACCOUNTING = RecordOptions(assignees=["accounting"], ttl_ms=DAY)


def pay_tool(
    payments: list[str], hang: bool, on_pay: Callable[[], None] = lambda: None
) -> Tool[JsonValue]:
    """Return a payment tool.

    `hang` makes its execution never return, as when the process dies while the payment service
    is being called; `on_pay` tells the test that the payment started.
    """

    async def execute(_input: JsonValue, ctx: ToolContext) -> JsonValue:
        payments.append(ctx.idempotency_key)
        on_pay()
        if hang:
            await asyncio.Event().wait()
        return "paid"

    return Tool(
        name="pay",
        description="Pays a supplier invoice.",
        input_schema={"type": "object", "properties": {"invoice": {"type": "string"}}},
        effect="write",
        execute=execute,
    )


def pay_turn(invoice: str | None) -> list[ToolCall | FinishPart]:
    """Return a reply that pays `invoice`."""
    data = "{}" if invoice is None else f'{{"invoice":"{invoice}"}}'
    return [
        ToolCall(call_id="call-1", name="pay", input=data),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


DONE = [
    TextDeltaPart(delta="Invoice F-7 is paid."),
    FinishPart(finish_reason=FinishReason(unified="stop")),
]


def payer(
    payments: list[str], *, hang: bool, replies: str, on_pay: Callable[[], None] = lambda: None
) -> CoreAgent:
    """Return the agent each process builds at start-up; only its model's script and tool differ."""
    return define_agent(
        name="payer",
        model=fake_model([pay_turn("F-7")] if replies == "first" else [DONE, DONE]),
        tools=[pay_tool(payments, hang, on_pay)],
        budget=Budget(max_steps=4),
        ids=sequential_ids("pay-"),
    )


def approval_payer(invoice: str | None, payments: list[str], ids: bool = True) -> CoreAgent:
    """Return a payer whose payment needs approval."""
    return define_agent(
        name="payer",
        model=fake_model([pay_turn(invoice)]),
        tools=[replace(pay_tool(payments, False), needs_approval=True)],
        budget=Budget(max_steps=4),
        ids=sequential_ids("pay-") if ids else None,
    )


async def events_of(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in run]


def paused_in(events: Sequence[AgentEvent]) -> list[Interrupted]:
    """Return the `interrupt` events of a run."""
    return [event for event in events if isinstance(event, Interrupted)]


class Now:
    """A clock the test moves."""

    def __init__(self, time: int) -> None:
        """Start at `time`."""
        self.time = time

    def now(self) -> int:
        """Return the time the test set."""
        return self.time


class RecoverARunAfterACrashTest(OfflineAsyncTestCase):
    """recover a run after a crash."""

    async def test_recover(self) -> None:
        """given a durable run whose process died while paying, when another process resumes it
        after the lease, then the payment is an unknown-outcome request; once approved the run
        pays again with the same idempotency key and ends, and the run then reads as ended
        """
        clock = Now(1_000)
        store = memory_approval_store()
        runs = DurableRuns(
            store=memory_run_store(), ids=sequential_ids("lease-"), lease_ms=LEASE_MS
        )
        payments: list[str] = []

        # Process 1 starts the run durable, and dies during the payment: its run never returns.
        first = create_approvals(store=store, clock=clock, runs=runs)
        paying = asyncio.Event()
        dying = payer(payments, hang=True, replies="first", on_pay=paying.set)
        task = asyncio.create_task(
            events_of(dying.run("Pay invoice F-7.", durable=first.durable_run()))
        )
        await paying.wait()
        self.assertEqual(payments, ["pay-1:1:0"])
        self.assertEqual(await first.resume_options("pay-1"), ResumeUnavailable(reason="claimed"))

        # Process 2, once the lease has expired, takes the run over.
        clock.time += LEASE_MS
        desk = create_approvals(store=store, clock=clock, runs=runs)
        # A durable desk's ready answer always carries the run's save port, to pass as `durable`.
        taken = await desk.resume_options("pay-1")
        assert isinstance(taken, ResumeReady), f"not ready: {taken}"
        agent = payer(payments, hang=False, replies="after")
        recovered = await events_of(
            agent.run(resume=taken.resume, approvals=taken.approvals, durable=taken.durable)
        )
        # Nobody knows whether the payment went through: a human decides, nothing is paid twice.
        unknown = paused_in(recovered)[0].request.outcome_unknown
        self.assertEqual(None if unknown is None else unknown.key, "pay-1:1:0")
        self.assertEqual(payments, ["pay-1:1:0"])

        # The human checks with the payment service, which has no payment for that key, and
        # approves.
        await desk.record(recovered, ACCOUNTING)
        request = (await desk.queue("accounting"))[0]
        assert request.outcome_unknown is not None
        self.assertEqual((request.tool_name, request.outcome_unknown.key), ("pay", "pay-1:1:0"))
        # The retry must send what the first attempt sent, so an edited input is refused.
        edited = AnswerInput(actor="cleo", answer=Approved(input={"invoice": "F-8"}))
        self.assertEqual(
            await desk.answer(request.request_id, edited), AnswerOutcome(kind="invalid")
        )
        await desk.answer(request.request_id, AnswerInput(actor="cleo", answer=Approved()))

        ready = await desk.resume_options("pay-1")
        assert isinstance(ready, ResumeReady), f"not ready: {ready}"
        result = await agent.run(
            resume=ready.resume, approvals=ready.approvals, durable=ready.durable
        ).result
        self.assertEqual((result.stop_reason, result.output), ("end", "Invoice F-7 is paid."))
        # The service received the same key twice, so it pays at most once.
        self.assertEqual(payments, ["pay-1:1:0", "pay-1:1:0"])

        self.assertEqual(
            await desk.resume_options("pay-1"),
            ResumeEnded(end=StopEnd(stop_reason="end", output="Invoice F-7 is paid.")),
        )
        task.cancel()

    async def test_unrecorded(self) -> None:
        """given a durable run that paused for approval and whose process died before recording
        it, when resumeOptions is called, then it answers unrecorded with the interrupt events to
        record, and never resumes the request as denied
        """
        runs = DurableRuns(
            store=memory_run_store(), ids=sequential_ids("lease-"), lease_ms=LEASE_MS
        )
        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(1_000), runs=runs)
        agent = approval_payer("F-9", [])
        events = await events_of(agent.run("Pay invoice F-9.", durable=desk.durable_run()))
        paused = paused_in(events)

        readiness = await desk.resume_options("pay-1")
        self.assertEqual(readiness, ResumeUnrecorded(requests=tuple(paused)))
        assert isinstance(readiness, ResumeUnrecorded)
        await desk.record(readiness.requests, ACCOUNTING)
        pending = await desk.resume_options("pay-1")
        assert isinstance(pending, ResumePending)
        self.assertEqual(
            [(record.tool_name, record.status) for record in pending.pending], [("pay", "pending")]
        )

    async def test_misconfigured(self) -> None:
        """given a durable desk, when it is misconfigured or given a run started without durable,
        then it throws LugosConfigError
        """
        store = memory_approval_store()
        clock = fixed_clock(0)
        ids = sequential_ids("lease-")
        for lease_ms in (0, -1, 1.5, float("nan")):
            with self.subTest(lease_ms), self.assertRaises(LugosConfigError):
                runs = DurableRuns(store=memory_run_store(), ids=ids, lease_ms=lease_ms)
                create_approvals(store=store, clock=clock, runs=runs)

        runs = DurableRuns(store=memory_run_store(), ids=ids, lease_ms=1)
        desk = create_approvals(store=store, clock=clock, runs=runs)
        loose = await events_of(approval_payer(None, [], ids=False).run("Pay."))
        with self.assertRaises(LugosConfigError):
            await desk.record(loose, ACCOUNTING)

    async def test_one_port_per_run(self) -> None:
        """given one save port passed to two runs, when the second run starts, then its save is
        lost and it ends with run.error lease_lost before any tool call
        """
        desk = create_approvals(
            store=memory_approval_store(),
            clock=fixed_clock(0),
            runs=DurableRuns(
                store=memory_run_store(), ids=sequential_ids("lease-"), lease_ms=LEASE_MS
            ),
        )
        payments: list[str] = []
        agent = approval_payer(None, payments)
        port = desk.durable_run()  # one port per run: this one is used twice by mistake
        await events_of(agent.run("Pay F-1.", durable=port))
        second = await events_of(agent.run("Pay F-2.", durable=port))
        last = second[-1]
        assert isinstance(last, RunFailed)
        self.assertEqual(last.error.code, "lease_lost")
        self.assertEqual(payments, [])

    async def test_release(self) -> None:
        """given a durable run answered and claimed whose resume could not start, when the claim is
        released at its version, then it reads interrupted and can be claimed again; a stale
        release, another agent and runAgent change nothing
        """
        run_store = memory_run_store()
        desk = create_approvals(
            store=memory_approval_store(),
            clock=fixed_clock(1_000),
            runs=DurableRuns(store=run_store, ids=sequential_ids("lease-"), lease_ms=LEASE_MS),
        )
        agent = approval_payer("F-3", [])
        events = await events_of(agent.run("Pay invoice F-3.", durable=desk.durable_run()))
        write = (await desk.record(events, ACCOUNTING))[0]
        await desk.answer(write.record.request_id, AnswerInput(actor="cleo", answer=Approved()))

        # A server routes the resume to the run's own agent; any other agent learns nothing.
        self.assertEqual(await desk.run_agent("pay-1"), "payer")
        self.assertEqual(
            await desk.resume_options("pay-1", agent="billing"), ResumeUnavailable(reason="missing")
        )
        claimed = await desk.resume_options("pay-1", agent="payer")
        assert isinstance(claimed, ResumeReady), f"not ready: {claimed}"

        # Say agent.run raised here: nothing ran. A stale version gives nothing back.
        await desk.release("pay-1", claimed.version - 1)
        self.assertEqual(await desk.resume_options("pay-1"), ResumeUnavailable(reason="claimed"))
        await desk.release("pay-1", claimed.version)
        record = await run_store.load("pay-1")
        assert record is not None
        self.assertEqual(run_status(record, 1_000), Unfinished(kind="interrupted"))
        again = await desk.resume_options("pay-1")
        assert isinstance(again, ResumeReady)
        self.assertEqual(again.approvals, claimed.approvals)
