# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""agent_tool (ADR 0016, section 11): a child agent run inside a tool call.

Its ids derive from the call's idempotency key, its usage is reported to the parent and its
interrupts become a returned ask.
"""

from collections.abc import Callable
from contextlib import aclosing

from lugos.core import (
    UNSET,
    AgentEvent,
    Effect,
    IdGen,
    Invalid,
    Issue,
    JsonSchema,
    JsonValue,
    PartialUsage,
    RunnableAgent,
    RunResult,
    Tool,
    ToolContext,
    ToolError,
    Valid,
)

from .._domain.child_run import answers_of, read_carry, stopped

TASK_SCHEMA: JsonSchema = {
    "type": "object",
    "properties": {
        "task": {
            "type": "string",
            "description": "The task, with everything the subagent needs to know.",
        },
    },
    "required": ["task"],
    "additionalProperties": False,
}


def _validate(value: JsonValue) -> Valid[str] | Invalid:
    task = value.get("task") if isinstance(value, dict) else None
    if isinstance(task, str):
        return Valid(value=task)
    return Invalid(issues=(Issue(message="the input must be an object with a string task"),))


class _DerivedIds:
    """Ids derived from a tool call's idempotency key: `<key>:<segment>/<count>`."""

    def __init__(self, prefix: str) -> None:
        self._prefix = prefix
        self._count = 0

    def next(self) -> str:
        """Return the next id."""
        drawn = f"{self._prefix}{self._count}"
        self._count += 1
        return drawn


def agent_tool(
    *,
    name: str,
    description: str,
    effect: Effect,
    child: Callable[[IdGen], RunnableAgent],
    context: Callable[[ToolContext], object] | None = None,
    output: Callable[[RunResult], JsonValue] | None = None,
    on_event: Callable[[AgentEvent], None] | None = None,
) -> Tool[str]:
    """Return a tool that runs the child agent on the model's `task`, with the parent's signal.

    `effect` is required: the caller knows what the child's tools do. `child` builds the child
    agent from the `IdGen` it is given, which it passes as `ids` so that the child's run id, and its
    tools' idempotency keys, derive from the parent call's. `context` maps the parent's tool
    context to the child's (default: the parent's context); `output` maps the child's result to the
    tool's value (default: its output); `on_event` receives every child event, which the parent's
    stream never holds. An `on_event` that raises aborts the child, whose usage is still reported,
    and the tool call fails with the error.

    A child that ends gives its output; one that stops otherwise or fails gives `tool_failed`; one
    that is interrupted gives a returned ask whose `carry` holds its state, and the tool call runs
    again on an approved resume. The usage of each child segment is reported to the parent.
    """

    async def execute(task: str, ctx: ToolContext) -> object:
        carried = None if ctx.carry is UNSET else read_carry(ctx.carry)
        if isinstance(carried, ToolError):
            return carried
        segment = 0 if carried is None else carried.segment
        agent = child(_DerivedIds(f"{ctx.idempotency_key}:{segment}/"))
        child_context = ctx.context if context is None else context(ctx)
        if carried is None:
            handle = agent.run(task, context=child_context, signal=ctx.signal)
        else:
            approvals = answers_of(carried.state, ctx.answer)
            handle = agent.run(
                context=child_context, signal=ctx.signal, resume=carried.state, approvals=approvals
            )
        try:
            async with aclosing(aiter(handle)) as events:
                async for event in events:
                    if on_event is not None:
                        on_event(event)
        finally:
            # An `on_event` that raises stops the child; its usage is reported all the same.
            result = await handle.result
            if ctx.report_usage is not None:
                ctx.report_usage(_partial(result))
        ended = stopped(name, result, segment)
        if ended is not None:
            return ended
        if output is not None:
            return output(result)
        return None if result.output is UNSET else result.output

    return Tool(
        name=name,
        description=description,
        input_schema=TASK_SCHEMA,
        validate=_validate,
        effect=effect,
        execute=execute,
    )


def _partial(result: RunResult) -> PartialUsage:
    usage = result.usage
    return PartialUsage(
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        cached_input_tokens=usage.cached_input_tokens,
        cache_write_input_tokens=usage.cache_write_input_tokens,
        reasoning_tokens=usage.reasoning_tokens,
        estimated=True if usage.estimated else None,
    )
