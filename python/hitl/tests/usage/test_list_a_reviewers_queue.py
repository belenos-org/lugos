# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/usage/list-a-reviewers-queue.test.ts
"""List a reviewer's queue.

Task: show each reviewer the requests waiting for them, oldest first. Who the assignees are is the
application's rule; the desk records them and answers `queue` and `get`.
"""

from lugos.core import (
    AgentEvent,
    Budget,
    Denied,
    FinishPart,
    FinishReason,
    JsonValue,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import AnswerInput, RecordOptions, create_approvals, memory_approval_store
from lugos.testing import OfflineAsyncTestCase, fake_model, sequential_ids

DAY = 86_400_000


class Clock:
    """A clock the test moves."""

    def __init__(self, now: int) -> None:
        """Start at `now`."""
        self.time = now

    def now(self) -> int:
        """Return the time the test set."""
        return self.time


def deployed(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
    """Deploy."""
    return "deployed"


async def interrupted_deploy(prefix: str) -> list[AgentEvent]:
    """Return the events of a run of a fresh agent, interrupted before its `deploy` tool call."""
    deploy: Tool[JsonValue] = Tool(
        name="deploy",
        description="Deploys the service.",
        input_schema={"type": "object", "properties": {"env": {"type": "string"}}},
        effect="external",
        needs_approval=True,
        execute=deployed,
    )
    agent = define_agent(
        name="deployer",
        model=fake_model(
            [
                [
                    ToolCall(call_id="call-1", name="deploy", input='{"env":"prod"}'),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ]
            ]
        ),
        tools=[deploy],
        budget=Budget(max_steps=2),
        ids=sequential_ids(prefix),
    )
    return [event async for event in agent.run("Deploy to prod.")]


class ListAReviewersQueueTest(OfflineAsyncTestCase):
    """List a reviewer's queue."""

    async def test_queue(self) -> None:
        """FR-H6: given requests for two assignees created at different times, one already
        answered, when queue is called for an assignee, then it lists that assignee's pending
        requests by creation time
        """
        clock = Clock(0)
        desk = create_approvals(store=memory_approval_store(), clock=clock)

        async def created(prefix: str, at: int, assignees: list[str]) -> str:
            clock.time = at
            events = await interrupted_deploy(prefix)
            [write] = await desk.record(events, RecordOptions(assignees=assignees, ttl_ms=DAY))
            return write.record.request_id

        late = await created("late-", 300, ["ana"])
        bobs = await created("bob-", 100, ["bob"])
        shared = await created("shared-", 200, ["ana", "bob"])
        answered = await created("answered-", 50, ["ana"])
        await desk.answer(answered, AnswerInput(actor="ana", answer=Denied()))

        clock.time = 400

        async def queue_of(assignee: str) -> list[str]:
            return [record.request_id for record in await desk.queue(assignee)]

        self.assertEqual(await queue_of("ana"), [shared, late])
        self.assertEqual(await queue_of("bob"), [bobs, shared])
        self.assertEqual(await queue_of("carol"), [])

    async def test_expired_requests_leave_the_queue(self) -> None:
        """given a pending request, when its expiresAt is reached, then it leaves the queue and get
        reads it as expired; get reads an unknown request as undefined
        """
        clock = Clock(1_000)
        desk = create_approvals(store=memory_approval_store(), clock=clock)
        events = await interrupted_deploy("q-")
        [write] = await desk.record(events, RecordOptions(assignees=["ana"], ttl_ms=1_000))
        request_id = write.record.request_id
        [queued] = await desk.queue("ana")
        self.assertEqual(
            (queued.request_id, queued.tool_name, queued.input),
            (request_id, "deploy", {"env": "prod"}),
        )

        clock.time = 2_000
        self.assertEqual(await desk.queue("ana"), ())
        record = await desk.get(request_id)
        assert record is not None
        self.assertEqual((record.status, record.expires_at), ("expired", 2_000))
        self.assertIsNone(await desk.get("no-such-request"))
