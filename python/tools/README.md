# lugos-tools (Python)

> **Status: pre-alpha.** Milestone M15, wave 1. The Python implementation of [`@lugos/tools`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/tools/README.md).

**Usage tests:** [python/tools/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/tools/tests/usage), one complete offline program per task (define a tool from a schema, bring your own JSON Schema, validate what a tool returns, report a failure to the model, bound a tool call in time, cap its result, ask approval, declare it idempotent, retry an idempotent tool, fix a refused definition, plan a long run with a todo list, delegate a task to a subagent).

## Purpose

Defines a tool once: the model sees its JSON Schema, its input and output are validated, and each tool call is bounded in time and result size. `define_tool` returns a plain `Tool` of `lugos.core`, so any agent accepts it; `retrying`, `todo_tool` and `agent_tool` build on it.

## Install

```sh
pip install lugos-tools lugos-core
```

It needs Python 3.11 or later and depends on `lugos-core` only. Bring your own validation: a `ToolInputSchema` takes the JSON Schema the model sees and a validator of the parsed input.

## Example

```python runnable
import asyncio

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    Invalid,
    Issue,
    JsonValue,
    ReportedUsage,
    TextDeltaPart,
    ToolCall,
    ToolContext,
    ToolResultReported,
    Valid,
    define_agent,
)
from lugos.testing import fake_model
from lugos.tools import ToolInputSchema, define_tool


def city_of(value: JsonValue) -> Valid[str] | Invalid:
    if isinstance(value, dict) and isinstance(value.get("city"), str):
        return Valid(value=str(value["city"]))
    return Invalid(issues=(Issue(message="city must be a string"),))


def find_events(city: str, _ctx: ToolContext) -> list[str]:
    return [f"Jazz night in {city}", f"{city} museum late opening"]


events = define_tool(
    name="find_events",
    description="List published cultural events in a city.",
    input=ToolInputSchema(
        schema={"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]},
        validate=city_of,
    ),
    effect="read",
    execute=find_events,
    timeout_ms=2_000,
    max_result_bytes=4_000,
)

# A scripted model, so that the example runs offline.
model = fake_model(
    [
        [
            ToolCall(call_id="call-1", name="find_events", input='{"city":"Paris"}'),
            FinishPart(
                finish_reason=FinishReason(unified="tool-calls"),
                usage=ReportedUsage(input_tokens=40, output_tokens=12),
            ),
        ],
        [
            TextDeltaPart(delta="Try the jazz night."),
            FinishPart(
                finish_reason=FinishReason(unified="stop"),
                usage=ReportedUsage(input_tokens=70, output_tokens=6),
            ),
        ],
    ]
)
guide = define_agent(name="guide", model=model, tools=[events], budget=Budget(max_steps=4))


async def main() -> None:
    run = guide.run("What can I see in Paris tonight?")
    async for event in run:
        if isinstance(event, ToolResultReported):
            print(event.result.output)  # the two events
    assert (await run.result).output == "Try the jazz night."


asyncio.run(main())
```

## API surface

Everything public is listed in `lugos.tools.__all__`; the snapshot is [python/api/tools.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/tools.pyi).

- `define_tool(*, name, description, input, effect, execute, output, idempotent, needs_approval, timeout_ms, timeout_signal, max_result_bytes)`: returns a core `Tool` whose `input_schema` is `input.schema`, given as is, and whose validator is `input.validate`. `output` validates what `execute` returns (a refused value becomes `output_invalid`); `timeout_ms` bounds a tool call (`tool_timeout`, at once, the work left running); `max_result_bytes` caps the UTF-8 size of the result's JSON text. When `execute` returns `tool_content(output, content)`, `output` and `max_result_bytes` apply to its `output` only and the parts pass as they are. Raises `LugosConfigError` for an input schema that is not a JSON object of JSON data, a `timeout_ms` that is not a positive number, or a `max_result_bytes` that is not an integer of at least 64.
- `ToolInputSchema(schema, validate)`: the JSON Schema the model sees and the validator that gives `execute` its value.
- `TruncatedResult`: what replaces a result over `max_result_bytes`: `{truncated, originalBytes, preview}`, JSON the model reads.
- `retrying(tool, policy)`: returns `tool` itself unless it is idempotent; otherwise a copy that runs again, with the same tool context and idempotency key, after a raise, `tool_failed` or `tool_timeout`, up to `policy.max_retries` times.
- `RetryPolicy(max_retries, delay_ms, sleep)`: no default count or delay; put jitter in `delay_ms`.
- `todo_tool(*, name, description)`: returns the pair `(tool, middleware)` of an opt-in planning tool; give the agent both.
- `agent_tool(*, name, description, effect, child, context, output, on_event)`: a tool that runs a child agent (any core `RunnableAgent`) on the model's `task`, under the parent's signal; its usage is reported to the parent, and an interrupted child surfaces as the parent's returned ask.

## Non-goals

- No schema library: a `ToolInputSchema` takes a JSON Schema and a validator written with anything.
- No retry unless asked: `retrying` retries only a tool declared idempotent, with the caller's policy.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/tools/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/tools/LICENSE.fr)).
