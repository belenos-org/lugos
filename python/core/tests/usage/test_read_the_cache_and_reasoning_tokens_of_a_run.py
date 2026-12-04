# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/read-the-cache-and-reasoning-tokens-of-a-run.test.ts
"""Read the cache and reasoning tokens of a run.

Task: read how many input tokens a provider served from its prompt cache, wrote to it, and how
many output tokens the model spent on reasoning, per model call and over a run, and sum usages
across runs with add_usage. The detail counts are subsets of the totals, absent (None) when the
provider does not report them; budgets read only the totals.
"""

from collections.abc import AsyncIterator, Sequence

from lugos.core import (
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    Usage,
    UsageReported,
    add_usage,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A model port whose model calls each play the next scripted turn."""

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the turns and record every request."""
        self.id = "test:scripted"
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the parts of the next scripted turn."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


def shipped(input: JsonValue, ctx: ToolContext) -> JsonValue:
    """Return the status of the order."""
    return {"status": "shipped"}


LOOKUP: Tool[JsonValue] = Tool(
    name="lookup",
    description="Look up an order.",
    input_schema={"type": "object"},
    effect="read",
    execute=shipped,
)


class ReadTheCacheAndReasoningTokensOfARunTest(OfflineAsyncTestCase):
    """Read the cache and reasoning tokens of a run."""

    async def test_details_per_model_call_and_over_a_run(self) -> None:
        """given a provider that reports cached, cache-write and reasoning tokens on one model
        call and none on the next, when the run ends, then each usage event carries what its
        model call reported, the run total sums the details it saw, and addUsage sums two runs
        """
        model = ScriptedModel(
            [
                [
                    ToolCall(call_id="c1", name="lookup", input="{}"),
                    FinishPart(
                        finish_reason=FinishReason(unified="tool-calls"),
                        usage=ReportedUsage(
                            input_tokens=1200,
                            output_tokens=40,
                            cached_input_tokens=1000,
                            cache_write_input_tokens=150,
                            reasoning_tokens=25,
                        ),
                    ),
                ],
                [
                    TextDeltaPart(delta="Your order has shipped."),
                    # This model call reports only the totals: its details are unknown, not zero.
                    FinishPart(
                        finish_reason=FinishReason(unified="stop"),
                        usage=ReportedUsage(input_tokens=1300, output_tokens=8),
                    ),
                ],
            ]
        )
        agent = define_agent(
            name="support", model=model, tools=[LOOKUP], budget=Budget(max_steps=3)
        )

        run = agent.run("Where is my order?")
        per_call: list[Usage] = []
        async for event in run:
            if isinstance(event, UsageReported):
                per_call.append(event.usage)
        result = await run.result

        self.assertEqual(
            per_call,
            [
                Usage(
                    input_tokens=1200,
                    output_tokens=40,
                    cached_input_tokens=1000,
                    cache_write_input_tokens=150,
                    reasoning_tokens=25,
                ),
                Usage(input_tokens=1300, output_tokens=8),
            ],
        )
        # A sum over model calls of which only some report a detail is a lower bound of that detail.
        self.assertEqual(
            result.usage,
            Usage(
                input_tokens=2500,
                output_tokens=48,
                cached_input_tokens=1000,
                cache_write_input_tokens=150,
                reasoning_tokens=25,
            ),
        )
        # The share of input served from the cache is the caller's to compute, as prices are.
        self.assertEqual((result.usage.cached_input_tokens or 0) / result.usage.input_tokens, 0.4)

        # Summing usages, for instance across a conversation's runs: a detail is kept when either
        # side has it, and the totals add up as usual.
        total = add_usage(
            result.usage, Usage(input_tokens=100, output_tokens=10, reasoning_tokens=5)
        )
        self.assertEqual(
            total,
            Usage(
                input_tokens=2600,
                output_tokens=58,
                cached_input_tokens=1000,
                cache_write_input_tokens=150,
                reasoning_tokens=30,
            ),
        )
        self.assertEqual(
            add_usage(
                Usage(input_tokens=1, output_tokens=2), Usage(input_tokens=3, output_tokens=4)
            ),
            Usage(input_tokens=4, output_tokens=6),
        )
