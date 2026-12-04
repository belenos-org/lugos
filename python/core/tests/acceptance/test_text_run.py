# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/text-run.test.ts
"""A text run."""

from lugos.core import (
    AgentEvent,
    Budget,
    RunFinished,
    RunStarted,
    StepStarted,
    SystemMessage,
    TextDelta,
    TextPart,
    Usage,
    UsageReported,
    UserMessage,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import ScriptedModel, SequentialIds, text_turn


class TextRunTest(OfflineAsyncTestCase):
    """A run whose model streams text."""

    async def test_events_and_result(self) -> None:
        """FR-C1: given an agent whose model streams text, when run is iterated, then events
        arrive as run.started, step.started, text.delta…, usage, run.finished { end } and
        result.output is the concatenated text
        """
        model = ScriptedModel([text_turn(["Hello", ", ", "world"], 12, 3)])
        agent = define_agent(
            name="greeter",
            instructions="Greet the user.",
            model=model,
            budget=Budget(max_steps=1),
            ids=SequentialIds(),
        )

        run = agent.run("Hi")
        events: list[AgentEvent] = [event async for event in run]

        self.assertEqual(
            events,
            [
                RunStarted(run_id="id-1", agent="greeter", model="test:scripted"),
                StepStarted(step=1),
                TextDelta(message_id="id-2", delta="Hello"),
                TextDelta(message_id="id-2", delta=", "),
                TextDelta(message_id="id-2", delta="world"),
                UsageReported(usage=Usage(input_tokens=12, output_tokens=3)),
                RunFinished(stop_reason="end", output="Hello, world"),
            ],
        )
        result = await run.result
        self.assertEqual(result.output, "Hello, world")
        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(result.usage, Usage(input_tokens=12, output_tokens=3))
        self.assertEqual(
            model.requests[0].messages,
            (
                SystemMessage(content="Greet the user."),
                UserMessage(content=(TextPart(text="Hi"),)),
            ),
        )
