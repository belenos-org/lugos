# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/acceptance/cached-model.test.ts
"""FR-RES16 to FR-RES18 and FR-RES32 (ADR 0015, section 7).

cached_model stores only complete replies, replays them with zero usage, and degrades to the port
when its cache fails.
"""

import asyncio
import gc
import hashlib
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import replace
from datetime import date

from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    ModelRequest,
    ModelStreamPart,
    ProviderDataPart,
    ReportedUsage,
    RunFinished,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolSpec,
    Usage,
    UsageReported,
    UserMessage,
    define_agent,
)
from lugos.models import cached_model
from lugos.testing import OfflineAsyncTestCase

from ..support.ports import Behaviour, Counting, MemoryCache, Unhandled, collect, parts, settle
from ..support.ports import request as hi


def request(**fields: float | int) -> ModelRequest:
    """Return the reference's request: Hi at temperature 0, or the given limits."""
    return hi(
        temperature=float(fields.get("temperature", 0)),
        max_output_tokens=int(fields["max_output_tokens"])
        if "max_output_tokens" in fields
        else None,
    )


def stop(input_tokens: int = 5, output_tokens: int = 3) -> FinishPart:
    """Return a finish with unified stop and the given usage."""
    return FinishPart(
        finish_reason=FinishReason(unified="stop"),
        usage=ReportedUsage(input_tokens=input_tokens, output_tokens=output_tokens),
    )


REPLY: tuple[ModelStreamPart, ...] = (
    ProviderDataPart(source="host/model", data={"thinking": "greet", "signature": "s"}),
    TextDeltaPart(delta="Hello"),
    stop(),
)


def not_json() -> ProviderDataPart:
    """Return provider data that is not JSON: a date, as a buggy adapter could yield."""
    return ProviderDataPart(
        source="host/model", data=json.loads("0", parse_int=lambda _: date(1970, 1, 1))
    )


class Failing:
    """A cache whose methods raise or never settle, as each test sets them."""

    def __init__(
        self,
        get: Callable[[], Awaitable[Sequence[ModelStreamPart] | None]],
        set: Callable[[], Awaitable[None]],
    ) -> None:
        """Keep the behaviours."""
        self._get = get
        self._set = set

    def get(self, key: str) -> Awaitable[Sequence[ModelStreamPart] | None]:
        """Answer with the get behaviour."""
        return self._get()

    def set(self, key: str, parts: Sequence[ModelStreamPart]) -> Awaitable[None]:
        """Answer with the set behaviour."""
        return self._set()


async def nothing() -> None:
    """Settle with nothing, as a get or a set."""


def rejecting(error: BaseException) -> Callable[[], Awaitable[None]]:
    """Return a get or set that rejects with `error`."""

    async def method() -> None:
        raise error

    return method


class ReplayTest(OfflineAsyncTestCase):
    """FR-RES16: cachedModel replays a stored reply."""

    async def test_replays(self) -> None:
        """FR-RES16: given cachedModel over a counting port and a memory cache, when two identical
        requests stream, then the port is called once, set once with its parts, and the second
        stream replays them with zero finish usage
        """
        port = Counting("host:model", parts(*REPLY))
        cache = MemoryCache()
        model = cached_model(port, cache)

        first, _ = await collect(model, request())
        await settle()
        second, _ = await collect(model, request())

        self.assertEqual(port.calls, 1)
        self.assertEqual(len(cache.writes), 1)
        self.assertEqual(list(cache.writes[0][1]), list(REPLY))
        self.assertEqual(first, list(REPLY))
        zero = FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=0, output_tokens=0),
        )
        self.assertEqual(second, [*REPLY[:-1], zero])
        self.assertEqual(model.id, "host:model")

    async def test_agent_hit(self) -> None:
        """FR-RES16: given an agent run whose model call is a hit, when the run ends, then its
        usage event is zero and not estimated
        """
        port = Counting("host:model", parts(TextDeltaPart(delta="Hello"), stop()))
        model = cached_model(port, MemoryCache())
        agent = define_agent(name="support", model=model, budget=Budget(max_steps=1))

        await agent.run("Hi").result
        await settle()
        events: list[AgentEvent] = [event async for event in agent.run("Hi")]

        self.assertEqual(port.calls, 1)
        usage = [event for event in events if isinstance(event, UsageReported)]
        self.assertEqual(usage, [UsageReported(usage=Usage(input_tokens=0, output_tokens=0))])
        self.assertEqual(events[-1], RunFinished(stop_reason="end", output="Hello"))


def finish(unified: str) -> Behaviour:
    """Return a reply cut by a finish of `unified`."""
    match unified:
        case "length" | "content-filter" | "other" | "error" | "interrupted" as reason:
            return parts(
                TextDeltaPart(delta="Hel"), FinishPart(finish_reason=FinishReason(unified=reason))
            )
        case _:
            raise AssertionError(unified)


async def aborted_mid_stream(
    _req: ModelRequest, signal: AbortSignal
) -> AsyncIterator[ModelStreamPart]:
    """Yield a delta, then check the signal before the finish."""
    yield TextDeltaPart(delta="Hel")
    signal.throw_if_aborted()
    yield stop()


async def throwing_after_delta(
    _req: ModelRequest, _signal: AbortSignal
) -> AsyncIterator[ModelStreamPart]:
    """Yield a delta, then raise."""
    yield TextDeltaPart(delta="Hel")
    raise ConnectionResetError("connection reset")


CASES: tuple[tuple[str, Behaviour, bool], ...] = (
    ("finish length", finish("length"), False),
    ("finish content-filter", finish("content-filter"), False),
    ("finish other", finish("other"), False),
    ("an error part", parts(TextDeltaPart(delta="Hel"), ErrorPart(error="x")), False),
    ("a throw", throwing_after_delta, False),
    ("an abort mid-stream", aborted_mid_stream, True),
    ("no finish", parts(TextDeltaPart(delta="Hel")), False),
    ("finish error", finish("error"), False),
    ("finish interrupted", finish("interrupted"), False),
    ("a stop reply with provider data that is not JSON", parts(not_json(), stop()), False),
)


class StoresTest(OfflineAsyncTestCase):
    """FR-RES17: what cachedModel stores, and its keys."""

    async def test_never_stored(self) -> None:
        """FR-RES17: given replies ending with finish length, content-filter, other, an error part,
        a throw, an abort mid-stream, no finish, finish error, finish interrupted, and a stop reply
        with non-JSON provider data, when each streams through cachedModel, then set is never
        called
        """
        self.assertEqual(len(CASES), 10)
        for name, behaviour, aborts in CASES:
            cache = MemoryCache()
            model = cached_model(Counting("host:model", behaviour), cache)
            controller = AbortController()
            try:
                async for part in model.stream(request(), controller.signal):
                    if aborts and isinstance(part, TextDeltaPart):
                        controller.abort()
            except Exception:
                pass  # a throw or an abort rejects the stream: only the writes matter
            await settle()
            self.assertEqual((name, cache.writes), (name, []))

    async def test_part_after_finish(self) -> None:
        """FR-RES17: given a port that breaks the protocol by yielding a part after its finish, when
        it streams through cachedModel, then every part is yielded and set is never called
        """
        cache = MemoryCache()
        late = TextDeltaPart(delta="late")
        model = cached_model(Counting("host:model", parts(*REPLY, late)), cache)
        self.assertEqual(await collect(model, request()), ([*REPLY, late], None))
        await settle()
        self.assertEqual(cache.writes, [])

    async def test_own_keys(self) -> None:
        """FR-RES17: given requests that differ only in temperature, in one message or in one tool,
        when each streams, then each gets its own default key
        """
        cache = MemoryCache()
        model = cached_model(Counting("host:model", parts(*REPLY)), cache)
        tool = ToolSpec(name="lookup", description="Look up an order.", input_schema={})
        variants = [
            request(),
            request(temperature=0.7),
            replace(request(), messages=(UserMessage(content=(TextPart(text="Hello"),)),)),
            replace(request(), tools=(tool,)),
        ]
        for variant in variants:
            await collect(model, variant)
        self.assertEqual(len(cache.reads), 4)
        self.assertEqual(len(set(cache.reads)), 4)

    async def test_default_key(self) -> None:
        """FR-RES17: given the default key, when a request streams, then the key is the SHA-256 hex
        digest of JSON.stringify([port.id, request without signal])
        """
        cache = MemoryCache()
        model = cached_model(Counting("host:large", parts(*REPLY)), cache)
        await collect(model, request(max_output_tokens=64))
        # The text the reference's JSON.stringify writes for this request, in its field order.
        text = (
            '["host:large",{"messages":[{"role":"user","content":[{"type":"text","text":"Hi"}]}],'
            '"tools":[],"toolChoice":"auto","responseFormat":{"type":"text"},'
            '"maxOutputTokens":64,"temperature":0}]'
        )
        self.assertEqual(cache.reads, [hashlib.sha256(text.encode()).hexdigest()])

    async def test_caller_key(self) -> None:
        """FR-RES17: given a caller key, when a request streams, then the key is used verbatim"""
        cache = MemoryCache()
        model = cached_model(
            Counting("host:model", parts(*REPLY)), cache, key=lambda _req: "tenant-a/hello"
        )
        await collect(model, request())
        await settle()
        self.assertEqual(cache.reads, ["tenant-a/hello"])
        self.assertEqual([key for key, _ in cache.writes], ["tenant-a/hello"])


class DegradesTest(OfflineAsyncTestCase):
    """FR-RES18: cachedModel aborts, and degrades when its cache fails."""

    async def test_hit_aborted(self) -> None:
        """FR-RES18: given a cache hit with a signal aborted before the model call, when it streams,
        then it rejects with signal.reason and yields no part
        """
        port = Counting("host:model", parts(*REPLY))
        model = cached_model(port, MemoryCache())
        await collect(model, request())
        await settle()

        controller = AbortController()
        controller.abort(RuntimeError("user left"))
        seen, error = await collect(model, request(), controller.signal)
        self.assertIs(error, controller.signal.reason)
        self.assertEqual(seen, [])
        self.assertEqual(port.calls, 1)

    async def test_get_rejects(self) -> None:
        """FR-RES18: given a cache whose get rejects, when a request streams, then it is a miss: the
        port streams and onError receives the error
        """
        failure = OSError("store down")
        errors: list[BaseException] = []
        port = Counting("host:model", parts(*REPLY))
        cache = Failing(rejecting(failure), nothing)
        model = cached_model(port, cache, on_error=errors.append)
        self.assertEqual(await collect(model, request()), (list(REPLY), None))
        self.assertEqual(port.calls, 1)
        self.assertEqual(errors, [failure])

    async def test_set_rejects(self) -> None:
        """FR-RES18: given a cache whose set rejects, when a request streams, then every part is
        delivered and onError receives the error
        """
        failure = OSError("store full")
        errors: list[BaseException] = []
        cache = Failing(nothing, rejecting(failure))
        model = cached_model(Counting("host:model", parts(*REPLY)), cache, on_error=errors.append)
        self.assertEqual(await collect(model, request()), (list(REPLY), None))
        await settle()
        self.assertEqual(errors, [failure])

    async def test_on_error_throws(self) -> None:
        """FR-RES18: given a cache whose set rejects and an onError that throws, when a request
        streams, then every part is delivered and no rejection is left unhandled
        """
        cache = Failing(nothing, rejecting(OSError("store full")))

        def reporter(_error: BaseException) -> None:
            raise RuntimeError("the reporter failed")

        model = cached_model(Counting("host:model", parts(*REPLY)), cache, on_error=reporter)
        unhandled = Unhandled()
        try:
            delivered, _ = await collect(model, request())
            await settle()
            gc.collect()
            await settle()
        finally:
            unhandled.close()
        self.assertEqual(delivered, list(REPLY))
        self.assertEqual(unhandled.reported, [])

    async def test_set_never_settles(self) -> None:
        """FR-RES18: given a cache whose set never settles, when a request streams, then every part,
        finish included, is yielded and the stream ends
        """
        started = 0

        def never() -> Awaitable[None]:
            nonlocal started
            started += 1
            return asyncio.get_running_loop().create_future()

        model = cached_model(Counting("host:model", parts(*REPLY)), Failing(nothing, never))
        self.assertEqual(await collect(model, request()), (list(REPLY), None))
        self.assertEqual(started, 1)

    async def test_invalid_entries(self) -> None:
        """FR-RES18: given stored entries with no finish, with two finish parts, with a finish
        length, with non-JSON provider data, and one that is not an array, when each is read, then
        each is a miss: the port streams and onError receives one error naming the key
        """
        entries: list[Sequence[ModelStreamPart]] = [
            [TextDeltaPart(delta="Hel")],
            [TextDeltaPart(delta="Hello"), stop(), stop()],
            [TextDeltaPart(delta="Hel"), FinishPart(finish_reason=FinishReason(unified="length"))],
            [not_json(), TextDeltaPart(delta="Hello"), stop()],
            json.loads('{"parts":"not an array"}'),
        ]
        for entry in entries:
            errors: list[BaseException] = []
            port = Counting("host:model", parts(*REPLY))

            async def stored(entry: Sequence[ModelStreamPart] = entry) -> Sequence[ModelStreamPart]:
                return entry

            model = cached_model(
                port,
                Failing(stored, nothing),
                key=lambda _req: "entry-key-7",
                on_error=errors.append,
            )
            self.assertEqual(await collect(model, request()), (list(REPLY), None))
            self.assertEqual(port.calls, 1)
            self.assertEqual(len(errors), 1)
            self.assertIn("entry-key-7", str(errors[0]))


LOOKUP: Tool[object] = Tool(
    name="lookup",
    description="Look up an order.",
    input_schema={"type": "object"},
    effect="read",
    execute=lambda _input, _ctx: "shipped",
)


def answer_by_request() -> Counting:
    """Answers with a tool call when the last message is the user's, and the answer otherwise."""

    async def behaviour(req: ModelRequest, _signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        if isinstance(req.messages[-1], UserMessage):
            yield ToolCall(call_id="c1", name="lookup", input="{}")
            yield FinishPart(
                finish_reason=FinishReason(unified="tool-calls"),
                usage=ReportedUsage(input_tokens=20, output_tokens=10),
            )
            return
        yield TextDeltaPart(delta="Your order has shipped.")
        yield stop(30, 6)

    return Counting("host:model", behaviour)


class OutputBudgetTest(OfflineAsyncTestCase):
    """FR-RES32: the default key and the output budget."""

    async def two_runs(self, key: Callable[[ModelRequest], str] | None = None) -> int:
        """Run the agent twice and return the port's model calls."""
        port = answer_by_request()
        model = cached_model(port, MemoryCache(), key=key)
        agent = define_agent(
            name="support",
            model=model,
            tools=[LOOKUP],
            budget=Budget(max_steps=3, max_output_tokens=100),
        )
        first = await agent.run("Where is my order?").result
        await settle()
        second = await agent.run("Where is my order?").result
        await settle()
        self.assertEqual(first.output, "Your order has shipped.")
        self.assertEqual(second.output, "Your order has shipped.")
        return port.calls

    async def test_default_key(self) -> None:
        """FR-RES32: given an agent with budget maxOutputTokens 100 over cachedModel with the
        default key, when the run is made twice, then the port is called 3 times: the hit charges
        zero, so the second request carries 100 and misses
        """
        self.assertEqual(await self.two_runs(), 3)

    async def test_caller_key(self) -> None:
        """FR-RES32: given the same agent with a caller key that omits maxOutputTokens, when the run
        is made twice, then the port is called 2 times: both steps of the second run hit
        """
        self.assertEqual(
            await self.two_runs(lambda req: repr(replace(req, max_output_tokens=None))), 2
        )
