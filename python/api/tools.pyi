# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.tools: the declarations of __all__, from pyright --createstub (FR-LANG16).

# RetryPolicy (lugos.tools._runtime.retrying)
@dataclass(frozen=True, slots=True, kw_only=True)
class RetryPolicy:
    """How `retrying` retries.

    `max_retries` is an integer of at least 0; `delay_ms(attempt)` gives the wait before retry
    `attempt` (1 for the first), jitter included; `sleep(ms, signal)` waits it, by default on a
    timer that raises `signal.reason` when the signal fires.
    """
    max_retries: int
    delay_ms: Callable[[int], float]
    sleep: Callable[[float, AbortSignal], Awaitable[None]] | None = ...

# ToolInputSchema (lugos.tools._domain.schema)
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolInputSchema(Generic[_Input]):
    """A tool's input: the JSON Schema the model sees, given as is, and the validator of its input.

    `validate` gets the parsed input and gives `execute` its value, of type `_Input`.
    """
    schema: JsonSchema
    validate: Validator[_Input]
    ...

# TruncatedResult (lugos.tools._domain.truncation)
class TruncatedResult(TypedDict):
    """What replaces a result whose JSON text exceeds `max_result_bytes`.

    `originalBytes` is the UTF-8 byte length of the result's JSON text, `preview` a prefix of that
    text that never splits a character. Its keys are the reference's: it is JSON the model reads.
    """
    truncated: Literal[True]
    originalBytes: int
    preview: str
    ...

# agent_tool (lugos.tools._runtime.agent_tool)
def agent_tool(*, name: str, description: str, effect: Effect, child: Callable[[IdGen], RunnableAgent], context: Callable[[ToolContext], object] | None = ..., output: Callable[[RunResult], JsonValue] | None = ..., on_event: Callable[[AgentEvent], None] | None = ...) -> Tool[str]:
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
    ...

# define_tool (lugos.tools._runtime.define_tool)
def define_tool(*, name: str, description: str, input: ToolInputSchema[_Input], effect: Effect, execute: Callable[[_Input, ToolContext], object], output: Validator[JsonValue] | None = ..., idempotent: bool = ..., needs_approval: bool | Callable[[_Input, ToolContext], bool | Awaitable[bool]] = ..., timeout_ms: float | None = ..., timeout_signal: Callable[[float], AbortSignal] | None = ..., max_result_bytes: int | None = ...) -> Tool[_Input]:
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
    ...

# retrying (lugos.tools._runtime.retrying)
def retrying(tool: Tool[_Input], policy: RetryPolicy) -> Tool[_Input]:
    """Return `tool` itself unless `tool.idempotent` is True; otherwise a copy that retries.

    The copy's `execute` retries a raise, `tool_failed` or `tool_timeout` up to `max_retries`
    times, stops once `ctx.signal` has fired, and returns or raises the last outcome. Raises
    `LugosConfigError` for a `max_retries` that is not an integer of at least 0.
    """
    ...

# todo_tool (lugos.tools._runtime.todo_tool)
def todo_tool(*, name: str = ..., description: str = ...) -> tuple[Tool[list[JsonValue]], Middleware]:
    """Return the todo tool and the middleware that denies parallel calls to it.

    The tool is `read` and idempotent, named `write_todos` by default; the middleware denies every
    call to it when one reply holds more than one.
    The tool keeps no state: its result is the validated list, so the list survives an interrupt,
    a resume and a recovery with the transcript, and it never reaches the system role.
    """
    ...
