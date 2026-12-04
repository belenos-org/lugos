# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/keep-provider-data-between-model-calls.test.ts
"""Keep provider data between model calls.

Task: write a model adapter for a provider that returns state the next model call must send
back unchanged (thinking blocks and their signatures, encrypted reasoning items). The adapter
streams it as a provider-data part; the core keeps it first in the assistant message, sends it
back in the history, and never puts it in an event.
Guide: packages/core/README.md, API surface, `ProviderDataPart`.
"""

import json
import math
from collections.abc import AsyncIterator, Sequence

from lugos.core import (
    AbortSignal,
    AgentEvent,
    AssistantMessage,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    ProviderDataPart,
    ReportedUsage,
    RunFailed,
    RunFinished,
    TextDelta,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    UsageReported,
    define_agent,
    event_to_json,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A model port that answers each model call with the next scripted turn."""

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the turns and record every request."""
        self.id = "acme:thinking"
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the parts of the next turn."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


# `source` names the wire format and provider; an adapter sends back only its own parts.
thinking = ProviderDataPart(source="messages/acme", data={"signature": "sig-1"})
reasoning = ProviderDataPart(source="messages/acme", data={"encrypted": "enc-2"})

lookup = Tool[JsonValue](
    name="lookup",
    description="Look a word up.",
    input_schema={"type": "object"},
    effect="read",
    execute=lambda input, ctx: "a small domestic feline",
)


class KeepProviderDataBetweenModelCallsTest(OfflineAsyncTestCase):
    """Keep provider data between model calls."""

    async def test_provider_data_first_in_history(self) -> None:
        """given a reply that starts its text with provider data, when the next model call is made,
        then its history holds the provider data first in the assistant message, in arrival order,
        and no event holds it
        """
        model = ScriptedModel(
            [
                [
                    TextDeltaPart(delta="Let me check."),
                    thinking,
                    ToolCall(call_id="c1", name="lookup", input='{"word":"cat"}'),
                    reasoning,
                    FinishPart(
                        finish_reason=FinishReason(unified="tool-calls"),
                        usage=ReportedUsage(input_tokens=10, output_tokens=5),
                    ),
                ],
                [
                    TextDeltaPart(delta="A cat is a small feline."),
                    FinishPart(
                        finish_reason=FinishReason(unified="stop"),
                        usage=ReportedUsage(input_tokens=10, output_tokens=5),
                    ),
                ],
            ]
        )
        agent = define_agent(
            name="dictionary", model=model, tools=[lookup], budget=Budget(max_steps=2)
        )

        events: list[AgentEvent] = [event async for event in agent.run("What is a cat?")]

        reply = AssistantMessage(
            content=(
                thinking,
                reasoning,
                TextPart(text="Let me check."),
                ToolCall(call_id="c1", name="lookup", input='{"word":"cat"}'),
            )
        )
        self.assertEqual(model.requests[1].messages[1], reply)
        written = json.dumps([event_to_json(event) for event in events])
        self.assertNotIn("sig-1", written)
        self.assertNotIn("enc-2", written)
        last = events[-1]
        assert isinstance(last, RunFinished)
        self.assertEqual(last.stop_reason, "end")

    async def test_provider_data_that_is_not_json(self) -> None:
        """given provider data that is not JSON (a buggy adapter), when it arrives, then the model
        call is charged, the run ends with run.error provider_data_invalid and no later part is read
        into the reply
        """
        model = ScriptedModel(
            [
                [
                    # NaN has no JSON form.
                    ProviderDataPart(source="messages/acme", data={"budget": math.nan}),
                    TextDeltaPart(delta="A cat is"),
                    FinishPart(
                        finish_reason=FinishReason(unified="stop"),
                        usage=ReportedUsage(input_tokens=10, output_tokens=5),
                    ),
                ]
            ]
        )
        agent = define_agent(name="dictionary", model=model, budget=Budget(max_steps=1))

        events: list[AgentEvent] = [event async for event in agent.run("What is a cat?")]

        charged, failed = events[-2:]
        assert isinstance(charged, UsageReported)
        self.assertTrue(charged.usage.estimated)
        assert isinstance(failed, RunFailed)
        self.assertEqual(failed.error.code, "provider_data_invalid")
        self.assertFalse(any(isinstance(event, TextDelta) for event in events))
