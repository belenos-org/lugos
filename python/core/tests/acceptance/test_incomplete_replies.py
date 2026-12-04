# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/incomplete-replies.test.ts
"""Incomplete model replies (regression lugos-d9z)."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from lugos.core import (
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    ReportedUsage,
    RunFailed,
    RunFinished,
    RunResult,
    SerializableError,
    TextDeltaPart,
    ToolCall,
    ToolCalled,
    ToolContext,
    Usage,
    UsageReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    tool,
)

Unified = Literal["stop", "length", "content-filter", "tool-calls", "error", "interrupted", "other"]


@dataclass
class Reply:
    """A run of one reply: its events, the inputs its tool ran with, and its result."""

    events: list[AgentEvent]
    executed: list[object]
    result: RunResult


async def run_reply(parts: Sequence[ModelStreamPart]) -> Reply:
    """Run one reply made of `parts` with a `lookup` tool."""
    executed: list[object] = []

    def execute(input: object, _ctx: ToolContext) -> JsonValue:
        executed.append(input)
        return "found"

    agent = define_agent(
        name="cut",
        model=ScriptedModel([parts]),
        tools=[tool("lookup", execute)],
        budget=Budget(max_steps=3),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    run = agent.run("go")
    events = await collect(run)
    return Reply(events, executed, await run.result)


def finish(unified: Unified) -> ModelStreamPart:
    """Return a finish part with the given reason and 7 input, 3 output tokens."""
    return FinishPart(
        finish_reason=FinishReason(unified=unified),
        usage=ReportedUsage(input_tokens=7, output_tokens=3),
    )


def terminals(events: Sequence[AgentEvent]) -> list[AgentEvent]:
    """Return the terminal events."""
    return [event for event in events if isinstance(event, (RunFinished, RunFailed))]


class IncompleteRepliesTest(OfflineAsyncTestCase):
    """Incomplete model replies (regression lugos-d9z)."""

    async def test_incomplete_finish_reason(self) -> None:
        """given a reply whose finish reason is ${reason}, when the stream ends, then the run ends
        with run.error model_incomplete naming the reason, the reply is charged and its tool call
        does not run
        """
        reasons: tuple[Unified, ...] = ("length", "content-filter", "error", "interrupted")
        for reason in reasons:
            with self.subTest(reason=reason):
                reply = await run_reply(
                    [
                        TextDeltaPart(delta="Partial"),
                        ToolCall(call_id="c1", name="lookup", input="{}"),
                        finish(reason),
                    ]
                )

                self.assertEqual(
                    terminals(reply.events),
                    [
                        RunFailed(
                            error=SerializableError(
                                name="LugosError",
                                code="model_incomplete",
                                message=(
                                    f"the model reply is incomplete (finish reason: {reason})"
                                ),
                            )
                        )
                    ],
                )
                self.assertIn(
                    UsageReported(usage=Usage(input_tokens=7, output_tokens=3)), reply.events
                )
                self.assertFalse(any(isinstance(event, ToolCalled) for event in reply.events))
                self.assertEqual(reply.executed, [])
                self.assertIsNone(reply.result.stop_reason)
                self.assertEqual(reply.result.usage, Usage(input_tokens=7, output_tokens=3))

    async def test_no_finish_part(self) -> None:
        """given a stream that ends without a finish part, when it ends, then the run ends with
        run.error model_incomplete and the reply is charged at its worst case
        """
        reply = await run_reply(
            [TextDeltaPart(delta="Partial"), ToolCall(call_id="c1", name="lookup", input="{}")]
        )

        self.assertEqual(
            terminals(reply.events),
            [
                RunFailed(
                    error=SerializableError(
                        name="LugosError",
                        code="model_incomplete",
                        message="the model reply is incomplete (no finish part)",
                    )
                )
            ],
        )
        self.assertTrue(
            any(
                isinstance(event, UsageReported) and event.usage.estimated for event in reply.events
            )
        )
        self.assertEqual(reply.executed, [])

    async def test_complete_replies(self) -> None:
        """given replies that finish with stop, tool-calls or other, when they end, then the run
        proceeds as before
        """
        stop = await run_reply([TextDeltaPart(delta="Done"), finish("stop")])
        self.assertEqual((stop.result.stop_reason, stop.result.output), ("end", "Done"))
        other = await run_reply([TextDeltaPart(delta="Done"), finish("other")])
        self.assertEqual((other.result.stop_reason, other.result.output), ("end", "Done"))
