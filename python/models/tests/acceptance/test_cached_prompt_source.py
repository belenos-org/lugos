# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/acceptance/cached-prompt-source.test.ts
"""FR-RES23 to FR-RES26 (ADR 0015, sections 2 and 8).

The prompt source port, and cached_prompt_source, which keeps serving a prompt while its source is
slow or down. A source call starts when its task first runs, on the next turn of the event loop,
where the reference starts it at once: the tests let the loop turn before counting source calls.
"""

import asyncio
import gc
import inspect
import math
from collections.abc import Awaitable, Callable, Sequence

from lugos.core import AbortController, AbortSignal, Clock, LugosConfigError, LugosError
from lugos.models import Prompt as PromptShape
from lugos.models import PromptRef as RefShape
from lugos.models import PromptSource, cached_prompt_source
from lugos.testing import (
    ContractCase,
    OfflineAsyncTestCase,
    Prompt,
    PromptEntry,
    PromptRef,
    PromptSourceShape,
    fixed_clock,
    memory_prompt_source,
    prompt_source_contract,
)

from ..support.ports import Unhandled, settle

Answer = Callable[[PromptRef], Prompt | Awaitable[Prompt]]


class CountingSource:
    """A source that records each call, its reference and signal, and waits for `gate` if set."""

    def __init__(self, answer: Answer) -> None:
        """Keep the answer."""
        self.calls: list[tuple[PromptRef, AbortSignal | None]] = []
        self.gate: asyncio.Event | None = None
        self._answer = answer

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Record the call, wait for the gate, then answer."""
        self.calls.append((ref, signal))
        if self.gate is not None:
            await self.gate.wait()
        got = self._answer(ref)
        return await got if inspect.isawaitable(got) else got


class ManualClock:
    """A clock the test moves by hand."""

    def __init__(self) -> None:
        """Start at 0."""
        self.at = 0

    def now(self) -> int:
        """Return the time the test set."""
        return self.at


def prompt(ref: PromptRef, version: str) -> Prompt:
    """Return the prompt of `ref` at `version`."""
    return Prompt(
        name=ref.name, version=version, text=f"Sort the tickets (v{version}).", label=ref.label
    )


def rejecting(error: BaseException) -> Answer:
    """Return an answer that raises `error`."""

    def answer(_ref: PromptRef) -> Prompt:
        raise error

    return answer


async def rejection(fetched: Awaitable[object]) -> BaseException:
    """Return the error `fetched` raises; fail when it returns."""
    try:
        value = await fetched
    except Exception as error:
        return error
    raise AssertionError(f"resolved with {value!r}")


CLOCK: Clock = fixed_clock(0)
BUNDLED = Prompt(name="triage", version="bundled-1", text="Sort the tickets.")


def as_shape(source: PromptSource[PromptRef, Prompt]) -> PromptSourceShape:
    """Pyright checks that a PromptSource is a lugos.testing PromptSourceShape."""
    return source


def as_source(shape: PromptSourceShape) -> PromptSource[PromptRef, Prompt]:
    """Pyright checks that a lugos.testing PromptSourceShape is a PromptSource."""
    return shape


class PortTest(OfflineAsyncTestCase):
    """the prompt source port"""

    def test_structural(self) -> None:
        """FR-RES23: given memoryPromptSource and promptSourceContract from @lugos/testing, typed
        structurally, when they meet PromptSource in a type test, then the shapes are mutually
        assignable and the contract accepts a PromptSource
        """
        # The assignments below are the type test: pyright strict checks them in py-check.
        source: PromptSource[PromptRef, Prompt] = memory_prompt_source([])
        shape = as_source(as_shape(source))

        def make(_prompts: Sequence[PromptEntry]) -> PromptSource[PromptRef, Prompt]:
            return memory_prompt_source(_prompts)

        cases: list[ContractCase] = prompt_source_contract(make)
        ref: RefShape = PromptRef(name="triage", version="1")
        fetched: PromptShape = Prompt(name="triage", version="1", text="")
        self.assertEqual(len(cases), 7)
        self.assertIs(shape, source)
        # A reference with both a version and a label is refused when it is read (FR-RES26).
        both = PromptRef(name="triage", version="1", label="production")
        self.assertEqual([both.name, ref.name, fetched.name], ["triage"] * 3)


class CachedPromptSourceTest(OfflineAsyncTestCase):
    """cachedPromptSource"""

    async def test_version(self) -> None:
        """FR-RES24: given cachedPromptSource over a counting source and a fixedClock, maxAgeMs
        60000, when a version is fetched twice, the second time after the clock moved by 10⁹ ms,
        then the source is called once and both results are deep-equal
        """
        source = CountingSource(lambda ref: prompt(ref, "3"))
        cached = cached_prompt_source(source, max_age_ms=60_000, clock=fixed_clock(0, 10**9))

        first = await cached.get(PromptRef(name="triage", version="3"))
        second = await cached.get(PromptRef(name="triage", version="3"))

        self.assertEqual(len(source.calls), 1)
        self.assertEqual(second, first)
        self.assertEqual(first, Prompt(name="triage", version="3", text="Sort the tickets (v3)."))

    async def test_label(self) -> None:
        """FR-RES25: given a label the counting source moves from version 1 to 2 after the first
        fetch, maxAgeMs 60000, when it is fetched at t = 0, 59,999, 60,000 and after the
        revalidation settles, then 5 concurrent fetches of a new label, then the versions are 1, 1
        with no source call, 1 stale with one revalidation started, and 2; a stale fetch during
        the revalidation starts no second one; the concurrent fetches make one source call
        """
        version = "1"
        source = CountingSource(lambda ref: prompt(ref, version))
        time = ManualClock()
        cached = cached_prompt_source(source, max_age_ms=60_000, clock=time)
        ref = PromptRef(name="triage", label="production")

        self.assertEqual((await cached.get(ref)).version, "1")
        self.assertEqual(len(source.calls), 1)
        version = "2"

        time.at = 59_999
        self.assertEqual((await cached.get(ref)).version, "1")
        self.assertEqual(len(source.calls), 1)

        time.at = 60_000
        source.gate = asyncio.Event()
        self.assertEqual(
            await cached.get(ref),
            Prompt(name="triage", version="1", text="Sort the tickets (v1).", label="production"),
        )
        await asyncio.sleep(0)
        self.assertEqual(len(source.calls), 2)
        self.assertEqual((await cached.get(ref)).version, "1")
        await asyncio.sleep(0)
        self.assertEqual(len(source.calls), 2)
        source.gate.set()
        await settle()
        self.assertEqual((await cached.get(ref)).version, "2")
        self.assertEqual(len(source.calls), 2)

        concurrent = await asyncio.gather(
            *(cached.get(PromptRef(name="triage", label="staging")) for _ in range(5))
        )
        self.assertEqual(len(source.calls), 3)
        self.assertEqual([each.version for each in concurrent], ["2"] * 5)

    async def test_bare_name(self) -> None:
        """FR-RES26: given a bare name, when it is fetched within and past maxAgeMs, then it is
        cached for maxAgeMs like a label
        """
        source = CountingSource(lambda ref: prompt(ref, "4"))
        time = ManualClock()
        cached = cached_prompt_source(source, max_age_ms=10, clock=time)
        await cached.get(PromptRef(name="triage"))
        time.at = 9
        await cached.get(PromptRef(name="triage"))
        self.assertEqual(len(source.calls), 1)
        time.at = 10
        await cached.get(PromptRef(name="triage"))
        await asyncio.sleep(0)
        self.assertEqual(len(source.calls), 2)

    async def test_rejects(self) -> None:
        """FR-RES26: given a source that rejects with an Error, when a prompt is fetched twice, then
        each miss rejects with that error and the next fetch calls the source again
        """
        outage = OSError("registry unreachable")
        source = CountingSource(rejecting(outage))
        cached = cached_prompt_source(source, max_age_ms=60_000, clock=CLOCK)

        self.assertIs(await rejection(cached.get(PromptRef(name="triage", version="1"))), outage)
        self.assertIs(await rejection(cached.get(PromptRef(name="triage", version="1"))), outage)
        self.assertEqual(len(source.calls), 2)

    async def test_not_found(self) -> None:
        """FR-RES26: given a source that rejects with a LugosError coded prompt_not_found and a
        fallback, when a missing prompt is fetched, then the rejection is never replaced and the
        fallback is not called
        """
        missing = LugosError("prompt_not_found", "no prompt triage@9")
        asked: list[PromptRef] = []

        def fallback(ref: PromptRef) -> Prompt:
            asked.append(ref)
            return BUNDLED

        cached = cached_prompt_source(
            CountingSource(rejecting(missing)), max_age_ms=60_000, clock=CLOCK, fallback=fallback
        )
        self.assertIs(await rejection(cached.get(PromptRef(name="triage", version="9"))), missing)
        self.assertEqual(asked, [])

    async def test_fallback(self) -> None:
        """FR-RES26: given a source that fails with an Error on a miss and a fallback, when a prompt
        is fetched, then the fallback prompt is returned unmodified with its own version, onError
        receives the failure, and it is not cached
        """
        outage = OSError("registry unreachable")
        down = True

        def answer(ref: PromptRef) -> Prompt:
            if down:
                raise outage
            return prompt(ref, "7")

        source = CountingSource(answer)
        errors: list[BaseException] = []
        cached = cached_prompt_source(
            source,
            max_age_ms=60_000,
            clock=CLOCK,
            fallback=lambda _ref: BUNDLED,
            on_error=errors.append,
        )

        self.assertIs(await cached.get(PromptRef(name="triage", label="production")), BUNDLED)
        self.assertEqual(errors, [outage])
        down = False
        self.assertEqual(
            (await cached.get(PromptRef(name="triage", label="production"))).version, "7"
        )
        self.assertEqual(len(source.calls), 2)

    async def test_revalidation_rejects(self) -> None:
        """FR-RES26: given a cached label whose revalidation rejects, when it is fetched stale, then
        the stale entry is kept and onError is called once
        """
        outage = OSError("registry unreachable")
        down = False

        def answer(ref: PromptRef) -> Prompt:
            if down:
                raise outage
            return prompt(ref, "1")

        source = CountingSource(answer)
        errors: list[BaseException] = []
        time = ManualClock()
        cached = cached_prompt_source(source, max_age_ms=1_000, clock=time, on_error=errors.append)
        ref = PromptRef(name="triage", label="production")
        fresh = await cached.get(ref)

        down = True
        time.at = 5_000
        self.assertEqual(await cached.get(ref), fresh)
        await settle()
        self.assertEqual(errors, [outage])
        self.assertEqual(await cached.get(ref), fresh)
        await settle()
        self.assertEqual(len(source.calls), 3)

    async def test_on_error_throws(self) -> None:
        """FR-RES26: given a cached label whose revalidation rejects and an onError that throws,
        when it is fetched stale, then the stale entry is returned and no rejection is left
        unhandled
        """
        down = False

        def answer(ref: PromptRef) -> Prompt:
            if down:
                raise OSError("registry unreachable")
            return prompt(ref, "1")

        def reporter(_error: BaseException) -> None:
            raise RuntimeError("the reporter failed")

        time = ManualClock()
        cached = cached_prompt_source(
            CountingSource(answer), max_age_ms=1_000, clock=time, on_error=reporter
        )
        ref = PromptRef(name="triage", label="production")
        fresh = await cached.get(ref)
        down = True
        time.at = 5_000
        unhandled = Unhandled()
        try:
            self.assertEqual(await cached.get(ref), fresh)
            await settle()
            gc.collect()
            await settle()
        finally:
            unhandled.close()
        self.assertEqual(unhandled.reported, [])

    async def test_config(self) -> None:
        """FR-RES26: given a reference with both version and label, or maxAgeMs -1, when it is
        fetched or built, then each fails with a LugosConfigError
        """
        source = CountingSource(lambda ref: prompt(ref, "1"))
        cached = cached_prompt_source(source, max_age_ms=0, clock=CLOCK)
        both = PromptRef(name="triage", version="1", label="production")
        self.assertIsInstance(await rejection(cached.get(both)), LugosConfigError)
        self.assertEqual(source.calls, [])
        for max_age_ms in (-1, math.nan, math.inf):
            with self.assertRaises(LugosConfigError):
                cached_prompt_source(source, max_age_ms=max_age_ms, clock=CLOCK)

    async def test_concurrent_abort(self) -> None:
        """FR-RES26: given two concurrent fetches of one label on a miss, the first's signal
        aborted while the source call runs, when they settle, then the first rejects with its
        signal.reason, the second resolves, the source is called once without a signal, and its
        result is cached
        """
        source = CountingSource(lambda ref: prompt(ref, "1"))
        source.gate = asyncio.Event()
        cached = cached_prompt_source(source, max_age_ms=60_000, clock=CLOCK)
        ref = PromptRef(name="triage", label="production")
        controller, other = AbortController(), AbortController()

        first = asyncio.ensure_future(cached.get(ref, controller.signal))
        second = asyncio.ensure_future(cached.get(ref, other.signal))
        await asyncio.sleep(0)
        controller.abort(RuntimeError("user left"))
        source.gate.set()
        self.assertIs(await rejection(first), controller.signal.reason)
        self.assertEqual((await second).version, "1")
        self.assertEqual(source.calls, [(ref, None)])
        self.assertEqual((await cached.get(ref)).version, "1")
        self.assertEqual(len(source.calls), 1)

    async def test_abandoned(self) -> None:
        """FR-RES26: given an abandoned miss, when its source call settles, then its result is
        cached for the next fetch
        """
        source = CountingSource(lambda ref: prompt(ref, "1"))
        source.gate = asyncio.Event()
        cached = cached_prompt_source(source, max_age_ms=60_000, clock=CLOCK)
        controller = AbortController()
        abandoned = asyncio.ensure_future(
            cached.get(PromptRef(name="triage", version="1"), controller.signal)
        )
        await asyncio.sleep(0)
        controller.abort()
        source.gate.set()
        self.assertIs(await rejection(abandoned), controller.signal.reason)
        await settle()
        self.assertEqual((await cached.get(PromptRef(name="triage", version="1"))).version, "1")
        self.assertEqual(len(source.calls), 1)

    async def test_fallback_aborted(self) -> None:
        """FR-RES26: given a fallback and a failing source, when a miss is fetched with an aborted
        signal, before or during the source call, then it rejects with signal.reason and the
        fallback is not called
        """
        source = CountingSource(rejecting(OSError("registry unreachable")))
        asked: list[PromptRef] = []

        def fallback(ref: PromptRef) -> Prompt:
            asked.append(ref)
            return BUNDLED

        cached = cached_prompt_source(source, max_age_ms=60_000, clock=CLOCK, fallback=fallback)
        before = AbortController()
        before.abort()
        fetched = cached.get(PromptRef(name="triage", label="production"), before.signal)
        self.assertIs(await rejection(fetched), before.signal.reason)

        source.gate = asyncio.Event()
        during = AbortController()
        fetching = asyncio.ensure_future(
            cached.get(PromptRef(name="triage", label="production"), during.signal)
        )
        await asyncio.sleep(0)
        during.abort()
        source.gate.set()
        self.assertIs(await rejection(fetching), during.signal.reason)
        await settle()
        self.assertEqual(asked, [])

    async def test_warm_aborted(self) -> None:
        """FR-RES26: given a warm cache, when a prompt is fetched with an aborted signal, then it
        rejects with signal.reason
        """
        cached = cached_prompt_source(
            CountingSource(lambda ref: prompt(ref, "1")), max_age_ms=60_000, clock=CLOCK
        )
        await cached.get(PromptRef(name="triage", version="1"))
        controller = AbortController()
        controller.abort()
        fetched = cached.get(PromptRef(name="triage", version="1"), controller.signal)
        self.assertIs(await rejection(fetched), controller.signal.reason)


def contract() -> list[ContractCase]:
    """Return the contract cases over cached_prompt_source(memory_prompt_source(…))."""
    return prompt_source_contract(
        lambda prompts: cached_prompt_source(
            memory_prompt_source(prompts), max_age_ms=0, clock=CLOCK
        )
    )


class ContractTest(OfflineAsyncTestCase):
    """FR-RES26: given cachedPromptSource(memoryPromptSource(…)), when promptSourceContract runs,
    then every case passes
    """

    async def run_case(self, prefix: str) -> None:
        """Run the case whose name starts with `prefix`."""
        named = [case for case in contract() if case.name.startswith(prefix)]
        self.assertEqual(len(named), 1, prefix)
        await named[0].run()

    def test_seven(self) -> None:
        """FR-RES26: given the contract, then it has its seven cases"""
        self.assertEqual(len(contract()), 7)

    async def test_all(self) -> None:
        """it(name, run)"""
        for case in contract():
            with self.subTest(case.name):
                await case.run()

    async def test_version(self) -> None:
        """version: a name and a version give that entry, its text unmodified, and no label"""
        await self.run_case("version: a name and a version give that entry")

    async def test_label(self) -> None:
        """label: a name and a label give the version the label points to, with label set"""
        await self.run_case("label: a name and a label give the version")

    async def test_bare_name(self) -> None:
        """bare name: a bare name gives a concrete version, whose fetch gives the same text"""
        await self.run_case("bare name: a bare name gives a concrete version")

    async def test_missing(self) -> None:
        """missing: an unknown name, version or label rejects with a LugosError coded
        prompt_not_found, never another version
        """
        await self.run_case("missing: an unknown name, version or label rejects")

    async def test_reference(self) -> None:
        """reference: a version and a label together reject with a LugosError coded
        config_invalid
        """
        await self.run_case("reference: a version and a label together reject")

    async def test_repeat(self) -> None:
        """repeat: two fetches of one version are deep-equal and JSON-safe"""
        await self.run_case("repeat: two fetches of one version are deep-equal")

    async def test_abort(self) -> None:
        """abort: a fetch with an aborted signal rejects with signal.reason, unwrapped"""
        await self.run_case("abort: a fetch with an aborted signal rejects")
