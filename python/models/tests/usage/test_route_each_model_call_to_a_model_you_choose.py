# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/usage/route-each-model-call-to-a-model-you-choose.test.ts
"""Task: send each model call to the model your own policy chooses.

For example a small model for short requests and a large one for long ones.
"""

from lugos.core import (
    UNSET,
    Budget,
    FinishPart,
    FinishReason,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    TextDeltaPart,
    define_agent,
    request_byte_length,
)
from lugos.models import routed_model
from lugos.testing import OfflineAsyncTestCase, fake_model


def reply(text: str) -> list[ModelStreamPart]:
    """Return a text reply."""
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


class RouteEachModelCallTest(OfflineAsyncTestCase):
    """route each model call to a model you choose"""

    async def test_by_size(self) -> None:
        """given a choose that picks a model by the size of the request, when two runs ask a short
        and a long question, then each model call goes to the chosen model and the run reports the
        router id
        """
        small = fake_model([reply("Short answer.")], id="host:small")
        large = fake_model([reply("Long answer.")], id="host:large")

        # The policy is the application's: here, requests above 2,000 bytes go to the large model.
        def choose(request: ModelRequest) -> ModelPort:
            return large if request_byte_length(request) > 2000 else small

        model = routed_model(choose, id="router:support")
        agent = define_agent(name="support", model=model, budget=Budget(max_steps=1))

        short = await agent.run("Hi").result
        long = await agent.run(f"Summarise: {'lorem ipsum ' * 300}").result

        self.assertEqual(short.output, "Short answer.")
        self.assertEqual(long.output, "Long answer.")
        self.assertEqual(len(small.requests), 1)
        self.assertEqual(len(large.requests), 1)
        self.assertEqual(model.id, "router:support")

    async def test_no_model_fits(self) -> None:
        """given a choose that throws because no model fits, when the agent runs, then no model is
        called and the run ends with that error
        """
        small = fake_model([reply("Short answer.")], id="host:small")

        def choose(_request: ModelRequest) -> ModelPort:
            raise LookupError("no model for this tenant")

        model = routed_model(choose, id="router:support")
        result = (
            await define_agent(name="support", model=model, budget=Budget(max_steps=1))
            .run("Hi")
            .result
        )

        self.assertIs(result.output, UNSET)
        self.assertEqual(result.error and result.error.message, "no model for this tenant")
        self.assertEqual(small.requests, ())
