# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/usage/map-run-events-with-agui-events.test.ts
"""Task: map a run's events to AG-UI events without a server.

For example to write them to another transport or to replay a stored run. `agui_events` is a pure
function: the same events always give the same AG-UI events, with no clock, no ids and no I/O.
`agui_handler` streams exactly this mapping (see test_serve_an_agent_to_an_ag_ui_client.py). The
README describes the mapping:
https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import json
from collections.abc import AsyncIterable, Mapping, Sequence

from lugos.ag_ui import AguiEvent, StepStartedEvent, agui_event_to_json, agui_events
from lugos.core import (
    AgentEvent,
    Budget,
    Decision,
    Deny,
    ErrorPart,
    FinishPart,
    FinishReason,
    Interrupt,
    Interrupted,
    JsonValue,
    LugosError,
    Middleware,
    ModelStreamPart,
    Proceed,
    ReportedUsage,
    RunFailed,
    RunFinished,
    RunStarted,
    SerializableError,
    StepContext,
    TextDeltaPart,
    Tool,
    ToolCall,
    define_agent,
)
from lugos.testing import (
    OfflineAsyncTestCase,
    fake_model,
    fixed_clock,
    sequential_ids,
)

Frame = dict[str, JsonValue]

LOOKUP = Tool[object](
    name="lookup",
    description="Looks a word up.",
    input_schema={"type": "object"},
    effect="read",
    execute=lambda _input, _ctx: {"hits": 2},
)


def mapped(
    events: Sequence[AgentEvent], interrupts: Mapping[str, str] | None = None
) -> list[AguiEvent]:
    """Map `events` with the client's ids thread-1 and run-1."""
    return agui_events(events=events, thread_id="thread-1", run_id="run-1", interrupts=interrupts)


def as_json(events: Sequence[AguiEvent]) -> list[Frame]:
    """Return the AG-UI JSON form of each event, as a client reads it."""
    return [agui_event_to_json(event) for event in events]


def picked(frame: Frame, *keys: str) -> Frame:
    """Return the fields `keys` of `frame`, those it has."""
    return {key: frame[key] for key in keys if key in frame}


async def events_of(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run, in order, as `agent.run` yields them."""
    return [event async for event in run]


def stop() -> FinishPart:
    """Return the finish of a reply that answers."""
    return FinishPart(finish_reason=FinishReason(unified="stop"))


def tool_calls(usage: ReportedUsage | None = None) -> FinishPart:
    """Return the finish of a reply that calls tools."""
    return FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage)


REPLY: list[ModelStreamPart] = [
    TextDeltaPart(delta="I will remove it."),
    ToolCall(call_id="call-1", name="lookup", input="{}"),
    tool_calls(),
]


class MapRunEventsWithAguiEventsTest(OfflineAsyncTestCase):
    """Mapping run events with agui_events."""

    async def test_order(self) -> None:
        """given the events of a run that streams text, calls a tool and answers, when aguiEvents
        maps them twice, then both results are equal and each message, tool call and step is
        closed before the next one opens
        """
        agent = define_agent(
            name="dictionary",
            model=fake_model(
                [
                    [
                        TextDeltaPart(delta="Let me "),
                        TextDeltaPart(delta="look."),
                        ToolCall(call_id="call-1", name="lookup", input='{"word":"lugos"}'),
                        tool_calls(),
                    ],
                    [TextDeltaPart(delta="Two entries."), stop()],
                ]
            ),
            tools=[LOOKUP],
            budget=Budget(max_steps=4),
            clock=fixed_clock(0),
            ids=sequential_ids("lugos-"),
        )
        events = await events_of(agent.run("What does lugos mean?"))

        first = mapped(events)

        self.assertEqual(mapped(events), first)
        self.assertEqual(
            [event.TYPE for event in first],
            [
                "RUN_STARTED",
                "STEP_STARTED",
                "TEXT_MESSAGE_START",
                "TEXT_MESSAGE_CONTENT",
                "TEXT_MESSAGE_CONTENT",
                "TEXT_MESSAGE_END",  # any event other than a text delta closes the open message
                "CUSTOM",  # lugos.usage, the model call's usage
                "TOOL_CALL_START",
                "TOOL_CALL_ARGS",
                "TOOL_CALL_END",
                "TOOL_CALL_RESULT",
                "STEP_FINISHED",  # a new step closes the open one
                "STEP_STARTED",
                "TEXT_MESSAGE_START",
                "TEXT_MESSAGE_CONTENT",
                "TEXT_MESSAGE_END",
                "CUSTOM",
                "STEP_FINISHED",
                "RUN_FINISHED",
            ],
        )
        self.assertEqual(first[1], StepStartedEvent(step_name="step-1"))
        # The tool call streams its whole input, and its result is the JSON text the model gets.
        frames = as_json(first[7:11])
        self.assertEqual(
            [
                picked(frames[0], "type", "toolCallId", "toolCallName"),
                picked(frames[1], "type", "toolCallId", "delta"),
                picked(frames[2], "type", "toolCallId"),
                picked(frames[3], "type", "toolCallId", "messageId", "content"),
            ],
            [
                {"type": "TOOL_CALL_START", "toolCallId": "call-1", "toolCallName": "lookup"},
                {"type": "TOOL_CALL_ARGS", "toolCallId": "call-1", "delta": '{"word":"lugos"}'},
                {"type": "TOOL_CALL_END", "toolCallId": "call-1"},
                {
                    "type": "TOOL_CALL_RESULT",
                    "toolCallId": "call-1",
                    "messageId": "call-1-result",
                    "content": '{"hits":2}',
                },
            ],
        )

    async def test_endings(self) -> None:
        """given runs that stop on max_steps, fail on a provider error, or report no usage, when
        they are mapped, then RUN_FINISHED says cancelled with the stop reason, RUN_ERROR carries
        a generic message and the code, and an estimated usage stays out of the totals
        """
        call = ToolCall(call_id="call-1", name="lookup", input="{}")

        async def run(
            script: Sequence[Sequence[ModelStreamPart]], max_steps: int = 4
        ) -> list[AgentEvent]:
            agent = define_agent(
                name="dictionary",
                model=fake_model(script),
                tools=[LOOKUP],
                budget=Budget(max_steps=max_steps),
            )
            return await events_of(agent.run("Look it up."))

        stopped = as_json(mapped(await run([[call, tool_calls()]], 1)))
        self.assertEqual(
            picked(stopped[-1], "type", "outcome", "metadata"),
            {
                "type": "RUN_FINISHED",
                "outcome": {"type": "cancelled"},
                "metadata": {"lugos": {"stopReason": "max_steps"}},
            },
        )

        failing = await run(
            [
                [call, tool_calls(ReportedUsage(input_tokens=10, output_tokens=5))],
                [
                    ErrorPart(
                        error=LugosError("provider_error", "SECRET upstream said 502"),
                        request_sent=False,
                    )
                ],
            ]
        )
        failed = as_json(mapped(failing))
        # The error's message stays on the server; the client reads only its code.
        self.assertEqual(
            failed[-1],
            {
                "type": "RUN_ERROR",
                "message": "The run failed (provider_error).",
                "code": "provider_error",
                "usage": [{"inputTokens": 10, "outputTokens": 5}],
            },
        )
        self.assertNotIn("SECRET", json.dumps(failed))

        unmetered = as_json(mapped(await run([[TextDeltaPart(delta="Hi."), stop()]])))
        custom = next(frame for frame in unmetered if frame["type"] == "CUSTOM")
        self.assertEqual(custom["name"], "lugos.usage")
        value = custom["value"]
        assert isinstance(value, dict)
        usage = value["usage"]
        assert isinstance(usage, dict)
        self.assertIs(usage.get("estimated"), True)
        self.assertEqual(
            picked(unmetered[-1], "type", "outcome"),
            {"type": "RUN_FINISHED", "outcome": {"type": "success"}},
        )
        self.assertNotIn("usage", unmetered[-1])

    def test_replay(self) -> None:
        """given a stored event log whose run.error has no code, when it is replayed through
        aguiEvents, then RUN_ERROR says only that the run failed and nothing follows it
        """
        log: list[AgentEvent] = [
            RunStarted(run_id="lugos-1", agent="dictionary"),
            RunFailed(error=SerializableError(name="Error", message="SECRET stack trace")),
            RunFinished(stop_reason="end"),
        ]

        self.assertEqual(
            as_json(mapped(log)[1:]),
            [
                {
                    "type": "RUN_ERROR",
                    "message": "The run failed.",
                    "usage": [{"inputTokens": 0, "outputTokens": 0}],
                }
            ],
        )

    async def test_decisions(self) -> None:
        """given a reply that afterModel denies and a tool call that beforeTool denies, when the
        runs are mapped, then only a reply with text that afterModel rejected is marked
        lugos.discarded, and the denied tool call gets a result with the reason
        """
        rejected = await events_of(
            define_agent(
                name="dictionary",
                model=fake_model([REPLY]),
                tools=[LOOKUP],
                budget=Budget(max_steps=4),
                middleware=[Middleware(after_model=lambda _ctx, _reply: Deny(reason="Off topic."))],
            ).run("Remove it.")
        )
        tool_denied = await events_of(
            define_agent(
                name="dictionary",
                model=fake_model([REPLY, [TextDeltaPart(delta="I may not."), stop()]]),
                tools=[LOOKUP],
                budget=Budget(max_steps=4),
                middleware=[
                    Middleware(before_tool=lambda _ctx, _call: Deny(reason="Not allowed."))
                ],
            ).run("Remove it.")
        )

        # The client already showed the text: lugos.discarded tells it to strike that message out.
        first = as_json(mapped(rejected))
        message_id = next(f for f in first if f["type"] == "TEXT_MESSAGE_START")["messageId"]
        self.assertIn(
            {"type": "CUSTOM", "name": "lugos.discarded", "value": {"messageId": message_id}},
            first,
        )
        self.assertEqual(first[-1].get("metadata"), {"lugos": {"stopReason": "denied"}})
        self.assertNotIn("Off topic.", json.dumps(first))

        second = as_json(mapped(tool_denied))
        self.assertEqual(
            [f for f in second if f["type"] == "CUSTOM" and f["name"] == "lugos.discarded"], []
        )
        result = next(f for f in second if f["type"] == "TOOL_CALL_RESULT")
        self.assertEqual(result["toolCallId"], "call-1")
        content = result["content"]
        assert isinstance(content, str)
        self.assertIn("Not allowed.", content)
        self.assertEqual(second[-1].get("result"), "I may not.")

        # A text-less reply that afterModel denies discards nothing: the earlier step's text stands.
        def deny_second(ctx: StepContext, _reply: object) -> Decision:
            return Deny(reason="No.") if ctx.step == 2 else Proceed()

        later_denied = await events_of(
            define_agent(
                name="dictionary",
                model=fake_model(
                    [
                        REPLY,
                        [ToolCall(call_id="call-2", name="lookup", input="{}"), tool_calls()],
                    ]
                ),
                tools=[LOOKUP],
                budget=Budget(max_steps=4),
                middleware=[Middleware(after_model=deny_second)],
            ).run("Remove it.")
        )
        third = as_json(mapped(later_denied))
        self.assertEqual(
            [f for f in third if f["type"] == "CUSTOM" and f["name"] == "lugos.discarded"], []
        )
        self.assertEqual(
            [f for f in third if f["type"] == "TOOL_CALL_START" and f["toolCallId"] == "call-2"],
            [],
        )
        # The reference also checks the type of the options argument; agui_events takes keyword
        # arguments, which pyright checks at each use above.

    async def test_interrupts(self) -> None:
        """given the stored events of a run paused on an approval, and of another paused by
        beforeModel, when aguiEvents maps them, the first with its recorded expiry, then each
        RUN_FINISHED lists one interrupt per request with its id, reason, expiry and effect, and
        neither carries the instructions of the agent
        """
        publish = Tool[object](
            name="publish",
            description=LOOKUP.description,
            input_schema=LOOKUP.input_schema,
            effect="write",
            needs_approval=True,
            execute=LOOKUP.execute,
        )
        events = await events_of(
            define_agent(
                name="editor",
                instructions="SECRET instructions",
                model=fake_model(
                    [[ToolCall(call_id="call-1", name="publish", input="{}"), tool_calls()]]
                ),
                tools=[publish],
                budget=Budget(max_steps=2),
            ).run("Publish it.")
        )
        request = next(event.request for event in events if isinstance(event, Interrupted))

        # `interrupts` gives the expiry your store recorded for each request, by request_id.
        approval = as_json(mapped(events, {request.request_id: "2200-01-01T00:00:00.000Z"}))

        self.assertEqual(
            approval[-1],
            {
                "type": "RUN_FINISHED",
                "threadId": "thread-1",
                "runId": "run-1",
                "outcome": {
                    "type": "interrupt",
                    "interrupts": [
                        {
                            "id": request.request_id,
                            "reason": "tool_approval",
                            "message": request.reason,
                            "toolCallId": "call-1",
                            "expiresAt": "2200-01-01T00:00:00.000Z",
                            "metadata": {"lugos": {"effect": "write"}},
                        }
                    ],
                },
                "metadata": {"lugos": {"stopReason": "interrupted"}},
            },
        )
        self.assertNotIn("SECRET", json.dumps(approval))

        # A middleware interrupt asks about no tool call: reason approval, no effect, no expiry.
        checked = as_json(
            mapped(
                await events_of(
                    define_agent(
                        name="editor",
                        model=fake_model([]),
                        budget=Budget(max_steps=2),
                        middleware=[
                            Middleware(before_model=lambda _ctx: Interrupt(reason="Check first."))
                        ],
                    ).run("Publish it.")
                )
            )
        )[-1]
        outcome = checked["outcome"]
        assert isinstance(outcome, dict)
        interrupts = outcome["interrupts"]
        assert isinstance(interrupts, list) and len(interrupts) == 1
        interrupt = interrupts[0]
        assert isinstance(interrupt, dict)
        self.assertIsInstance(interrupt["id"], str)
        self.assertEqual(
            (outcome["type"], picked(interrupt, "reason", "message")),
            ("interrupt", {"reason": "approval", "message": "Check first."}),
        )
        self.assertNotIn("toolCallId", json.dumps(checked))
