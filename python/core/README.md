# lugos-core (Python)

> **Status: pre-alpha.** Milestone M15, wave 1. The Python implementation of [`@lugos/core`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/core/README.md), which stays the reference: its tests at the spec pin are this package's specification ([ADR 0018](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0018-multi-language-ports.md)).

**Usage tests:** [python/core/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/core/tests/usage), one complete offline program per task, ported from the reference's (answer with a tool, approve a tool call and resume, ask the user a question, cancel a run, continue a conversation, make a run durable, keep a run as JSON, …).

## Purpose

The agent loop and its contracts: `define_agent` returns an immutable agent whose runs stream typed events, call tools, stop at their budget, pause for approval and resume, possibly in another process or another language. The loop is a pure state machine (`transition`) driven by a thin asyncio shell; every model, store and clock is a port the caller passes in. No network module is imported: a model call happens only through the `ModelPort` the caller supplied.

## Install

```sh
pip install lugos-core
```

It needs Python 3.11 or later and has no runtime dependency. In this repository, `scripts/ci-local.sh install` installs it, editable, in `python/.venv`.

## Example

```python runnable
import asyncio

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    ReportedUsage,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolCalled,
    ToolContext,
    define_agent,
)
from lugos.testing import fake_model


def weather(_input: object, _ctx: ToolContext) -> dict[str, str]:
    return {"city": "Paris", "sky": "clear"}


# A scripted model, so that the example runs offline.
model = fake_model(
    [
        [
            ToolCall(call_id="c1", name="weather", input='{"city":"Paris"}'),
            FinishPart(
                finish_reason=FinishReason(unified="tool-calls"),
                usage=ReportedUsage(input_tokens=40, output_tokens=9),
            ),
        ],
        [
            TextDeltaPart(delta="It is clear in Paris."),
            FinishPart(
                finish_reason=FinishReason(unified="stop"),
                usage=ReportedUsage(input_tokens=60, output_tokens=6),
            ),
        ],
    ]
)
agent = define_agent(
    name="forecaster",
    model=model,
    budget=Budget(max_steps=4),
    tools=[
        Tool[object](
            name="weather",
            description="The weather in a city.",
            input_schema={"type": "object", "properties": {"city": {"type": "string"}}},
            effect="read",
            execute=weather,
        )
    ],
)


async def main() -> None:
    run = agent.run("What is the weather in Paris?")
    async for event in run:
        match event:
            case ToolCalled(call=call):
                print("tool call:", call.name)
            case _:
                pass
    result = await run.result
    assert result.stop_reason == "end" and result.output == "It is clear in Paris."
    print(result.output, result.usage.input_tokens + result.usage.output_tokens, "tokens")


asyncio.run(main())
```

## JSON forms

Every value that crosses a process has the reference's JSON form: camelCase keys, the same `type` tags, absent fields left out. Inside Python, names are `snake_case`; the `*_to_json` and `*_from_json` functions are the only place where camelCase appears, and a reader raises `LugosError` with the code `wire_invalid` for any other form (divergence D-2). A field the reference may leave absent or set to `null` holds `UNSET` when absent and `None` for `null`. A record written here is resumed by the reference, and the other way round ([conformance/fixtures/runs/](https://github.com/belenos-org/lugos/tree/main/conformance/fixtures/runs)).

## JSON text

`json_text(value)` returns the text the reference's `JSON.stringify` writes for a JSON value, byte for byte: compact, numbers as ECMAScript writes them (`1` for `1.0`, `10000000000000000` for `1e16`, `1e-7`, an integer as the double it rounds to, `null` for a non-finite number), non-ASCII characters kept, lone surrogates escaped, and an object's array-index keys first, in ascending order, before its other keys in their order. `json.dumps` writes several of these differently. Use it wherever bytes must match another implementation's: a hash, a byte count, a request body. Every lugos package writes JSON text through it; `lugos.testing.canonical` adds RFC 8785's sorted keys for comparing JSON across languages.

```python runnable
from lugos.core import json_text

text = json_text({"price": 12.0, "stock": {"10": 1, "2": 0}})
assert text == '{"price":12,"stock":{"2":0,"10":1}}'
```

## API surface

Everything public is listed in `lugos.core.__all__`; the snapshot is [python/api/core.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/core.pyi).

- **Agents and runs:** `define_agent`, `Agent`, `RunHandle` (iterate it with `async for`, await `run.result`), `RunResult`, `result_from_events`, `Budget`, `Conversation`, `ToolChoice`, `NamedTool`, `OutputSchema`, `StopReason`, `Approvals`.
- **Events** (`AgentEvent`, one frozen dataclass per variant, consumed with `match`): `RunStarted`, `StepStarted`, `TextDelta`, `ObjectDelta`, `ToolCalled`, `ToolResultReported`, `DecisionMade`, `Interrupted`, `UsageReported`, `RunFinished`, `RunFailed`.
- **Messages and parts:** `Message`, `SystemMessage`, `UserMessage`, `AssistantMessage`, `ToolMessage`, `MessagePart`, `TextPart`, `ToolCallPart`, `ToolResultPart`, `ProviderDataPart`.
- **Images and files** (run input and tool content; a run input is a string or a sequence of parts, checked before the run starts): `RunInput`, `ContentPart`, `ImagePart`, `FilePart`, `ToolContent`, `tool_content`, `is_tool_content`, and `MEDIA_TOKENS`, what each media part counts for in the request size instead of its data, which `Budget.media_tokens` overrides.
- **Tools:** `Tool`, `ToolContext`, `ToolSpec`, `ToolCall`, `ToolResult`, `ToolResultKind`, `ToolError`, `ToolErrorCode`, `ToolElicitation`, `Elicitation`, `Effect`, `Validator`, `Valid`, `Invalid`, `Issue`.
- **Hooks and middleware:** `Middleware`, `StepContext`, `PrepareContext`, `PreparedRequest`, `HookName`, `Decision`, `Proceed`, `Deny`, `Guide`, `Interrupt`.
- **Approvals:** `ApprovalRequest`, `ApprovalAnswer`, `Approved`, `Denied`, `OutcomeUnknown`.
- **The model port:** `ModelPort`, `ModelRequest`, `ModelStreamPart`, `TextDeltaPart`, `FinishPart`, `FinishReason`, `ErrorPart`, `ResponseFormat`, `TextFormat`, `JsonFormat`, `JsonSchema`, `request_byte_length`.
- **Usage:** `Usage`, `ReportedUsage`, `PartialUsage`, `add_usage`.
- **Durable runs:** `SavePort`, `Save`, `SaveState`, `SaveEntry`, `SaveEnd`, `CheckpointPoint`, `JournalEntry`, `JournaledOutcome`, `Returned`, `Attached`, `Coded`, `Threw`, `RunEnd`, `StopEnd`, `ErrorEnd`, `SerializedRunState`, `run_state_to_json`, `run_state_from_json`.
- **Store ports** (implemented by adapters; `lugos-hitl` and `lugos-testing` bring memory stores): `RunStore`, `RunRecord`, `RunStatus`, `RunWrite`, `Lease`, `ConversationStore`, `ConversationExchange`, `ConversationRef`, `ApprovalStore`, `ApprovalRecord`, `ApprovalStatus`, `ApprovalAction`, `ApprovalUpdate`, `ApprovalWrite`, `RunClaim`, `StoredRun`.
- **Other ports:** `Clock`, `IdGen`, `random_ids`, `AbortController`, `AbortSignal`, `AbortError`, `HttpTransport`, `HttpRequest`, `HttpResponse`, `EmbeddingPort`, `EmbeddingRequest`, `EmbeddingResponse`, `TranscriptionPort`, `TranscriptionRequest`, `TranscriptionResponse`, `TranscriptionSegment`.
- **The vector port:** `VectorPort`, `VectorRecord`, `VectorHit`, `Filter`, `FilterClause`, and `matches_filter`, the rule every adapter's `query` follows (a boolean is never equal to a number, a missing key never matches).
- **The pure state machine's tool outcomes:** `ToolOutcome`, `InvalidInput`, `ApprovalNeeded`, `UnknownOutcome`.
- **Errors:** `LugosError` (with a `code`), `LugosConfigError`, `SerializableError`, `to_serializable_error`.
- **JSON:** `JsonValue`, `UNSET`, `Unset`, `Absent`, and the converters `event_to_json`, `event_from_json`, `result_to_json`, `message_to_json`, `message_from_json`, `part_to_json`, `part_from_json`, `stream_part_to_json`, `stream_part_from_json`, `tool_call_to_json`, `tool_call_from_json`, `tool_result_to_json`, `tool_result_from_json`, `usage_to_json`, `usage_from_json`, `partial_usage_to_json`, `partial_usage_from_json`, `serializable_error_to_json`, `serializable_error_from_json`, `approval_request_to_json`, `approval_request_from_json`, `approval_answer_to_json`, `approval_answer_from_json`, `approval_record_to_json`, `approval_record_from_json`, `journal_entry_to_json`, `journal_entry_from_json`, `run_end_to_json`, `run_end_from_json`, `run_record_to_json`, `run_record_from_json`, and `json_text`, the reference's JSON text.

## Non-goals

- No default model, provider or endpoint, and no network module: model calls go through the `ModelPort` the caller passes.
- No storage engine: stores are ports; the memory stores are in `lugos-hitl` and `lugos-testing`.
- No scheduler, server or dashboard: lugos is a library.
- No business policy: who may approve, quotas and prices are the caller's hooks.
- Not a port of the reference's compile-time types: Python checks at run time where the reference relies on the TypeScript checker, and the differences are listed in [conformance/divergences.md](https://github.com/belenos-org/lugos/blob/main/conformance/divergences.md).

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/core/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/core/LICENSE.fr)).
