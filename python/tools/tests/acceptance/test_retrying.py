# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/acceptance/retrying.test.ts
"""FR-RES20 to FR-RES22 (plan.md, M12; ADR 0015, section 9): retrying runs an idempotent tool
again with the same context after a raise, tool_failed or tool_timeout, and leaves any other tool
unchanged.
"""

import asyncio
import inspect
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from typing import Literal

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    Effect,
    Elicitation,
    FinishPart,
    FinishReason,
    JsonValue,
    LugosConfigError,
    ModelStreamPart,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolElicitation,
    ToolError,
    ToolResult,
    ToolResultReported,
    Valid,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, seeded_random
from lugos.tools import RetryPolicy, ToolInputSchema, define_tool, retrying

Outcome = Literal["throw", "tool_failed", "tool_timeout", "value"]
OUTCOMES: Sequence[Outcome] = ("throw", "tool_failed", "tool_timeout", "value")
EFFECTS: Sequence[Effect] = ("read", "write", "external")


def accept(value: JsonValue) -> Valid[JsonValue]:
    """Accept any input as it is."""
    return Valid(value=value)


ANY_OBJECT = ToolInputSchema(schema={"type": "object"}, validate=accept)


def produce(outcome: Outcome, attempt: int) -> object:
    """Do what `execute` does for one outcome; a raise is a fresh error named after its attempt."""
    if outcome == "throw":
        raise RuntimeError(f"attempt {attempt} threw")
    if outcome == "value":
        return {"attempt": attempt}
    return ToolError(code=outcome, message=f"attempt {attempt} failed")


@dataclass
class Seen:
    """What a counting policy saw."""

    delays: int = 0
    sleeps: int = 0


def counting_policy(max_retries: int) -> tuple[Seen, RetryPolicy]:
    """Return a policy whose delays are 0 and whose sleep only counts."""
    seen = Seen()

    def delay_ms(_attempt: int) -> float:
        seen.delays += 1
        return 0

    async def sleep(_ms: float, _signal: AbortSignal) -> None:
        seen.sleeps += 1

    return seen, RetryPolicy(max_retries=max_retries, delay_ms=delay_ms, sleep=sleep)


def context(signal: AbortSignal | None = None) -> ToolContext:
    """Return a tool context, as the core gives one."""
    return ToolContext(
        context=None,
        signal=AbortController().signal if signal is None else signal,
        step=1,
        call_id="call-1",
        idempotency_key="run-1:1:0",
    )


@dataclass(frozen=True)
class Settled:
    """An outcome: a value, or the error raised."""

    value: object = None
    raised: BaseException | None = None


async def settle(run: Callable[..., object], *args: object) -> Settled:
    """Call `run` with `args`, awaiting what it returns; return its value or the error raised."""
    try:
        value = run(*args)
        return Settled(value=await value if inspect.isawaitable(value) else value)
    except Exception as error:
        return Settled(raised=error)


def one_call(name: str, input: str) -> list[list[ModelStreamPart]]:
    """Return a script of one tool call, then an answer."""
    return [
        [
            ToolCall(call_id="call-1", name=name, input=input),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ],
        [TextDeltaPart(delta="Done."), FinishPart(finish_reason=FinishReason(unified="stop"))],
    ]


def reservable(execute: Callable[[ToolContext], object]) -> Tool[JsonValue]:
    """Return an idempotent external tool whose execute is `execute`."""
    return define_tool(
        name="reserve",
        description="Reserve a book.",
        input=ANY_OBJECT,
        effect="external",
        idempotent=True,
        execute=lambda _input, ctx: execute(ctx),
    )


class NotIdempotentTest(OfflineAsyncTestCase):
    """FR-RES20: a tool that is not idempotent is never retried."""

    async def test_returned_unchanged(self) -> None:
        """FR-RES20: given 200 tools generated with seededRandom(1212), idempotent absent or false,
        any effect, any outcome and any policy with maxRetries in 0 to 5, when retrying wraps each
        and one tool call runs through an agent, then retrying returns the tool itself and execute
        runs exactly once per tool call
        """
        random = seeded_random(1212)
        for index in range(200):
            outcome = random.pick(OUTCOMES)
            idempotent = random.pick((None, False))
            seen, policy = counting_policy(random.int(0, 5))
            executions: list[int] = []

            def execute(
                _input: JsonValue,
                _ctx: ToolContext,
                outcome: Outcome = outcome,
                executions: list[int] = executions,
            ) -> object:
                executions.append(1)
                return produce(outcome, len(executions))

            effect = random.pick(EFFECTS)
            # Absent (None) is the default, False; False is passed as such.
            tool = (
                define_tool(
                    name="lookup",
                    description="Look a record up.",
                    input=ANY_OBJECT,
                    effect=effect,
                    execute=execute,
                )
                if idempotent is None
                else define_tool(
                    name="lookup",
                    description="Look a record up.",
                    input=ANY_OBJECT,
                    effect=effect,
                    execute=execute,
                    idempotent=idempotent,
                )
            )

            wrapped = retrying(tool, policy)
            agent = define_agent(
                name="records",
                model=fake_model(one_call("lookup", "{}")),
                tools=[wrapped],
                budget=Budget(max_steps=3),
            )
            await agent.run("Look it up.").result

            where = f"case {index}: {outcome}, idempotent {idempotent}, {policy.max_retries}"
            self.assertIs(wrapped, tool, where)
            self.assertEqual(len(executions), 1, where)
            self.assertEqual(seen, Seen(), where)


class IdempotentTest(OfflineAsyncTestCase):
    """FR-RES21: an idempotent tool is retried with the same context."""

    async def test_failed_threw_then_value(self) -> None:
        """FR-RES21: given an idempotent tool that returns tool_failed, throws, then returns a
        value, maxRetries 3 and a recording delayMs and sleep, when one tool call runs, then the
        result is the value, execute ran 3 times with equal idempotencyKey and callId, delayMs
        received 1 then 2, and sleep received their values and ctx.signal
        """
        contexts: list[ToolContext] = []
        attempts: list[int] = []
        sleeps: list[tuple[float, AbortSignal]] = []

        def execute(_input: JsonValue, ctx: ToolContext) -> object:
            contexts.append(ctx)
            if len(contexts) == 1:
                return ToolError(code="tool_failed", message="the catalogue is busy")
            if len(contexts) == 2:
                raise ConnectionResetError("connection reset")
            return {"reserved": True}

        def delay_ms(attempt: int) -> float:
            attempts.append(attempt)
            return attempt * 100

        async def sleep(ms: float, signal: AbortSignal) -> None:
            sleeps.append((ms, signal))

        tool = define_tool(
            name="reserve",
            description="Reserve a book.",
            input=ANY_OBJECT,
            effect="external",
            idempotent=True,
            execute=execute,
        )
        wrapped = retrying(tool, RetryPolicy(max_retries=3, delay_ms=delay_ms, sleep=sleep))
        agent = define_agent(
            name="library",
            model=fake_model(one_call("reserve", '{"bookId":"b-7"}')),
            tools=[wrapped],
            budget=Budget(max_steps=3),
        )

        results: list[ToolResult] = []
        async for event in agent.run("Reserve b-7."):
            if isinstance(event, ToolResultReported):
                results.append(event.result)

        self.assertEqual(
            results,
            [ToolResult(call_id="call-1", name="reserve", kind="value", output={"reserved": True})],
        )
        self.assertEqual(len(contexts), 3)
        for ctx in contexts:
            self.assertEqual(ctx.idempotency_key, contexts[0].idempotency_key)
            self.assertEqual(ctx.call_id, "call-1")
        self.assertEqual(attempts, [1, 2])
        self.assertEqual([ms for ms, _ in sleeps], [100, 200])
        for _, signal in sleeps:
            self.assertIs(signal, contexts[0].signal)

    async def test_scripted_outcomes(self) -> None:
        """FR-RES21: given the FR-RES20 cases with idempotent: true and a script of outcomes per
        attempt, when one tool call runs, then execute runs at most 1 + maxRetries times with
        equal idempotencyKey and callId, and the last outcome is the one returned or thrown
        """
        random = seeded_random(1212)
        for index in range(200):
            max_retries = random.int(0, 5)
            script: list[Outcome] = [random.pick(OUTCOMES) for _ in range(max_retries + 1)]
            seen, policy = counting_policy(max_retries)
            contexts: list[ToolContext] = []
            produced: list[Settled] = []

            async def execute(
                _input: JsonValue,
                ctx: ToolContext,
                script: list[Outcome] = script,
                contexts: list[ToolContext] = contexts,
                produced: list[Settled] = produced,
            ) -> object:
                contexts.append(ctx)
                attempt = len(contexts)
                settled = await settle(produce, script[attempt - 1], attempt)
                produced.append(settled)
                if settled.raised is not None:
                    raise settled.raised
                return settled.value

            tool = define_tool(
                name="lookup",
                description="Look a record up.",
                input=ANY_OBJECT,
                effect=random.pick(EFFECTS),
                idempotent=True,
                execute=execute,
            )

            ctx = context()
            result = await settle(retrying(tool, policy).execute, {}, ctx)

            first_value = script.index("value") if "value" in script else -1
            expected = max_retries + 1 if first_value == -1 else first_value + 1
            where = f"case {index}: {', '.join(script)}"
            self.assertEqual(len(contexts), expected, where)
            self.assertLessEqual(len(contexts), 1 + max_retries, where)
            for seen_ctx in contexts:
                self.assertIs(seen_ctx, ctx, where)
            self.assertEqual(seen, Seen(delays=expected - 1, sleeps=expected - 1), where)
            last = produced[-1]
            if last.raised is not None:
                self.assertIs(result.raised, last.raised, where)
                self.assertIsInstance(result.raised, Exception, where)
            else:
                self.assertIs(result.value, last.value, where)
                if script[expected - 1] != "value":
                    self.assertIsInstance(result.value, ToolError, where)


class NeverRetriedTest(OfflineAsyncTestCase):
    """FR-RES22: what is never retried, aborts and refused policies."""

    async def test_other_outcomes(self) -> None:
        """FR-RES22: given an idempotent tool returning input_invalid, output_invalid, denied, a
        toolElicitation or a value, when one tool call runs with maxRetries 3, then each is
        returned after one execution
        """
        returned: list[object] = [
            ToolError(code="input_invalid", message="no such book"),
            ToolError(code="output_invalid", message="bad record"),
            ToolError(code="denied", message="not a member"),
            ToolElicitation(
                elicitation=Elicitation(
                    message="Which branch?", requested_schema={"type": "string"}
                )
            ),
            {"reserved": True},
        ]
        for value in returned:
            seen, policy = counting_policy(3)
            executions: list[int] = []

            def execute(
                _ctx: ToolContext, value: object = value, executions: list[int] = executions
            ) -> object:
                executions.append(1)
                return value

            tool = reservable(execute)
            outcome = await settle(retrying(tool, policy).execute, {}, context())
            self.assertIs(outcome.value, value)
            self.assertEqual(len(executions), 1)
            self.assertEqual(seen, Seen())

    async def test_aborted_after_a_failure(self) -> None:
        """FR-RES22: given a failure after which ctx.signal is aborted, when one tool call runs
        with maxRetries 3, then its last outcome is returned or thrown with no further attempt
        """
        fails: list[Callable[[], object]] = [
            lambda: ToolError(code="tool_failed", message="busy"),
            lambda: produce("throw", 1),
        ]
        for fail in fails:
            controller = AbortController()
            seen, policy = counting_policy(3)
            executions: list[int] = []

            def execute(
                _ctx: ToolContext,
                fail: Callable[[], object] = fail,
                controller: AbortController = controller,
                executions: list[int] = executions,
            ) -> object:
                executions.append(1)
                controller.abort(RuntimeError("the user left"))
                return fail()

            tool = reservable(execute)
            ctx = context(controller.signal)
            result = await settle(retrying(tool, policy).execute, {}, ctx)
            if result.raised is not None:
                self.assertEqual(str(result.raised), "attempt 1 threw")
            else:
                self.assertEqual(result.value, ToolError(code="tool_failed", message="busy"))
            self.assertEqual(len(executions), 1)
            self.assertEqual(seen, Seen())

    async def test_sleep_aborted(self) -> None:
        """FR-RES22: given a sleep that rejects with signal.reason, and the default sleep aborted
        while it waits, when one tool call runs, then the rejection propagates signal.reason and
        no further attempt runs
        """
        reason = RuntimeError("the user left")
        controller = AbortController()
        executions: list[int] = []

        def execute(_ctx: ToolContext) -> object:
            executions.append(1)
            return ToolError(code="tool_timeout", message="slow")

        tool = reservable(execute)

        async def rejecting_sleep(_ms: float, signal: AbortSignal) -> None:
            controller.abort(reason)
            signal.throw_if_aborted()

        rejecting = retrying(
            tool, RetryPolicy(max_retries=3, delay_ms=lambda _attempt: 10, sleep=rejecting_sleep)
        )
        ctx = context(controller.signal)
        outcome = await settle(rejecting.execute, {}, ctx)
        self.assertIs(outcome.raised, reason)
        self.assertEqual(len(executions), 1)

        later = AbortController()

        # The default sleep waits on a timer: the abort comes while it waits, long before 60 s.
        def delay_ms(_attempt: int) -> float:
            asyncio.get_running_loop().call_soon(later.abort, reason)
            return 60_000

        waiting = retrying(tool, RetryPolicy(max_retries=3, delay_ms=delay_ms))
        later_ctx = context(later.signal)
        outcome = await asyncio.wait_for(settle(waiting.execute, {}, later_ctx), 5)
        self.assertIs(outcome.raised, reason)
        self.assertEqual(len(executions), 2)

    async def test_careless_sleep(self) -> None:
        """FR-RES22: given a sleep that resolves although ctx.signal aborted while it waited, when
        one tool call runs, then the last outcome is returned with no further attempt
        """
        controller = AbortController()
        executions: list[int] = []

        def execute(_ctx: ToolContext) -> object:
            executions.append(1)
            return ToolError(code="tool_failed", message="busy")

        async def careless_sleep(_ms: float, _signal: AbortSignal) -> None:
            controller.abort(RuntimeError("the user left"))

        careless = retrying(
            reservable(execute),
            RetryPolicy(max_retries=3, delay_ms=lambda _attempt: 10, sleep=careless_sleep),
        )
        ctx = context(controller.signal)
        outcome = await settle(careless.execute, {}, ctx)
        self.assertEqual(outcome.value, ToolError(code="tool_failed", message="busy"))
        self.assertEqual(len(executions), 1)

    def test_refused_policies(self) -> None:
        """FR-RES22: given maxRetries of -1, 1.5 and NaN, when retrying is called, then it throws
        LugosConfigError
        """
        tool = reservable(lambda _ctx: {"reserved": True})
        valid = RetryPolicy(max_retries=0, delay_ms=lambda _attempt: 0)
        # A float is not an int to pyright: `replace` builds the policies the caller would pass.
        for max_retries in (-1, 1.5, float("nan"), True):
            with self.subTest(max_retries), self.assertRaises(LugosConfigError):
                retrying(tool, replace(valid, max_retries=max_retries))
