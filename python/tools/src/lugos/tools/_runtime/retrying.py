# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""retrying (ADR 0015, section 9): an idempotent tool runs again after a transient failure.

It runs with the very same context, and so the same idempotency key, after a raise, `tool_failed`
or `tool_timeout`.
"""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from typing import TypeVar

from lugos.core import AbortSignal, LugosConfigError, Tool, ToolContext, ToolError

from .._domain.json import is_whole
from .execute import execute

_Input = TypeVar("_Input")


@dataclass(frozen=True, slots=True, kw_only=True)
class RetryPolicy:
    """How `retrying` retries.

    `max_retries` is an integer of at least 0; `delay_ms(attempt)` gives the wait before retry
    `attempt` (1 for the first), jitter included; `sleep(ms, signal)` waits it, by default on a
    timer that raises `signal.reason` when the signal fires.
    """

    max_retries: int
    delay_ms: Callable[[int], float]
    sleep: Callable[[float, AbortSignal], Awaitable[None]] | None = None


async def _abortable_sleep(ms: float, signal: AbortSignal) -> None:
    signal.throw_if_aborted()
    fired = asyncio.ensure_future(signal.wait())
    await asyncio.wait({fired}, timeout=ms / 1000)
    fired.cancel()
    signal.throw_if_aborted()


@dataclass(frozen=True, slots=True)
class _Outcome:
    value: object = None
    raised: Exception | None = None

    def retryable(self) -> bool:
        return self.raised is not None or (
            isinstance(self.value, ToolError) and self.value.code in ("tool_failed", "tool_timeout")
        )


def retrying(tool: Tool[_Input], policy: RetryPolicy) -> Tool[_Input]:
    """Return `tool` itself unless `tool.idempotent` is True; otherwise a copy that retries.

    The copy's `execute` retries a raise, `tool_failed` or `tool_timeout` up to `max_retries`
    times, stops once `ctx.signal` has fired, and returns or raises the last outcome. Raises
    `LugosConfigError` for a `max_retries` that is not an integer of at least 0.
    """
    max_retries = policy.max_retries
    if not is_whole(max_retries, 0):
        raise LugosConfigError(
            f"maxRetries of {tool.name} must be an integer of at least 0, not {max_retries}"
        )
    if not tool.idempotent:
        return tool
    sleep = policy.sleep or _abortable_sleep

    async def attempt(input: _Input, ctx: ToolContext) -> _Outcome:
        try:
            return _Outcome(value=await execute(tool.execute, input, ctx))
        except Exception as raised:
            return _Outcome(raised=raised)

    async def retried(input: _Input, ctx: ToolContext) -> object:
        outcome = await attempt(input, ctx)
        for retry in range(1, max_retries + 1):
            if not outcome.retryable() or ctx.signal.aborted:
                break
            await sleep(policy.delay_ms(retry), ctx.signal)
            if ctx.signal.aborted:
                break
            outcome = await attempt(input, ctx)
        if outcome.raised is not None:
            raise outcome.raised
        return outcome.value

    return replace(tool, execute=retried)
