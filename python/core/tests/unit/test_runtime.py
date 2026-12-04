# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The tracer's run handle, its default ids and the fold of a run's events."""

import uuid

from lugos.core import (
    UNSET,
    Budget,
    FinishPart,
    FinishReason,
    RunFinished,
    RunResult,
    RunStarted,
    StepStarted,
    TextDelta,
    TextDeltaPart,
    Usage,
    UsageReported,
    UserMessage,
    define_agent,
    result_from_events,
    result_to_json,
)
from lugos.testing import OfflineAsyncTestCase, OfflineTestCase

from ..support.scripted_model import ScriptedModel, SequentialIds, text_turn


class RunResultTest(OfflineTestCase):
    """A run's result is a fold of its events."""

    def test_fold(self) -> None:
        """Usage sums over the usage events; an absent output stays absent in the JSON form."""
        events = [
            StepStarted(step=1),
            UsageReported(usage=Usage(input_tokens=3, output_tokens=1, reasoning_tokens=1)),
            TextDelta(message_id="m", delta="x"),
            UsageReported(usage=Usage(input_tokens=2, output_tokens=2, estimated=True)),
            RunFinished(stop_reason="interrupted"),
        ]
        result = result_from_events(events)
        self.assertEqual(
            result,
            RunResult(
                usage=Usage(input_tokens=5, output_tokens=3, reasoning_tokens=1, estimated=True),
                stop_reason="interrupted",
            ),
        )
        self.assertIs(result.output, UNSET)
        self.assertEqual(
            result_to_json(result),
            {
                "usage": {
                    "inputTokens": 5,
                    "outputTokens": 3,
                    "reasoningTokens": 1,
                    "estimated": True,
                },
                "stopReason": "interrupted",
            },
        )
        self.assertEqual(
            result_to_json(RunResult()), {"usage": {"inputTokens": 0, "outputTokens": 0}}
        )
        self.assertEqual(repr(UNSET), "UNSET")


class RunHandleTest(OfflineAsyncTestCase):
    """A run's handle and the agent's defaults."""

    async def test_result_alone_runs_the_run(self) -> None:
        """Awaiting the result without iterating runs the whole run."""
        model = ScriptedModel([text_turn(["Hi"])])
        agent = define_agent(name="a", model=model, budget=Budget(max_steps=1), ids=SequentialIds())
        result = await agent.run("Hello").result
        self.assertEqual(result.output, "Hi")
        self.assertEqual(result.stop_reason, "end")
        # With no instructions, the request holds the user's message alone.
        self.assertEqual([type(message) for message in model.requests[0].messages], [UserMessage])

    async def test_random_ids_by_default(self) -> None:
        """Without `ids`, a run draws random version-4 UUIDs."""
        agent = define_agent(
            name="a", model=ScriptedModel([text_turn([])]), budget=Budget(max_steps=1)
        )
        events = [event async for event in agent.run("Hello")]
        started = events[0]
        assert isinstance(started, RunStarted)
        self.assertEqual(uuid.UUID(started.run_id).version, 4)

    async def test_unreported_usage_waits_for_its_estimate(self) -> None:
        """A reply whose usage is not reported is not charged by the tracer: its worst-case
        estimate comes with the runtime of T8a
        """
        unreported = ScriptedModel(
            [[TextDeltaPart(delta="x"), FinishPart(finish_reason=FinishReason(unified="stop"))]]
        )
        agent = define_agent(name="a", model=unreported, budget=Budget(max_steps=1))
        with self.assertRaises(NotImplementedError):
            await agent.run("Hello").result
