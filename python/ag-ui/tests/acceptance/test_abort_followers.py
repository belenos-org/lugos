# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The AG-UI handler leaves no follower on a server's long-lived signal once its runs end (review
2026-12-11, SDK-02).
"""

import gc
import json

from lugos.ag_ui import AguiStart, AguiStartContext, agui_handler
from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    JsonValue,
    ModelStreamPart,
    TextDeltaPart,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

RUNS = 1_000
TURN: list[ModelStreamPart] = [
    TextDeltaPart(delta="Hi."),
    FinishPart(finish_reason=FinishReason(unified="stop")),
]


def followers(signal: AbortSignal) -> int:
    """Count the combined signals `signal` still holds."""
    gc.collect()
    return len(vars(signal)["_followers"])


def _hello(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Hello")


def posted(run: int) -> HttpRequest:
    """Return the POST of a new run."""
    body: dict[str, JsonValue] = {"threadId": "thread-1", "runId": f"run-{run}", "messages": []}
    return HttpRequest(
        url="http://localhost/agents/greeter/runs",
        method="POST",
        headers={"content-type": "application/json"},
        body=json.dumps(body).encode(),
    )


class AbortFollowersTest(OfflineAsyncTestCase):
    """The AG-UI handler leaves no follower on a long-lived signal."""

    async def test_runs(self) -> None:
        """given one long-lived signal passed with 1,000 requests to the handler, when their runs
        end, then it holds 0 followers
        """
        shutdown = AbortController()
        agent = define_agent(
            name="greeter", model=fake_model([TURN] * RUNS), budget=Budget(max_steps=2)
        )
        serve = agui_handler(agent=agent, start=_hello)

        for run in range(RUNS):
            response = await serve(posted(run), shutdown.signal)
            text = b"".join([chunk async for chunk in response.body]).decode()
            self.assertIn("RUN_FINISHED", text)

        self.assertEqual(followers(shutdown.signal), 0)
