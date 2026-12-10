# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/acceptance/durable.test.ts
"""Durable runs (ADR 0011, section 10; ADR 0008): FR-A2A9 and FR-A2A10.

Through `lugos.hitl`'s desk with a run store, several processes and the in-process server. A
process is killed by a save that never answers: it never settles, like a dead process.
"""

import asyncio
import json
from collections.abc import AsyncIterable, Sequence
from typing import Literal

from lugos.a2a import connect_a2a
from lugos.core import (
    Agent,
    AgentEvent,
    Approved,
    Budget,
    Interrupted,
    JournalEntry,
    JsonValue,
    ModelStreamPart,
    RunFinished,
    Save,
    SavePort,
    approval_record_to_json,
    approval_request_to_json,
    define_agent,
    run_state_to_json,
)
from lugos.hitl import (
    AnswerInput,
    DurableRuns,
    RecordOptions,
    ResumeReady,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import FakeModel, OfflineAsyncTestCase, fake_model, sequential_ids

from ..support.executor import TckExecutor
from ..support.runs import call_turn, keyed, text_turn, tool_results_in
from ..support.server import AGENT_URL, JsonObject, a2a_server, agent_card
from ..support.transport import TestTransport

DAY = 86_400_000
LEASE_MS = 1_000


class MovableClock:
    """A clock the test moves."""

    def __init__(self, start: int) -> None:
        """Start at `start`."""
        self.time = start

    def now(self) -> int:
        """Return the time the test set."""
        return self.time


async def collect(events: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in events]


def interrupts_in(events: Sequence[AgentEvent]) -> list[Interrupted]:
    """Return the interrupt events among `events`."""
    return [event for event in events if isinstance(event, Interrupted)]


class KilledAtSettle:
    """`port`, in a process that dies at its first `settle` save: that save never answers."""

    def __init__(self, port: SavePort) -> None:
        """Wrap `port`."""
        self._port = port
        self.killed = asyncio.Event()

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The wrapped port's journal."""
        return self._port.journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Apply the save, unless it is a settle: then die."""
        if save.point != "settle":
            return await self._port.save(save)
        self.killed.set()
        await asyncio.Event().wait()
        raise AssertionError("unreachable")


async def until_killed(port: KilledAtSettle, events: AsyncIterable[AgentEvent]) -> None:
    """Run `events` until the process dies, then drop the run it left behind."""
    run = asyncio.create_task(collect(events))
    killed = asyncio.create_task(port.killed.wait())
    await asyncio.wait({killed, run}, return_when=asyncio.FIRST_COMPLETED)
    killed.cancel()
    run.cancel()


class Process:
    """A process: a new connection, and an agent over it."""

    def __init__(self, agent: Agent, model: FakeModel) -> None:
        """Keep them."""
        self.agent = agent
        self.model = model


class World:
    """What the processes share: a server, a desk with its stores, and a clock."""

    def __init__(self) -> None:
        """Start the server and the desk."""
        self.server = TckExecutor()
        self.wire = TestTransport(a2a_server(agent_card(), self.server))
        self.clock = MovableClock(1_000)
        self.runs = memory_run_store()
        self.desk = create_approvals(
            store=memory_approval_store(),
            clock=self.clock,
            runs=DurableRuns(store=self.runs, ids=sequential_ids("lease-"), lease_ms=LEASE_MS),
        )
        self.keys: list[str] = []
        self.processes = 0

    async def process(self, script: Sequence[Sequence[ModelStreamPart]]) -> Process:
        """Start a new process: a new connection and an agent over it, following `script`."""
        connection = await connect_a2a(url=AGENT_URL, transport=self.wire, name="weather")
        model = fake_model(script)
        self.processes += 1
        agent = define_agent(
            name="assistant",
            model=model,
            tools=[keyed(connection.tool, self.keys)],
            budget=Budget(max_steps=4),
            clock=self.clock,
            ids=sequential_ids(f"p{self.processes}-"),
        )
        return Process(agent, model)

    def messages(self) -> list[JsonObject]:
        """Return the message of each SendMessage the server received."""
        return self.wire.messages()

    async def approve(self, asked: Sequence[Interrupted], content: JsonValue = None) -> str:
        """Record `asked` and answer its one request approved, with `content` when given."""
        await self.desk.record(asked, RecordOptions(assignees=[], ttl_ms=DAY, asker="alice"))
        request_id = asked[0].request.request_id
        answer = Approved() if content is None else Approved(content=content)
        answered = await self.desk.answer(request_id, AnswerInput(actor="alice", answer=answer))
        if answered.kind != "ok":
            raise AssertionError(f"the answer was {answered.kind}")
        return request_id

    async def ready(self, run_id: str) -> ResumeReady:
        """Return the options of a ready run."""
        options = await self.desk.resume_options(run_id)
        if not isinstance(options, ResumeReady):
            raise AssertionError(f"not ready: {options!r}")
        return options


class Recovery:
    """A recovery: its events, its interrupts, and the messages its retry sent."""

    def __init__(
        self, recovered: list[AgentEvent], asked: list[Interrupted], retried: list[JsonObject]
    ) -> None:
        """Keep them."""
        self.recovered = recovered
        self.asked = asked
        self.retried = retried


async def recover_and_retry(shared: World, run_id: str) -> Recovery:
    """After a process died at `run_id`'s settle: the next one recovers, is asked, approved."""
    stranded = await shared.runs.load(run_id)
    if stranded is None or stranded.lease is None:
        raise AssertionError("no lease")
    shared.clock.time = stranded.lease.expires_at
    recovering = await shared.ready(run_id)
    second = await shared.process([text_turn("Not asked.")])
    recovered = await collect(
        second.agent.run(
            resume=recovering.resume, approvals=recovering.approvals, durable=recovering.durable
        )
    )
    asked = interrupts_in(recovered)
    before = len(shared.messages())
    await shared.approve(asked)
    retrying = await shared.ready(run_id)
    third = await shared.process([text_turn("Done.")])
    await third.agent.run(
        resume=retrying.resume, approvals=retrying.approvals, durable=retrying.durable
    ).result
    return Recovery(recovered, asked, shared.messages()[before:])


class DurableTest(OfflineAsyncTestCase):
    """A2A tools in durable runs."""

    async def test_second_process(self) -> None:
        """FR-A2A9: given @lugos/hitl’s desk with memoryApprovalStore and runs: { store:
        memoryRunStore(), ... }; a durable run whose (external) A2A tool asks once; the
        interrupt recorded and answered approved through the desk; a second process with a
        new connection acting on desk.resumeOptions, when the second process runs, then it
        ends end with the task’s value; the server saw exactly one first message and one
        follow-up, on the same task; the run record’s state holds the request’s carry and
        the approval record does not
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        shared = World()
        first = await shared.process(
            [call_turn("weather", "tck-input-required weather"), text_turn("Not asked.")]
        )
        events = await collect(
            first.agent.run("Ask the remote agent.", durable=shared.desk.durable_run())
        )
        asked = interrupts_in(events)
        self.assertEqual(len(asked), 1)
        [question] = asked
        run_id = question.state.run_id
        carry = approval_request_to_json(question.request).get("carry")
        self.assertIsNotNone(carry)
        request_id = await shared.approve(asked, {"reply": "Paris"})

        # The carry is kept at rest in the run record's state.
        waiting = await shared.runs.load(run_id)
        self.assertIsNotNone(waiting)
        if waiting is not None:
            self.assertIn(json.dumps(carry), json.dumps(run_state_to_json(waiting.state)))
        resumed = await shared.ready(run_id)
        second = await shared.process([text_turn("Sunny in Paris.")])
        result = await second.agent.run(
            resume=resumed.resume, approvals=resumed.approvals, durable=resumed.durable
        ).result

        self.assertEqual(result.stop_reason, "end")
        seen, follow_up = shared.server.seen
        [value] = tool_results_in(second.model.requests, 0)
        self.assertEqual(value.kind, "value")
        self.assertEqual(
            value.output,
            {
                "text": "It is sunny in Paris.",
                "taskId": seen.task_id,
                "contextId": seen.context_id,
            },
        )
        self.assertEqual([s.follow_up for s in shared.server.seen], [False, True])
        self.assertEqual(follow_up.task_id, seen.task_id)
        stored = await shared.desk.get(request_id)
        self.assertIsNotNone(stored)
        if stored is not None:
            self.assertEqual(stored.status, "approved")
            text = json.dumps(approval_record_to_json(stored))
            self.assertNotIn(json.dumps(carry), text)
            self.assertNotIn(seen.task_id, text)

    async def test_recovery(self) -> None:
        """FR-A2A10: given a durable run whose save port stops answering at the tool’s
        settle after its first SendMessage reached the server (the process dies); the same
        after the round-1 follow-up of FR-A2A7 reached it, when each is recovered and its
        unknown-outcome request is answered approved, then each recovery ends interrupted
        with an unknown-outcome request for the tool’s key; approved, execute runs once more
        and sends one SendMessage whose messageId equals the first message’s, <key>:0, with
        no taskId or contextId
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        # The process dies after its first message reached the server.
        early = World()
        dying = KilledAtSettle(early.desk.durable_run())
        first = await early.process([call_turn("weather", "tck-complete-task weather")])
        await until_killed(dying, first.agent.run("Ask the remote agent.", durable=dying))
        self.assertEqual(len(early.server.seen), 1)
        key = early.keys[0]
        run_id = key.split(":")[0]
        one = await recover_and_retry(early, run_id)
        last = one.recovered[-1]
        self.assertIsInstance(last, RunFinished)
        if isinstance(last, RunFinished):
            self.assertEqual(last.stop_reason, "interrupted")
        self.assertEqual(
            [approval_request_to_json(a.request).get("outcomeUnknown") for a in one.asked],
            [{"key": key}],
        )
        self.assertEqual(early.keys, [key, key])
        self.assertEqual(
            one.retried,
            [
                {
                    "messageId": f"{key}:0",
                    "role": "ROLE_USER",
                    "parts": [{"text": "tck-complete-task weather"}],
                }
            ],
        )
        self.assertEqual(early.messages()[0].get("messageId"), f"{key}:0")

        # The process dies after the round-1 follow-up reached the server.
        late = World()
        asking = await late.process(
            [call_turn("weather", "tck-input-required weather"), text_turn("Not asked.")]
        )
        events = await collect(
            asking.agent.run("Ask the remote agent.", durable=late.desk.durable_run())
        )
        [question] = interrupts_in(events)
        late_run = question.state.run_id
        await late.approve(interrupts_in(events), {"reply": "Paris"})
        resuming = await late.ready(late_run)
        if resuming.durable is None:
            self.fail("no durable port")
        killed = KilledAtSettle(resuming.durable)
        second = await late.process([text_turn("Not asked.")])
        await until_killed(
            killed,
            second.agent.run(resume=resuming.resume, approvals=resuming.approvals, durable=killed),
        )
        self.assertEqual([s.follow_up for s in late.server.seen], [False, True])
        late_key = late.keys[0]
        two = await recover_and_retry(late, late_run)
        self.assertEqual(
            [approval_request_to_json(a.request).get("outcomeUnknown") for a in two.asked],
            [{"key": late_key}],
        )
        self.assertEqual(late.keys, [late_key, late_key, late_key])
        self.assertEqual(
            two.retried,
            [
                {
                    "messageId": f"{late_key}:0",
                    "role": "ROLE_USER",
                    "parts": [{"text": "tck-input-required weather"}],
                }
            ],
        )
