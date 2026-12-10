# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/usage/record-approval-requests.test.ts
"""Task: record the approval requests of an interrupted run.

When a run interrupts, the handler calls `interrupts` with the interrupt events and the request
context before it writes RUN_FINISHED; the hook stores the requests and returns each one's
`expires_at`. The guide records them on an approval desk and shows a handler without the hook;
this file shows what the client reads, with activities, and a hook that fails. The README
describes the hooks:
https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import json
from collections.abc import Sequence

from lugos.ag_ui import (
    ActivitySnapshotEvent,
    AguiRequestContext,
    AguiStart,
    AguiStartContext,
    RecordedInterrupts,
    Serve,
    agui_handler,
)
from lugos.core import (
    AbortController,
    Agent,
    AgentEvent,
    ApprovalRequest,
    Budget,
    Decision,
    FinishPart,
    FinishReason,
    HttpRequest,
    Interrupt,
    Interrupted,
    JsonValue,
    Middleware,
    Proceed,
    StepContext,
    Tool,
    ToolCall,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

Frame = dict[str, JsonValue]

PUBLISH = Tool[object](
    name="publish",
    description="Publishes the draft.",
    input_schema={"type": "object"},
    effect="write",
    needs_approval=True,  # every publication waits for a person
    execute=lambda _input, _ctx: {"published": True},
)
LOOKUP = Tool[object](
    name="lookup",
    description="Reads the draft.",
    input_schema={"type": "object"},
    effect="read",
    execute=lambda _input, _ctx: {"words": 120},
)


def ask_before_lookup(_ctx: StepContext, call: ToolCall) -> Decision:
    """Ask the user before the draft is read."""
    return Interrupt(reason="May I read the draft?") if call.name == "lookup" else Proceed()


def editor() -> Agent:
    """Return an agent whose reply calls both tools.

    publish needs approval, and before_tool asks about lookup.
    """
    return define_agent(
        name="editor",
        instructions="SECRET instructions",
        model=fake_model(
            [
                [
                    ToolCall(call_id="call-publish", name="publish", input="{}"),
                    ToolCall(call_id="call-lookup", name="lookup", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ]
            ]
        ),
        tools=[PUBLISH, LOOKUP],
        budget=Budget(max_steps=4),
        middleware=[Middleware(before_tool=ask_before_lookup)],
    )


def approval_card(event: AgentEvent) -> ActivitySnapshotEvent | None:
    """Return one approval card per request, shown in the page before the run ends."""
    if not isinstance(event, Interrupted):
        return None
    request_id = event.request.request_id
    tool = None if event.request.call is None else event.request.call.name
    return ActivitySnapshotEvent(
        message_id=f"approval-{request_id}",
        activity_type="approval-card",
        content={"requestId": request_id, "tool": tool},
    )


def start(_ctx: AguiStartContext) -> AguiStart:
    """Start every run on the same input."""
    return AguiStart(input="Publish my draft.")


async def events_of(serve: Serve) -> list[Frame]:
    """Post the draft request and parse each `data:` frame of the response."""
    body: JsonValue = {
        "threadId": "thread-1",
        "runId": "run-1",
        "messages": [{"id": "m1", "role": "user", "content": "Publish my draft."}],
    }
    response = await serve(
        HttpRequest(
            url="http://localhost/agents/editor/runs",
            method="POST",
            headers={"content-type": "application/json"},
            body=json.dumps(body).encode(),
        ),
        AbortController().signal,
    )
    text = b"".join([chunk async for chunk in response.body]).decode()
    frames: list[Frame] = []
    for frame in text.split("\n\n"):
        if frame.startswith("data: "):
            value: JsonValue = json.loads(frame[len("data: ") :])
            assert isinstance(value, dict)
            frames.append(value)
    return frames


class RecordApprovalRequestsTest(OfflineAsyncTestCase):
    """Recording approval requests."""

    async def test_recorded(self) -> None:
        """given a run that interrupts on two tool calls, when it is served with an interrupts
        hook, then the hook gets both requests and the request context, and RUN_FINISHED lists
        one interrupt per request with its recorded expiry and effect, after the approval cards
        """
        stored: list[tuple[Sequence[Interrupted], AguiRequestContext]] = []

        def interrupts(
            events: Sequence[Interrupted], ctx: AguiRequestContext
        ) -> RecordedInterrupts:
            stored.append((events, ctx))
            # Your store writes each request and returns when it expires, by request_id.
            return {
                event.request.request_id: f"2200-01-0{index + 1}T00:00:00.000Z"
                for index, event in enumerate(events)
            }

        serve = agui_handler(
            agent=editor(), start=start, activities=approval_card, interrupts=interrupts
        )

        events = await events_of(serve)

        self.assertEqual(len(stored), 1)
        interrupted, ctx = stored[0]
        self.assertEqual((ctx.body.thread_id, ctx.body.run_id), ("thread-1", "run-1"))
        # before_tool is asked before needs_approval, so the lookup's request comes first.
        asked, approval = (event.request for event in interrupted)
        self.assertEqual(
            events[-1],
            {
                "type": "RUN_FINISHED",
                "threadId": "thread-1",
                "runId": "run-1",
                "outcome": {
                    "type": "interrupt",
                    "interrupts": [
                        {
                            "id": asked.request_id,  # the interruptId the client answers with
                            "reason": "tool_approval",
                            "message": "May I read the draft?",
                            "toolCallId": "call-lookup",
                            "expiresAt": "2200-01-01T00:00:00.000Z",
                            "metadata": {"lugos": {"effect": "read"}},
                        },
                        {
                            "id": approval.request_id,
                            "reason": "tool_approval",
                            "message": approval.reason,
                            "toolCallId": "call-publish",
                            "expiresAt": "2200-01-02T00:00:00.000Z",
                            "metadata": {"lugos": {"effect": "write"}},
                        },
                    ],
                },
                "metadata": {"lugos": {"stopReason": "interrupted"}},
            },
        )

        def card(request: ApprovalRequest) -> Frame:
            tool = None if request.call is None else request.call.name
            return {
                "type": "ACTIVITY_SNAPSHOT",
                "messageId": f"approval-{request.request_id}",
                "activityType": "approval-card",
                "content": {"requestId": request.request_id, "tool": tool},
            }

        self.assertEqual(events[-3:-1], [card(asked), card(approval)])
        # The run state the hook received never reaches the client.
        self.assertNotIn("SECRET", json.dumps(events))

    async def test_not_recorded(self) -> None:
        """FR-AG5: given a run that interrupts with an approval card per request, served with an
        interrupts hook that fails and then with no interrupts hook at all, when the run
        interrupts, then the stream ends with RUN_ERROR interrupt_not_recorded and shows neither
        an interrupt nor an approval card
        """

        async def failing_hook(
            _events: Sequence[Interrupted], _ctx: AguiRequestContext
        ) -> RecordedInterrupts:
            raise RuntimeError("the approval store is down")

        failing = agui_handler(
            agent=editor(), start=start, activities=approval_card, interrupts=failing_hook
        )
        without_hook = agui_handler(agent=editor(), start=start, activities=approval_card)

        for serve in (failing, without_hook):
            events = await events_of(serve)

            # An interrupt that nobody can answer must not look resumable.
            self.assertEqual(
                events[-1],
                {
                    "type": "RUN_ERROR",
                    "message": "The run failed (interrupt_not_recorded).",
                    "code": "interrupt_not_recorded",
                },
            )
            types = [event["type"] for event in events]
            self.assertNotIn("ACTIVITY_SNAPSHOT", types)
            self.assertNotIn("RUN_FINISHED", types)
