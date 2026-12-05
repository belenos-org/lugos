# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/usage/record-prompt-and-token-details.test.ts
"""Task: see which prompt version answered, and how many tokens came from the provider's cache.

This page traces a run with the prompt's name and version, and a model that reports cached and
reasoning tokens. It shows which spans carry them, that a zero count is not recorded, and that
the agent span keeps only the run's two totals.
"""

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    ReportedUsage,
    TextDeltaPart,
    define_agent,
)
from lugos.otel import Prompt, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.recording import RecordingTracer


class RecordPromptAndTokenDetailsTest(OfflineAsyncTestCase):
    """Record the prompt and token details."""

    async def test_details(self) -> None:
        """given a traced agent with the prompt it runs and a model that reports cached and
        reasoning tokens, when a run is traced, then each chat span names the prompt and carries
        the non-zero detail counts, and the agent span only the totals
        """
        tracer = RecordingTracer()
        agent = define_agent(
            name="triage",
            model=fake_model(
                [
                    [
                        TextDeltaPart(delta="Billing."),
                        FinishPart(
                            finish_reason=FinishReason(unified="stop"),
                            # As a provider adapter reports them: each detail is part of a total.
                            usage=ReportedUsage(
                                input_tokens=1200,
                                output_tokens=40,
                                cached_input_tokens=1024,
                                cache_write_input_tokens=0,
                                reasoning_tokens=32,
                            ),
                        ),
                    ]
                ],
                id="local:small-model",
            ),
            budget=Budget(max_steps=2),
        )
        # The name and version of the system prompt this agent was built with. Only these two
        # are recorded: never the prompt's text.
        prompt = Prompt(name="triage", version="7")
        traced = traced_agent(agent, tracer=tracer, prompt=prompt)
        await traced.run("My invoice is wrong.").result

        chat = tracer.one("chat small-model").attributes
        run = tracer.one("invoke_agent triage").attributes
        expected = {
            "gen_ai.prompt.name": "triage",
            "gen_ai.prompt.version": "7",
            "gen_ai.usage.input_tokens": 1200,
            "gen_ai.usage.output_tokens": 40,
            "gen_ai.usage.cache_read.input_tokens": 1024,
            "gen_ai.usage.reasoning.output_tokens": 32,
        }
        self.assertEqual({key: chat.get(key) for key in expected}, expected)
        # A zero count is not recorded, as the conventions recommend.
        self.assertNotIn("gen_ai.usage.cache_write.input_tokens", chat)
        # The prompt is the model call's: the agent span has neither it nor the detail counts.
        self.assertNotIn("gen_ai.prompt.name", run)
        self.assertNotIn("gen_ai.usage.cache_read.input_tokens", run)
        self.assertEqual(run["gen_ai.usage.input_tokens"], 1200)
