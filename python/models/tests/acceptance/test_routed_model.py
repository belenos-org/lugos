# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/acceptance/routed-model.test.ts
"""FR-RES15 (ADR 0015, section 7).

routed_model hands each model call to the port the caller's `choose` returns, under the caller's
id. The signal is an argument of `stream` in Python, not a field of the request: the chosen port
receives the same signal.
"""

from collections.abc import AsyncIterator

from lugos.core import (
    AbortController,
    AbortSignal,
    FinishPart,
    FinishReason,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    TextDeltaPart,
    ToolCall,
    ToolSpec,
)
from lugos.models import routed_model
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.ports import request

LOOKUP = ToolSpec(name="lookup", description="Look up an order.", input_schema={"type": "object"})


class RoutedModelTest(OfflineAsyncTestCase):
    """FR-RES15: routedModel."""

    async def test_routes(self) -> None:
        """FR-RES15: given routedModel(choose, { id: router:default }) with a choose that picks by
        request.tools.length, when two model calls stream, then choose receives each request,
        signal included, the chosen port’s parts are yielded unchanged, and id is router:default
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        small_reply: list[ModelStreamPart] = [
            TextDeltaPart(delta="small"),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ]
        large_reply: list[ModelStreamPart] = [
            ToolCall(call_id="c1", name="lookup", input="{}"),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ]
        small = fake_model([small_reply], id="small:model")
        large = fake_model([large_reply], id="large:model")
        seen: list[ModelRequest] = []
        signals: list[AbortSignal] = []

        def choose(req: ModelRequest) -> ModelPort:
            seen.append(req)
            return small if not req.tools else large

        router = routed_model(choose, id="router:default")
        self.assertEqual(router.id, "router:default")

        class Spy:
            """Records the signal each chosen port receives."""

            def __init__(self, inner: ModelPort) -> None:
                self.id = inner.id
                self.inner = inner

            def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                signals.append(signal)
                return self.inner.stream(request, signal)

        spied = routed_model(lambda req: Spy(choose(req)), id="router:default")
        first, second = request(), request(tools=[LOOKUP])
        first_signal, second_signal = AbortController().signal, AbortController().signal
        first_parts = [part async for part in spied.stream(first, first_signal)]
        second_parts = [part async for part in spied.stream(second, second_signal)]

        self.assertEqual(len(seen), 2)
        self.assertIs(seen[0], first)
        self.assertIs(seen[1], second)
        self.assertEqual(signals, [first_signal, second_signal])
        self.assertIs(signals[1], second_signal)
        self.assertEqual(first_parts, small_reply)
        self.assertIs(first_parts[0], small_reply[0])
        self.assertEqual(second_parts, large_reply)
        self.assertEqual(small.requests, (first,))
        self.assertEqual(large.requests, (second,))

    async def test_choose_throws(self) -> None:
        """FR-RES15: given a choose that throws, when a model call streams, then the stream rejects
        with its error and no port is called
        """
        failure = RuntimeError("no route")
        port = fake_model([[FinishPart(finish_reason=FinishReason(unified="stop"))]])

        def choose(_req: ModelRequest) -> ModelPort:
            raise failure

        router = routed_model(choose, id="router:default")
        with self.assertRaises(RuntimeError) as raised:
            async for _ in router.stream(request(), AbortController().signal):
                pass
        self.assertIs(raised.exception, failure)
        self.assertEqual(port.requests, ())
