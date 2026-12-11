# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/unit/clock-steps-back.test.ts
"""A clock that steps back gives durations of 0, never negative ones (`lugos-9tm.2`).

The default clock reads the wall clock, which may step back (an NTP correction). The span and
metric folds clamp each duration they compute to 0 rather than record a negative value; the
test folds a run's events through the domain's `spans` and `metric_fold`, as `test_fold.py`
does, each event observed 100 ms before the one before it.
"""

from lugos.core import (
    AgentEvent,
    RunFinished,
    RunStarted,
    StepStarted,
    TextDelta,
    ToolCall,
    ToolCalled,
    ToolResult,
    ToolResultReported,
    Usage,
    UsageReported,
)
from lugos.otel._domain.metrics import metric_fold
from lugos.otel._domain.spans import SetOp, SpanOp, spans, trace_state
from lugos.testing import OfflineTestCase

EVENTS: list[AgentEvent] = [
    RunStarted(run_id="run-1", agent="reader", model="p:m"),
    StepStarted(step=1),
    TextDelta(message_id="m1", delta="a"),
    TextDelta(message_id="m1", delta="b"),
    UsageReported(usage=Usage(input_tokens=10, output_tokens=5)),
    ToolCalled(call=ToolCall(call_id="c1", name="lookup", input="{}")),
    ToolResultReported(
        result=ToolResult(call_id="c1", name="lookup", kind="value", output={"ok": True})
    ),
    StepStarted(step=2),
    UsageReported(usage=Usage(input_tokens=10, output_tokens=5)),
    RunFinished(stop_reason="end", output="done"),
]
DURATIONS = (
    "gen_ai.client.inference.duration",
    "gen_ai.client.inference.time_to_first_chunk",
    "gen_ai.client.inference.time_per_output_chunk",
    "gen_ai.invoke_agent.duration",
    "gen_ai.execute_tool.duration",
)


class ClockStepsBackTest(OfflineTestCase):
    """The folds clamp each duration to 0 under a clock that steps back."""

    def test_a_clock_that_steps_back_gives_durations_of_0(self) -> None:
        """given a clock that steps back 100 ms at each event, when the span and metric folds
        fold a run with chunks, a tool call and two model calls, then every duration they compute
        is 0
        """
        state = trace_state(content="none")
        fold = metric_fold()
        ops: list[SpanOp] = []
        recorded: dict[str, list[float]] = {}
        for index, event in enumerate(EVENTS):
            now = 10_000 - 100 * index
            state, step = spans(state, event, now)
            ops += step
            for measurement in fold(event, now):
                if measurement.name in DURATIONS:
                    recorded.setdefault(measurement.name, []).append(measurement.value)
        self.assertEqual(sorted(recorded), sorted(DURATIONS))
        for name, values in recorded.items():
            self.assertEqual(values, [0] * len(values), name)
        first = [op.attributes for op in ops if isinstance(op, SetOp)]
        self.assertEqual(first, [{"gen_ai.response.time_to_first_chunk": 0}])
