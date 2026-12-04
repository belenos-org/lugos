# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/cancel-a-model-call.test.ts
"""Cancel a model call.

User task: stop a model call when the user leaves or a deadline passes. The signal ends the model
call at once, whether it is streaming, waiting before a retry, or not yet sent: iteration raises
`signal.reason`, unwrapped, and an abort is never retried. Through an agent, the run's signal ends
the run with stop reason `aborted`. Reference: the package README, "Behaviour of
chat(modelId).stream(request)".
"""

import asyncio

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    FinishPart,
    ModelPort,
    ModelStreamPart,
    TextDeltaPart,
    define_agent,
)
from lugos.provider_http import http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.chat import DONE, Answer, Endpoint, choice, event, failure, question, scripted

BASE_URL = "https://inference.example.com/v1"
REPLY = Answer(
    body=event(choice({"content": "Hello"}))
    + event(choice({"content": ", world"}))
    + event(choice({"content": "."}))
    + DONE
)
BUSY_30 = failure(503, "busy", {"retry-after": "30"})


def over(endpoint: Endpoint) -> ModelPort:
    """Return a chat model over `endpoint`, with the default sleep."""
    return http_provider(base_url=BASE_URL, transport=endpoint).chat("m")


async def drain(model: ModelPort, signal: AbortSignal) -> list[ModelStreamPart]:
    """Return every part of one model call."""
    return [part async for part in model.stream(question("Say hello."), signal)]


class CancelAModelCallTest(OfflineAsyncTestCase):
    """Cancel a model call."""

    async def test_cancel(self) -> None:
        """given a model call streaming, not yet started, waiting before a retry with the default
        sleep, or run by an agent, when the signal aborts, then the model call rejects with the
        reason at once, sends and yields nothing more, and the agent run ends with stop reason
        aborted
        """
        # Mid-stream: the abort after the first text delta ends the iteration.
        streaming = AbortController()
        left = RuntimeError("the user left")
        parts: list[ModelStreamPart] = []
        with self.assertRaises(RuntimeError) as raised:
            async for part in over(scripted(REPLY)).stream(
                question("Say hello."), streaming.signal
            ):
                parts.append(part)
                streaming.abort(left)
        self.assertIs(raised.exception, left)
        self.assertEqual(parts, [TextDeltaPart(delta="Hello")])

        # Before it starts: a signal already aborted sends nothing.
        counting = scripted(REPLY)
        late = AbortController()
        too_late = RuntimeError("too late")
        late.abort(too_late)
        with self.assertRaises(RuntimeError) as raised:
            await drain(over(counting), late.signal)
        self.assertIs(raised.exception, too_late)
        self.assertEqual(len(counting.requests), 0)

        # During the wait before a retry: Retry-After 30 s is a real timer that only the abort cuts.
        busy_once = scripted(BUSY_30, REPLY)
        waiting = AbortController()
        deadline = RuntimeError("deadline passed")
        asyncio.get_running_loop().call_later(0, waiting.abort, deadline)
        with self.assertRaises(RuntimeError) as raised:
            await drain(over(busy_once), waiting.signal)
        self.assertIs(raised.exception, deadline)
        self.assertEqual(len(busy_once.requests), 1)

        # A wait that ends (Retry-After 0) retries and streams the reply.
        busy_briefly = scripted(failure(503, "busy", {"retry-after": "0"}), REPLY)
        retried = await drain(over(busy_briefly), AbortController().signal)
        self.assertEqual(len(busy_briefly.requests), 2)
        self.assertIsInstance(retried[-1], FinishPart)

        # Through an agent: the run's signal ends the run with stop reason aborted.
        agent = define_agent(
            name="assistant", model=over(scripted(BUSY_30)), budget=Budget(max_steps=2)
        )
        run = AbortController()
        asyncio.get_running_loop().call_later(0, run.abort)
        result = await agent.run("Say hello.", signal=run.signal).result
        self.assertEqual(result.stop_reason, "aborted")
