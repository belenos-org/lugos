# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/usage/let-unanswered-requests-expire.test.ts
"""Let unanswered requests expire.

Task: give every approval request a time to live, so that a request nobody answers resumes as
denied instead of blocking the run forever. There is no timer: the desk reads the clock it was
given. This file asserts the expiry instant, what the tool and the model see, and the
configuration error.
"""

import math

from lugos.core import (
    Budget,
    Denied,
    FinishPart,
    FinishReason,
    JsonValue,
    LugosConfigError,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolResultReported,
    define_agent,
)
from lugos.hitl import RecordOptions, ResumeReady, create_approvals, memory_approval_store
from lugos.testing import OfflineAsyncTestCase, fake_model, sequential_ids


class Clock:
    """A clock the test moves."""

    def __init__(self, now: int) -> None:
        """Start at `now`."""
        self.time = now

    def now(self) -> int:
        """Return the time the test set."""
        return self.time


class LetUnansweredRequestsExpireTest(OfflineAsyncTestCase):
    """Let unanswered requests expire."""

    async def test_expire(self) -> None:
        """FR-H5: given a request whose expiresAt is reached, when it is read and the run resumes,
        then it reads as expired, resumes as denied with the reason expired, and the tool does not
        run
        """
        ran: list[str] = []

        def send(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
            ran.append("send_email")
            return len(ran)

        agent = define_agent(
            name="mailer",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="call-1", name="send_email", input="{}"),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="Not sent: nobody approved it in time."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            tools=[
                Tool(
                    name="send_email",
                    description="Sends the report.",
                    input_schema={"type": "object"},
                    effect="external",
                    needs_approval=True,
                    execute=send,
                )
            ],
            budget=Budget(max_steps=4),
            ids=sequential_ids("mail-"),
        )
        clock = Clock(1_000)
        desk = create_approvals(store=memory_approval_store(), clock=clock)
        events = [event async for event in agent.run("Send the report.")]
        [write] = await desk.record(events, RecordOptions(assignees=["ana"], ttl_ms=1_000))
        request_id, run_id = write.record.request_id, write.record.run_id

        clock.time = 1_999
        pending = await desk.get(request_id)
        self.assertEqual(None if pending is None else pending.status, "pending")
        clock.time = 2_000  # createdAt + ttlMs: expired from this instant on
        expired = await desk.get(request_id)
        assert expired is not None
        self.assertEqual((expired.status, expired.expires_at), ("expired", 2_000))

        ready = await desk.resume_options(run_id)
        assert isinstance(ready, ResumeReady)
        self.assertEqual(dict(ready.approvals), {request_id: Denied(reason="expired")})
        resumed = [
            event async for event in agent.run(resume=ready.resume, approvals=ready.approvals)
        ]
        results = [
            (event.result.kind, event.result.output)
            for event in resumed
            if isinstance(event, ToolResultReported)
        ]
        self.assertEqual(results, [("denied", {"code": "denied", "message": "expired"})])
        self.assertEqual(ran, [])

    async def test_time_to_live_must_be_positive(self) -> None:
        """given a time to live that is not a positive number, when a run is recorded, then record
        throws LugosConfigError and stores nothing
        """
        store = memory_approval_store()
        desk = create_approvals(store=store, clock=Clock(0))
        for ttl in (0, -1, math.nan, math.inf):
            with self.subTest(ttl), self.assertRaises(LugosConfigError):
                await desk.record([], RecordOptions(assignees=["ana"], ttl_ms=ttl))
        self.assertEqual(store.to_json(), {"runs": [], "records": []})
