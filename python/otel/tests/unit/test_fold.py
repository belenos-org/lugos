# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/unit/fold.test.ts
"""FR-OT6 (ADR 0010, section 5): the pure fold `spans` of the domain.

The criterion names the fold, which is not public, so the test lives with the unit tests that
may import the domain, folding event sequences written out here; no tracer is involved.
"""

import copy
import json
import re
from dataclasses import asdict
from typing import Literal

from lugos.core import (
    AgentEvent,
    ApprovalRequest,
    DecisionMade,
    Deny,
    Interrupted,
    JsonValue,
    ObjectDelta,
    RunFailed,
    RunFinished,
    RunStarted,
    SerializableError,
    SerializedRunState,
    StepStarted,
    StopReason,
    TextDelta,
    ToolCall,
    ToolCalled,
    ToolResult,
    ToolResultReported,
    Usage,
    UsageReported,
)
from lugos.otel._domain.spans import EndOp, SpanOp, StartOp, TraceState, spans, trace_state
from lugos.testing import OfflineTestCase

from ..support.conventions import CONTENT_KEYS

STATE = SerializedRunState(
    run_id="run-1",
    agent="reader",
    messages=(),
    step=1,
    usage=Usage(input_tokens=0, output_tokens=0),
    pending_tool_calls=(),
    tool_results=(),
    approvals=(),
)
STARTED = RunStarted(run_id="run-1", agent="reader", model="p:m")
DELTA = TextDelta(message_id="m1", delta="secret text")


def step(n: int) -> AgentEvent:
    """Return a `step.started` event."""
    return StepStarted(step=n)


def usage(estimated: bool = False) -> AgentEvent:
    """Return a `usage` event."""
    return UsageReported(usage=Usage(input_tokens=10, output_tokens=5, estimated=estimated))


def call(call_id: str) -> AgentEvent:
    """Return a `tool.call` event."""
    return ToolCalled(call=ToolCall(call_id=call_id, name="lookup", input='{"q":"secret"}'))


def result(call_id: str, kind: Literal["value", "error", "denied"] = "value") -> AgentEvent:
    """Return a `tool.result` event."""
    output: JsonValue = (
        {"found": "secret"} if kind == "value" else {"code": "tool_failed", "message": "secret"}
    )
    return ToolResultReported(
        result=ToolResult(call_id=call_id, name="lookup", kind=kind, output=output)
    )


def finished(stop_reason: StopReason) -> AgentEvent:
    """Return a `run.finished` event, with an output when it ends with `end`."""
    if stop_reason == "end":
        return RunFinished(stop_reason=stop_reason, output="secret output")
    return RunFinished(stop_reason=stop_reason)


INTERRUPT = Interrupted(
    request=ApprovalRequest(
        request_id="req-1",
        reason="approval",
        call=ToolCall(call_id="c1", name="lookup", input="{}"),
    ),
    state=STATE,
)
ERROR = RunFailed(
    error=SerializableError(name="LugosError", message="secret", code="provider_error")
)

SEQUENCES: dict[str, list[AgentEvent]] = {
    "end": [
        STARTED,
        step(1),
        DELTA,
        usage(),
        call("c1"),
        result("c1"),
        step(2),
        DELTA,
        usage(),
        finished("end"),
    ],
    "max_steps": [
        STARTED,
        step(1),
        usage(),
        call("c1"),
        result("c1", "error"),
        finished("max_steps"),
    ],
    "budget": [STARTED, step(1), DELTA, usage(), finished("budget")],
    "denied": [
        STARTED,
        step(1),
        usage(),
        DecisionMade(hook="afterModel", decision=Deny(reason="no")),
        finished("denied"),
    ],
    "aborted": [STARTED, step(1), DELTA, usage(True), finished("aborted")],
    "interrupted": [STARTED, step(1), usage(), call("c1"), INTERRUPT, finished("interrupted")],
    "run.error": [STARTED, step(1), DELTA, ERROR],
    "parallel batch": [
        STARTED,
        step(1),
        usage(),
        call("a"),
        call("b"),
        call("c"),
        result("b", "denied"),
        result("c", "error"),
        result("a"),
        step(2),
        usage(),
        finished("end"),
    ],
    "resume": [
        STARTED,
        result("c1"),
        step(2),
        ObjectDelta(message_id="m2", partial={}),
        usage(),
        finished("end"),
    ],
    "recovery": [STARTED, usage(True), step(1), DELTA, usage(), finished("end")],
    "replayed run.started without model": [
        RunStarted(run_id="run-1", agent="reader"),
        INTERRUPT,
        finished("interrupted"),
    ],
}


def fold(
    events: list[AgentEvent], content: Literal["none", "span"]
) -> tuple[TraceState, list[SpanOp]]:
    """Fold `events` from a fresh state, reading time `1000 + index`; check each step is pure."""
    current = trace_state(content=content, input="secret input", conversation="conv-1")
    ops: list[SpanOp] = []
    for index, event in enumerate(events):
        before = copy.deepcopy(current)
        following, more = spans(current, event, 1000 + index)
        if current != before:
            raise AssertionError(f"folding {event} changed the state it was given")
        current = following
        ops += more
    return current, ops


def text_of(ops: list[SpanOp]) -> str:
    """Return the operations as JSON text."""
    return json.dumps([asdict(op) for op in ops])


class FoldTest(OfflineTestCase):
    """FR-OT6 the fold."""

    def test_fold(self) -> None:
        """FR-OT6: given the fold spans of the domain and event sequences listed in the test, each
        terminal outcome (end, max_steps, budget, denied, aborted, interrupted, run.error), a
        parallel tool batch, a resume, a recovery whose usage comes before any step and a
        replayed run.started without model, when it folds them, then every started span is ended
        exactly once, ops hold no content unless content is 'span', and the fold is pure
        """
        for label, events in SEQUENCES.items():
            for content in ("none", "span"):
                with self.subTest(sequence=label, content=content):
                    _, ops = fold(events, content)
                    starts = [op.key for op in ops if isinstance(op, StartOp)]
                    ends = [op.key for op in ops if isinstance(op, EndOp)]
                    self.assertGreater(len(starts), 0)
                    self.assertEqual(len(set(starts)), len(starts))
                    self.assertEqual(sorted(ends), sorted(starts))
                    closed: set[str] = set()
                    for op in ops:
                        self.assertNotIn(op.key, closed, f"{op} after its end")
                        if isinstance(op, EndOp):
                            closed.add(op.key)
                    text = text_of(ops)
                    if content == "none":
                        for key in CONTENT_KEYS:
                            self.assertNotIn(key, text)
                        self.assertNotIn("secret", text)
                    self.assertNotIn("gen_ai.system_instructions", text)
                    # Pure: the same input gives the same output.
                    self.assertEqual(fold(events, content), fold(events, content))

        # The recovered usage before any step makes no chat span but counts in the totals.
        _, recovery = fold(SEQUENCES["recovery"], "none")
        self.assertEqual(
            [op.key for op in recovery if isinstance(op, StartOp)], ["agent", "chat:1"]
        )
        agent_end = next(op for op in recovery if isinstance(op, EndOp) and op.key == "agent")
        self.assertEqual(agent_end.attributes["gen_ai.usage.input_tokens"], 20)
        self.assertEqual(agent_end.attributes["gen_ai.usage.output_tokens"], 10)
        # The replayed run.started without a model gives neither the provider nor the model.
        _, replayed = fold(SEQUENCES["replayed run.started without model"], "none")
        self.assertIsNone(re.search(r"gen_ai\.(provider\.name|request\.model)", text_of(replayed)))
