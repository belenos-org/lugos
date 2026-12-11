# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A traced agent goes on the AG-UI router as any agent does (review 2026-12-11, quality-py-01).
pyright strict checks the call below.
"""

import json

from lugos.ag_ui import AguiStart, AguiStartContext, agui_router
from lugos.core import (
    AbortController,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    JsonValue,
    ModelStreamPart,
    TextDeltaPart,
    define_agent,
)
from lugos.otel import traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.recording import RecordingTracer

ANSWER: list[ModelStreamPart] = [
    TextDeltaPart(delta="Hi."),
    FinishPart(finish_reason=FinishReason(unified="stop")),
]


def _hello(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Hello")


class TracedOnTheRouterTest(OfflineAsyncTestCase):
    """A traced agent goes on the AG-UI router."""

    async def test_router(self) -> None:
        """given a traced agent on agui_router, when a run is posted to its route, then the stream
        ends with RUN_FINISHED and the run's spans all end
        """
        tracer = RecordingTracer()
        greeter = define_agent(
            name="greeter", model=fake_model([ANSWER]), budget=Budget(max_steps=2)
        )
        router = agui_router(agents={"greeter": traced_agent(greeter, tracer=tracer)}, start=_hello)
        body: dict[str, JsonValue] = {"threadId": "thread-1", "runId": "run-1", "messages": []}

        response = await router(
            HttpRequest(
                url="http://localhost/agents/greeter/runs",
                method="POST",
                headers={"content-type": "application/json"},
                body=json.dumps(body).encode(),
            ),
            AbortController().signal,
        )
        text = b"".join([chunk async for chunk in response.body]).decode()

        last = json.loads(text.strip().split("\n\n")[-1][len("data: ") :])
        self.assertEqual(last["type"], "RUN_FINISHED")
        self.assertEqual(
            [span.name for span in tracer.spans], ["invoke_agent greeter", "chat model"]
        )
        self.assertEqual(len(tracer.ended), len(tracer.spans))
