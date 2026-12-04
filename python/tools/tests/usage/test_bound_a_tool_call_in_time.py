# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/bound-a-tool-call-in-time.test.ts
"""Bound a tool call in time.

Task: bound a tool call in time, so a slow service never blocks the run. In tests, inject
`timeout_signal` to decide when the time limit fires instead of waiting for a real timer; without
it, a timer of `timeout_ms` milliseconds on the running event loop applies.
"""

import asyncio
import inspect
from dataclasses import dataclass

from lugos.core import AbortController, AbortSignal, JsonValue, ToolContext
from lugos.testing import OfflineAsyncTestCase
from lugos.tools import define_tool

from ..support.agents import ANY_OBJECT, call_once, code_of


@dataclass(frozen=True)
class Member:
    """The caller's context: the member at the desk."""

    member_id: str


MEMBER = Member("m-17")


def never_settles() -> "asyncio.Future[object]":
    """Work that never settles."""
    return asyncio.get_running_loop().create_future()


def never_fires(_ms: float) -> AbortSignal:
    """Return a timeout signal that never fires."""
    return AbortController().signal


class BoundAToolCallInTimeTest(OfflineAsyncTestCase):
    """Bound a tool call in time."""

    async def test_in_time_or_raising(self) -> None:
        """given tools with timeoutMs that answer in time or throw, when the model calls them, then
        it receives the value, computed with the whole tool context, and a tool_failed error
        result, not tool_timeout
        """
        asked: list[float] = []

        def recording(ms: float) -> AbortSignal:
            asked.append(ms)
            return never_fires(ms)

        def whoami(_input: JsonValue, ctx: ToolContext) -> object:
            assert isinstance(ctx.context, Member)
            return f"{ctx.context.member_id} {ctx.idempotency_key}"

        def broken(_input: JsonValue, _ctx: ToolContext) -> object:
            raise ConnectionError("the catalogue is down")

        tools = [
            define_tool(
                name=name,
                description=description,
                input=ANY_OBJECT,
                effect="read",
                timeout_ms=2_000,
                timeout_signal=recording,
                execute=execute,
            )
            for name, description, execute in (
                ("whoami", "The member and the key of this tool call.", whoami),
                ("broken", "Fails at once.", broken),
            )
        ]

        answered = await call_once(tools[0], context=MEMBER)
        failed = await call_once(tools[1], context=MEMBER)

        self.assertEqual(asked, [2_000, 2_000])
        self.assertEqual([r.kind for r in answered.results], ["value"])
        self.assertRegex(str(answered.results[0].output), r"^m-17 \S+:1:0$")
        self.assertEqual(
            [(r.kind, code_of(r.output)) for r in failed.results], [("error", "tool_failed")]
        )

    async def test_timeout_fires(self) -> None:
        """FR-TL3: given a tool whose work outlasts timeoutMs and ignores its signal, when the
        injected timeout fires, then the tool signal is aborted, the model receives tool_timeout at
        once and the run continues; a run abort still ends the run with aborted
        """
        timer = AbortController()
        tool_signals: list[AbortSignal] = []

        def slow_lookup(_input: JsonValue, ctx: ToolContext) -> object:
            tool_signals.append(ctx.signal)
            timer.abort()  # the time limit fires while the tool call is running
            return never_settles()  # and the work never settles

        slow = define_tool(
            name="slow_lookup",
            description="A lookup that never answers.",
            input=ANY_OBJECT,
            effect="read",
            timeout_ms=50,
            timeout_signal=lambda _ms: timer.signal,
            execute=slow_lookup,
        )

        timed_out = await asyncio.wait_for(call_once(slow, context=MEMBER), 5)

        self.assertTrue(tool_signals[0].aborted)
        self.assertEqual(
            [(r.kind, code_of(r.output)) for r in timed_out.results], [("error", "tool_timeout")]
        )
        self.assertEqual(timed_out.result.stop_reason, "end")

        caller = AbortController()
        held_signals: list[AbortSignal] = []

        def wait(_input: JsonValue, ctx: ToolContext) -> object:
            held_signals.append(ctx.signal)
            caller.abort()  # the application aborts the whole run
            return never_settles()

        held = define_tool(
            name="held",
            description="Waits until the run is aborted.",
            input=ANY_OBJECT,
            effect="read",
            timeout_ms=50,
            timeout_signal=never_fires,
            execute=wait,
        )

        aborted = await call_once(held, context=MEMBER, signal=caller.signal)

        self.assertTrue(held_signals[0].aborted)
        self.assertEqual(aborted.result.stop_reason, "aborted")

    async def test_already_fired(self) -> None:
        """given a timeout signal that has already fired, when the tool call starts, then the model
        receives tool_timeout without waiting for execute
        """

        def fired(_ms: float) -> AbortSignal:
            controller = AbortController()
            controller.abort()
            return controller.signal

        async def too_late(_input: JsonValue, _ctx: ToolContext) -> object:
            await asyncio.sleep(0.02)
            return "too late"

        late = define_tool(
            name="late",
            description="Answers after its time limit.",
            input=ANY_OBJECT,
            effect="read",
            timeout_ms=1_000,
            timeout_signal=fired,
            execute=too_late,
        )

        called = await call_once(late, context=MEMBER)

        self.assertEqual(
            [(r.kind, code_of(r.output)) for r in called.results], [("error", "tool_timeout")]
        )

    async def test_default_timer(self) -> None:
        """given timeoutMs without timeoutSignal, when the work never settles, then the default
        timer ends the tool call with tool_timeout after timeoutMs milliseconds
        """
        stuck = define_tool(
            name="stuck",
            description="A lookup whose service never answers.",
            input=ANY_OBJECT,
            effect="read",
            timeout_ms=10,  # the default timer fires; no timer is injected
            execute=lambda _input, _ctx: never_settles(),
        )

        called = await asyncio.wait_for(call_once(stuck, context=MEMBER), 5)

        self.assertEqual(
            [(r.kind, code_of(r.output)) for r in called.results], [("error", "tool_timeout")]
        )

    async def test_abort_is_not_a_timeout(self) -> None:
        """given a timed tool tested on its own, when the tool call is aborted by the caller and
        execute rejects, then execute rejects with the abort reason: an abort is not a timeout
        """

        async def honours(_input: JsonValue, ctx: ToolContext) -> object:
            await ctx.signal.wait()
            ctx.signal.throw_if_aborted()
            return "never"

        lookup = define_tool(
            name="lookup",
            description="A lookup that honours its signal.",
            input=ANY_OBJECT,
            effect="read",
            timeout_ms=1_000,
            timeout_signal=never_fires,
            execute=honours,
        )
        caller = AbortController()
        caller.abort()
        # A tool is plain data: its execute can be called without an agent, with a ToolContext.
        ctx = ToolContext(
            context=MEMBER,
            signal=caller.signal,
            step=1,
            call_id="call-1",
            idempotency_key="run-1:1:0",
        )

        with self.assertRaises(BaseException) as raised:
            pending = lookup.execute({}, ctx)
            assert inspect.isawaitable(pending)
            await pending
        self.assertIs(raised.exception, caller.signal.reason)
