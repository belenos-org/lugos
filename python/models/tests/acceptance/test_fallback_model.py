# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/acceptance/fallback-model.test.ts
"""FR-RES13 and FR-RES14 (ADR 0015, section 7).

fallback_model switches ports only before the first part, never on abort, and by default only on
an error with `retryable` true.
"""

import asyncio
from collections.abc import AsyncIterator

from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    LugosConfigError,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    ProviderDataPart,
    ReportedUsage,
    RunFinished,
    RunStarted,
    TextDeltaPart,
    define_agent,
)
from lugos.models import fallback_model
from lugos.testing import OfflineAsyncTestCase

from ..support.ports import Counting, collect, parts, throwing


class ProviderError(Exception):
    """An error as a provider adapter raises it, with `retryable` and maybe a status."""

    def __init__(self, message: str, *, retryable: bool | None, status: int | None = None) -> None:
        """Keep the fields."""
        super().__init__(message)
        if retryable is not None:
            self.retryable = retryable
        self.status = status


RETRYABLE = ProviderError("overloaded", retryable=True)
PERMANENT = ProviderError("unauthorized", retryable=False, status=401)
RETRYABLE_PART = ErrorPart(error=RETRYABLE, request_sent=True)
PERMANENT_PART = ErrorPart(error=PERMANENT, request_sent=True)
FINISH = FinishPart(
    finish_reason=FinishReason(unified="stop"),
    usage=ReportedUsage(input_tokens=3, output_tokens=2),
)
ANSWER: tuple[ModelStreamPart, ...] = (TextDeltaPart(delta="from b"), FINISH)


class DecisionTableTest(OfflineAsyncTestCase):
    """FR-RES13: the fallback decision table."""

    async def test_row_1(self) -> None:
        """FR-RES13: given row 1, a throws a retryable error before any part, when fallbackModel
        streams with the default predicate, then it yields b’s parts, deep-equal to b alone, and
        calls a once and b once
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        a = Counting("a:x", throwing(RETRYABLE))
        b = Counting("b:y", parts(*ANSWER))
        alone = await collect(Counting("b:y", parts(*ANSWER)))
        self.assertEqual(await collect(fallback_model([a, b])), alone)
        self.assertEqual([a.calls, b.calls], [1, 1])

    async def test_row_2(self) -> None:
        """FR-RES13: given row 2, a yields a retryable error part first, when fallbackModel streams
        with the default predicate, then it yields b’s parts and not a’s error part, and calls a
        once and b once
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        a = Counting("a:x", parts(RETRYABLE_PART))
        b = Counting("b:y", parts(*ANSWER))
        self.assertEqual(await collect(fallback_model([a, b])), (list(ANSWER), None))
        self.assertEqual([a.calls, b.calls], [1, 1])

    async def test_row_3(self) -> None:
        """FR-RES13: given row 3, a yields a permanent error part first (a 401), when fallbackModel
        streams with the default predicate, then it yields a’s error part and nothing more, and
        never calls b
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        a = Counting("a:x", parts(PERMANENT_PART))
        b = Counting("b:y", parts(*ANSWER))
        self.assertEqual(await collect(fallback_model([a, b])), ([PERMANENT_PART], None))
        self.assertEqual([a.calls, b.calls], [1, 0])

    async def test_row_4(self) -> None:
        """FR-RES13: given row 4, a throws a plain Error with no retryable, when fallbackModel
        streams with the default predicate, then it rejects with that error and never calls b
        """
        plain = ProviderError("bad request", retryable=None)
        a = Counting("a:x", throwing(plain))
        b = Counting("b:y", parts(*ANSWER))
        _, error = await collect(fallback_model([a, b]))
        self.assertIs(error, plain)
        self.assertEqual([a.calls, b.calls], [1, 0])

    async def test_row_5(self) -> None:
        """FR-RES13: given row 5, a yields a text-delta then a retryable error part, when
        fallbackModel streams with the default predicate, then it yields both parts as a yielded
        them and never calls b
        """
        delta = TextDeltaPart(delta="Hel")
        a = Counting("a:x", parts(delta, RETRYABLE_PART))
        b = Counting("b:y", parts(*ANSWER))
        self.assertEqual(await collect(fallback_model([a, b])), ([delta, RETRYABLE_PART], None))
        self.assertEqual([a.calls, b.calls], [1, 0])

    async def test_row_6(self) -> None:
        """FR-RES13: given row 6, a yields provider-data then a retryable error part, when
        fallbackModel streams with the default predicate, then it yields both parts as a yielded
        them and never calls b
        """
        data = ProviderDataPart(source="a", data={"id": "r1"})
        a = Counting("a:x", parts(data, RETRYABLE_PART))
        b = Counting("b:y", parts(*ANSWER))
        self.assertEqual(await collect(fallback_model([a, b])), ([data, RETRYABLE_PART], None))
        self.assertEqual([a.calls, b.calls], [1, 0])

    async def test_row_7(self) -> None:
        """FR-RES13: given row 7, the signal is aborted while a waits, when fallbackModel streams
        with the default predicate, then it rejects with signal.reason, unwrapped, and never calls
        b
        """
        controller = AbortController()

        async def ignoring(
            _req: ModelRequest, _signal: AbortSignal
        ) -> AsyncIterator[ModelStreamPart]:
            controller.abort()
            # A port that does not honour its signal fails with its own error after the abort.
            raise RETRYABLE
            yield  # pragma: no cover - makes this an async generator

        a = Counting("a:x", ignoring)
        b = Counting("b:y", parts(*ANSWER))
        got, error = await collect(fallback_model([a, b]), signal=controller.signal)
        self.assertIs(error, controller.signal.reason)
        self.assertEqual(got, [])
        self.assertEqual([a.calls, b.calls], [1, 0])

    async def test_row_8(self) -> None:
        """FR-RES13: given row 8, a throws signal.reason after an abort and the reason has
        retryable: true, when fallbackModel streams with the default predicate, then it rejects
        with signal.reason and never calls b
        """
        controller = AbortController()
        reason = ProviderError("stopped", retryable=True)

        async def stopping(
            req: ModelRequest, signal: AbortSignal
        ) -> AsyncIterator[ModelStreamPart]:
            controller.abort(reason)
            async for part in parts(*ANSWER)(req, signal):
                yield part

        a = Counting("a:x", stopping)
        b = Counting("b:y", parts(*ANSWER))
        _, error = await collect(fallback_model([a, b]), signal=controller.signal)
        self.assertIs(error, reason)
        self.assertEqual([a.calls, b.calls], [1, 0])

    async def test_row_9(self) -> None:
        """FR-RES13: given row 9, a and then b yield a retryable error part first, when
        fallbackModel streams with the default predicate, then it yields b’s error part in b’s
        form and calls a once and b once
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        b_part = ErrorPart(error=RETRYABLE, request_sent=False)
        a = Counting("a:x", parts(RETRYABLE_PART))
        b = Counting("b:y", parts(b_part))
        got = await collect(fallback_model([a, b]))
        self.assertEqual(got, ([b_part], None))
        self.assertIs(got[0][0], b_part)
        self.assertEqual([a.calls, b.calls], [1, 1])

    async def test_row_10(self) -> None:
        """FR-RES13: given row 10, a yields a retryable error part first and b throws a retryable
        error, when fallbackModel streams with the default predicate, then it rejects with b’s
        error and calls a once and b once
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        b_error = ProviderError("b overloaded", retryable=True)
        a = Counting("a:x", parts(RETRYABLE_PART))
        b = Counting("b:y", throwing(b_error))
        got = await collect(fallback_model([a, b]))
        self.assertEqual(got[0], [])
        self.assertIs(got[1], b_error)
        self.assertEqual([a.calls, b.calls], [1, 1])

    async def test_row_11(self) -> None:
        """FR-RES13: given row 11, a yields a permanent error part first, when fallbackModel streams
        with the predicate () => true, then it yields b’s parts and calls a once and b once
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        a = Counting("a:x", parts(PERMANENT_PART))
        b = Counting("b:y", parts(*ANSWER))
        port = fallback_model([a, b], should_fall_back=lambda _error: True)
        self.assertEqual(await collect(port), (list(ANSWER), None))
        self.assertEqual([a.calls, b.calls], [1, 1])

    async def test_row_12(self) -> None:
        """FR-RES13: given row 12, a yields a retryable error part first, when fallbackModel
        streams with the predicate () => false, then it yields a’s error part and never calls b
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        a = Counting("a:x", parts(RETRYABLE_PART))
        b = Counting("b:y", parts(*ANSWER))
        port = fallback_model([a, b], should_fall_back=lambda _error: False)
        self.assertEqual(await collect(port), ([RETRYABLE_PART], None))
        self.assertEqual([a.calls, b.calls], [1, 0])

    async def test_row_13(self) -> None:
        """FR-RES13: given row 13, a yields a finish content-filter with no other part, when
        fallbackModel streams with the predicate () => true, then it yields a’s finish, since a
        finish is never a reason to fall back, and never calls b
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        refusal = FinishPart(finish_reason=FinishReason(unified="content-filter", raw="refusal"))
        a = Counting("a:x", parts(refusal))
        b = Counting("b:y", parts(*ANSWER))
        port = fallback_model([a, b], should_fall_back=lambda _error: True)
        self.assertEqual(await collect(port), ([refusal], None))
        self.assertEqual([a.calls, b.calls], [1, 0])

    async def test_row_14(self) -> None:
        """FR-RES13: given row 14, a yields a retryable error part first and the signal is aborted
        inside onFallBack, when fallbackModel streams with the default predicate, then it rejects
        with signal.reason, unwrapped, and never calls b
        """
        controller = AbortController()
        a = Counting("a:x", parts(RETRYABLE_PART))
        b = Counting("b:y", parts(*ANSWER))
        port = fallback_model([a, b], on_fall_back=lambda _error, _port: controller.abort())
        got = await collect(port, signal=controller.signal)
        self.assertEqual(got[0], [])
        self.assertIs(got[1], controller.signal.reason)
        self.assertEqual([a.calls, b.calls], [1, 0])

    async def test_aborted_before(self) -> None:
        """FR-RES13: given a signal aborted before the model call and a that ignores it and yields
        a retryable error part first, when fallbackModel streams with the default predicate, then
        it rejects with signal.reason, unwrapped, and never calls b
        """
        controller = AbortController()
        controller.abort(RuntimeError("user left"))

        async def ignoring(
            _req: ModelRequest, _signal: AbortSignal
        ) -> AsyncIterator[ModelStreamPart]:
            yield RETRYABLE_PART

        a = Counting("a:x", ignoring)
        b = Counting("b:y", parts(*ANSWER))
        got = await collect(fallback_model([a, b]), signal=controller.signal)
        self.assertEqual(got[0], [])
        self.assertIs(got[1], controller.signal.reason)
        self.assertEqual([a.calls, b.calls], [1, 0])

    async def test_row_15(self) -> None:
        """FR-RES13: given row 15, a completes with zero parts, when fallbackModel streams with the
        default predicate, then the empty stream passes through unchanged, b is never called, and
        an agent reports the missing finish
        """
        a = Counting("a:x", parts())
        b = Counting("b:y", parts(*ANSWER))
        self.assertEqual(await collect(fallback_model([a, b])), ([], None))
        self.assertEqual([a.calls, b.calls], [1, 0])

        agent = define_agent(name="empty", model=fallback_model([a, b]), budget=Budget(max_steps=1))
        result = await agent.run("Hi").result
        self.assertEqual(result.error and result.error.code, "model_incomplete")
        self.assertEqual([a.calls, b.calls], [2, 0])


class ConstructionTest(OfflineAsyncTestCase):
    """FR-RES14: construction, id, onFallBack and concurrent streams."""

    def test_empty(self) -> None:
        """FR-RES14: given an empty list, when fallbackModel is built, then it throws
        LugosConfigError
        """
        with self.assertRaises(LugosConfigError):
            fallback_model([])

    async def test_id(self) -> None:
        """FR-RES14: given two ports a:x and b:y, when fallbackModel is built and an agent runs on
        it, then its id is a:x and run.started.model is a:x
        """
        a = Counting("a:x", parts(RETRYABLE_PART))
        b = Counting("b:y", parts(*ANSWER))
        model = fallback_model([a, b])
        self.assertEqual(model.id, "a:x")
        agent = define_agent(name="support", model=model, budget=Budget(max_steps=1))
        events: list[AgentEvent] = [event async for event in agent.run("Hi")]
        started = [event for event in events if isinstance(event, RunStarted)]
        self.assertEqual([event.model for event in started], ["a:x"])
        last = events[-1]
        self.assertIsInstance(last, RunFinished)
        self.assertEqual(isinstance(last, RunFinished) and last.stop_reason, "end")

    async def test_on_fall_back(self) -> None:
        """FR-RES14: given three ports and an onFallBack, when the first two fail, then onFallBack
        receives the error and the failing port once per switch
        """
        a = Counting("a:x", throwing(RETRYABLE))
        b = Counting("b:y", parts(RETRYABLE_PART))
        c = Counting("c:z", parts(*ANSWER))
        switches: list[tuple[object, ModelPort]] = []
        port = fallback_model(
            [a, b, c], on_fall_back=lambda error, failed: switches.append((error, failed))
        )
        self.assertEqual((await collect(port))[0], list(ANSWER))
        self.assertEqual(switches, [(RETRYABLE, a), (RETRYABLE, b)])
        self.assertIs(switches[0][1], a)
        self.assertIs(switches[1][1], b)

    async def test_concurrent(self) -> None:
        """FR-RES14: given two concurrent streams through one fallbackModel whose first port fails
        only on its first model call, when both stream, then they decide apart: one falls back and
        one does not
        """
        held = asyncio.Event()
        calls = 0

        async def first_fails(
            _req: ModelRequest, _signal: AbortSignal
        ) -> AsyncIterator[ModelStreamPart]:
            nonlocal calls
            calls += 1
            call = calls
            await held.wait()
            if call == 1:
                yield RETRYABLE_PART
            else:
                yield TextDeltaPart(delta="from a")
                yield FINISH

        a = Counting("a:x", first_fails)
        b = Counting("b:y", parts(*ANSWER))
        switches: list[ModelPort] = []
        port = fallback_model([a, b], on_fall_back=lambda _error, failed: switches.append(failed))
        first = asyncio.ensure_future(collect(port))
        second = asyncio.ensure_future(collect(port))
        await asyncio.sleep(0)
        held.set()
        one, two = await asyncio.gather(first, second)
        self.assertEqual(one[0][0], TextDeltaPart(delta="from b"))
        self.assertEqual(two[0][0], TextDeltaPart(delta="from a"))
        self.assertEqual([a.calls, b.calls], [2, 1])
        self.assertEqual(switches, [a])
