# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""define_tool (ADR 0004, section 2): a core `Tool` from a schema.

It adds output validation, a timeout and a result size cap. Expected outcomes are coded tool
errors, never exceptions.
"""

import asyncio
import inspect
import math
from collections.abc import Awaitable, Callable
from dataclasses import replace
from typing import TypeVar

from lugos.core import (
    AbortController,
    AbortSignal,
    Effect,
    Invalid,
    JsonValue,
    LugosConfigError,
    Tool,
    ToolContext,
    ToolError,
    Validator,
    is_tool_content,
    json_text,
)

from .._domain.json import is_json, is_whole, utf8_length
from .._domain.schema import ToolInputSchema
from .._domain.truncation import MINIMUM_RESULT_BYTES, truncate
from .execute import execute as run_execute

_Input = TypeVar("_Input")

_ABANDONED: set["asyncio.Future[object]"] = set()
"""The work of tool calls that timed out, kept referenced until it ends."""


def _settled(work: "asyncio.Future[object]") -> None:
    _ABANDONED.discard(work)
    if not work.cancelled():
        work.exception()  # retrieved, so that asyncio reports nothing


def _system_timeout(ms: float) -> AbortSignal:
    """Return a signal that fires after `ms` milliseconds, on the running event loop's timer."""
    controller = AbortController()
    error = TimeoutError("The operation timed out.")
    asyncio.get_running_loop().call_later(ms / 1000, controller.abort, error)
    return controller.signal


def define_tool(
    *,
    name: str,
    description: str,
    input: ToolInputSchema[_Input],
    effect: Effect,
    execute: Callable[[_Input, ToolContext], object],
    output: Validator[JsonValue] | None = None,
    idempotent: bool = False,
    needs_approval: bool | Callable[[_Input, ToolContext], bool | Awaitable[bool]] = False,
    timeout_ms: float | None = None,
    timeout_signal: Callable[[float], AbortSignal] | None = None,
    max_result_bytes: int | None = None,
) -> Tool[_Input]:
    """Return a core `Tool` whose `input_schema` is the input's JSON Schema, given as is.

    `input.validate` gives `execute` its value. `output`, when set, validates what `execute`
    returns: a value it refuses becomes `output_invalid`. For tool content (`tool_content`), the
    output validator and `max_result_bytes` apply to its `output` only. `timeout_ms` bounds a tool
    call with the signal `timeout_signal(ms)` returns (by default a timer on the running event
    loop): once it fires, the tool's signal fires and the call gives `tool_timeout` at once, its
    work left running. `max_result_bytes` caps the UTF-8 size of the result's JSON text: a larger
    result becomes a `TruncatedResult`. `idempotent` declares that executing the tool again with the
    same `ctx.idempotency_key` has no further effect. A `ToolError` returned by `execute` passes
    unchanged. Raises `LugosConfigError` for a `timeout_ms` that is not a positive number, a
    `max_result_bytes` that is not an integer of at least 64, or an input schema that is not a JSON
    object holding JSON data only (a date there is sent as an ISO string instead).
    """
    if not is_json(input.schema) or not isinstance(input.schema, dict):
        raise LugosConfigError(f"the input schema of {name} is not a JSON object of JSON data")
    if timeout_ms is not None and not (timeout_ms > 0 and math.isfinite(timeout_ms)):
        raise LugosConfigError(f"timeoutMs of {name} must be a positive number, not {timeout_ms}")
    if max_result_bytes is not None and not is_whole(max_result_bytes, MINIMUM_RESULT_BYTES):
        raise LugosConfigError(
            f"maxResultBytes of {name} must be an integer of at least {MINIMUM_RESULT_BYTES},"
            f" not {max_result_bytes}"
        )

    timer_of = timeout_signal or _system_timeout

    async def bounded(value: _Input, ctx: ToolContext) -> object:
        if timeout_ms is None:
            return await run_execute(execute, value, ctx)
        timer = timer_of(timeout_ms)
        signal = AbortSignal.any((ctx.signal, timer))
        work = asyncio.ensure_future(run_execute(execute, value, replace(ctx, signal=signal)))
        expiry = asyncio.ensure_future(timer.wait())
        try:
            await asyncio.wait({work, expiry}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            expiry.cancel()
        timed_out = ToolError(
            code="tool_timeout", message=f"{name} timed out after {timeout_ms} ms"
        )
        if not work.done():
            # The work is abandoned, not cancelled: it keeps running, referenced until it ends.
            _ABANDONED.add(work)
            work.add_done_callback(_settled)
            return timed_out
        error = work.exception()
        if error is None:
            return work.result()
        if timer.aborted and not ctx.signal.aborted:
            return timed_out
        raise error

    async def checked(value: _Input, ctx: ToolContext) -> object:
        returned = await bounded(value, ctx)
        # Tool content: its `output` alone is validated and capped; its parts go as they are.
        attached = returned if is_tool_content(returned) else None
        result = returned if attached is None else attached.output
        if isinstance(result, ToolError) or not is_json(result):
            return returned
        if output is not None:
            validated = output(result)
            if inspect.isawaitable(validated):
                validated = await validated
            if isinstance(validated, Invalid):
                reasons = "; ".join(issue.message for issue in validated.issues)
                return ToolError(
                    code="output_invalid", message=f"{name} returned an invalid value: {reasons}"
                )
            result = validated.value
        kept = capped(result)
        if attached is None:
            return kept
        return replace(attached, output=kept if is_json(kept) else result)

    def capped(value: object) -> object:
        if max_result_bytes is None or not is_json(value):
            return value
        text = json_text(value)
        return truncate(text, max_result_bytes) if utf8_length(text) > max_result_bytes else value

    return Tool(
        name=name,
        description=description,
        input_schema=input.schema,
        validate=input.validate,
        effect=effect,
        idempotent=idempotent,
        needs_approval=needs_approval,
        execute=checked,
    )
