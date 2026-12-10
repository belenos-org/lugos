# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Task: read the AG-UI events of a run as typed values, then write them as JSON.

In Python, `agui_events` returns frozen dataclasses, one class per AG-UI event type, so an
application can `match` on them; `agui_event_to_json` gives the wire form a client reads, in
camelCase with absent fields left out. The README lists the classes:
https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md#api-surface
"""

from lugos.ag_ui import (
    AguiEvent,
    AguiInterrupt,
    CustomEvent,
    RunErrorEvent,
    RunFinishedEvent,
    RunFinishedOutcome,
    RunStartedEvent,
    StepFinishedEvent,
    StepStartedEvent,
    TextMessageContentEvent,
    TextMessageEndEvent,
    TextMessageStartEvent,
    TokenUsage,
    ToolCallArgsEvent,
    ToolCallEndEvent,
    ToolCallResultEvent,
    ToolCallStartEvent,
    agui_event_to_json,
    agui_events,
)
from lugos.core import (
    AgentEvent,
    JsonValue,
    RunFailed,
    RunFinished,
    RunStarted,
    SerializableError,
    StepStarted,
    TextDelta,
    ToolCall,
    ToolCalled,
    ToolResult,
    ToolResultReported,
    Usage,
    UsageReported,
)
from lugos.testing import OfflineTestCase

THREAD, RUN = "thread-1", "agui-run-1"
STARTED = RunStarted(run_id="lugos-run-1", agent="dictionary")
CALL = ToolCall(call_id="c1", name="lookup", input='{"word":"harbour"}')
ANSWERED: list[AgentEvent] = [
    STARTED,
    StepStarted(step=1),
    TextDelta(message_id="m1", delta="Looking it up."),
    UsageReported(usage=Usage(input_tokens=10, output_tokens=5)),
    ToolCalled(call=CALL),
    ToolResultReported(result=ToolResult(call_id="c1", name="lookup", kind="value", output=2)),
    RunFinished(stop_reason="end", output="Two hits."),
]


def describe(event: AguiEvent) -> str:
    """Render one event as a line of a run log, as an application might."""
    match event:
        case TextMessageContentEvent(delta=delta):
            return f"text {delta}"
        case ToolCallStartEvent(tool_call_name=name):
            return f"tool {name}"
        case RunFinishedEvent(outcome=RunFinishedOutcome(type="interrupt", interrupts=asks)):
            ids = [ask.id for ask in asks or ()]
            return f"waiting for {', '.join(ids)}"
        case RunFinishedEvent(outcome=RunFinishedOutcome(type=outcome)):
            return f"finished {outcome}"
        case RunErrorEvent(code=code):
            return f"failed {code}"
        case _:
            return event.TYPE


class ReadingAguiEventsAsTypedValuesTest(OfflineTestCase):
    """agui_events returns typed values that write as the wire form."""

    def test_typed_values(self) -> None:
        """given a run that streams text, calls a tool and answers, and a run that fails, when
        agui_events maps them, then each AG-UI event is a typed value an application can match
        on, interrupts included, and agui_event_to_json writes it in camelCase with absent fields
        left out
        """
        lugos: dict[str, JsonValue] = {"lugos": {"runId": "lugos-run-1"}}
        mapped = agui_events(events=ANSWERED, thread_id=THREAD, run_id=RUN)
        self.assertEqual(
            mapped,
            [
                RunStartedEvent(
                    thread_id=THREAD, run_id=RUN, protocol_version="1.0", metadata=lugos
                ),
                StepStartedEvent(step_name="step-1"),
                TextMessageStartEvent(message_id="m1", role="assistant"),
                TextMessageContentEvent(message_id="m1", delta="Looking it up."),
                TextMessageEndEvent(message_id="m1"),
                CustomEvent(
                    name="lugos.usage", value={"usage": {"inputTokens": 10, "outputTokens": 5}}
                ),
                ToolCallStartEvent(
                    tool_call_id="c1", tool_call_name="lookup", parent_message_id="m1"
                ),
                ToolCallArgsEvent(tool_call_id="c1", delta='{"word":"harbour"}'),
                ToolCallEndEvent(tool_call_id="c1"),
                ToolCallResultEvent(
                    message_id="c1-result", tool_call_id="c1", content="2", role="tool"
                ),
                StepFinishedEvent(step_name="step-1"),
                RunFinishedEvent(
                    thread_id=THREAD,
                    run_id=RUN,
                    outcome=RunFinishedOutcome(type="success"),
                    result="Two hits.",
                    usage=(TokenUsage(input_tokens=10, output_tokens=5),),
                    metadata={"lugos": {"stopReason": "end"}},
                ),
            ],
        )
        self.assertEqual(
            [describe(event) for event in mapped][2:8],
            [
                "TEXT_MESSAGE_START",
                "text Looking it up.",
                "TEXT_MESSAGE_END",
                "CUSTOM",
                "tool lookup",
                "TOOL_CALL_ARGS",
            ],
        )
        self.assertEqual(describe(mapped[-1]), "finished success")
        self.assertEqual(
            agui_event_to_json(mapped[0]),
            {
                "type": "RUN_STARTED",
                "threadId": "thread-1",
                "runId": "agui-run-1",
                "protocolVersion": "1.0",
                "metadata": {"lugos": {"runId": "lugos-run-1"}},
            },
        )
        ask = AguiInterrupt(id="request-1", reason="tool_approval", tool_call_id="c1")
        waiting = RunFinishedEvent(
            thread_id=THREAD,
            run_id=RUN,
            outcome=RunFinishedOutcome(type="interrupt", interrupts=(ask,)),
        )
        self.assertEqual(describe(waiting), "waiting for request-1")
        self.assertEqual(
            agui_event_to_json(waiting)["outcome"],
            {
                "type": "interrupt",
                "interrupts": [{"id": "request-1", "reason": "tool_approval", "toolCallId": "c1"}],
            },
        )
        failure = SerializableError(name="LugosError", message="secret", code="provider_error")
        ended = [STARTED, RunFailed(error=failure)]
        failed = agui_events(events=ended, thread_id=THREAD, run_id=RUN)
        self.assertEqual(
            failed[-1],
            RunErrorEvent(
                message="The run failed (provider_error).",
                code="provider_error",
                usage=(TokenUsage(input_tokens=0, output_tokens=0),),
            ),
        )
        self.assertEqual(describe(failed[-1]), "failed provider_error")
        self.assertEqual(
            agui_event_to_json(failed[-1]),
            {
                "type": "RUN_ERROR",
                "message": "The run failed (provider_error).",
                "code": "provider_error",
                "usage": [{"inputTokens": 0, "outputTokens": 0}],
            },
        )
