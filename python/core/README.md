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

### Bound a run in time

lugos sets no time limit: no timer runs unless you start one. Give a run a deadline through its signal. `timeout_signal(ms)`, the counterpart of the platform's `AbortSignal.timeout`, fires after `ms` milliseconds with a `TimeoutError`; the model call and the tools see it, and the run ends with stop reason `aborted`, its usage counted. Call it from a coroutine: its timer runs on the event loop.

```python runnable
import asyncio
from collections.abc import AsyncIterator

from lugos.core import (
    AbortSignal,
    Budget,
    ModelRequest,
    ModelStreamPart,
    define_agent,
    timeout_signal,
)


class Silent:
    """A model that never answers: it waits for its signal, as a silent endpoint would."""

    id = "example:silent"

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        await signal.wait()
        signal.throw_if_aborted()
        for part in ():
            yield part


async def main() -> None:
    agent = define_agent(name="waiter", model=Silent(), budget=Budget(max_steps=4))
    result = await agent.run("Hi", signal=timeout_signal(50)).result
    assert result.stop_reason == "aborted"
    print(result.stop_reason)


asyncio.run(main())
```

The deadline bounds the whole run, and the run ends with its `RunResult` and usage. `asyncio.timeout` or `asyncio.wait_for` around `run.result` also aborts the run when it expires: the waiter gets `TimeoutError`, and a later `await run.result` gives the aborted `RunResult`. Until the run ends, each read of `run.result` is a new future, so cancelling one waiter never cancels the run's own drain; after the end, a read gives the settled result at once.

## Images and files

A run input is a string or a sequence of parts: `TextPart`, **image parts** (`ImagePart`: PNG, JPEG, GIF or WebP) and **file parts** (`FilePart`: PDF only), each inline as base64 `data` or by an `https:` `url`. A tool gives the model an image or a PDF by returning `tool_content(parts, output)`. The provider adapter maps the parts to its wire format, or refuses what that format cannot carry:

```python runnable
import asyncio

from lugos.core import (
    Budget,
    FilePart,
    FinishPart,
    FinishReason,
    ImagePart,
    JsonValue,
    LugosConfigError,
    RunInput,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContent,
    ToolContext,
    define_agent,
    tool_content,
)
from lugos.testing import fake_model

# A 1x1 PNG: `data` is padded base64, without a `data:` prefix.
PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="


def plot_sales(_input: JsonValue, _ctx: ToolContext) -> ToolContent:
    # Tool content: inline parts for the model, and a JSON output for every other reader.
    return tool_content([ImagePart(media_type="image/png", data=PIXEL)], {"peak": "June"})


model = fake_model(
    [
        [
            ToolCall(call_id="call-1", name="plot_sales", input="{}"),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ],
        [
            TextDeltaPart(delta="Sales peak in June, as the report says."),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ],
    ],
    id="fake:analyst",
)
# Each media part counts 1,500 input tokens in the bound (MEDIA_TOKENS, 2,000, by default).
analyst = define_agent(
    name="analyst",
    model=model,
    tools=[
        Tool[JsonValue](
            name="plot_sales",
            description="Plot the monthly sales as a chart.",
            input_schema={"type": "object"},
            effect="read",
            execute=plot_sales,
        )
    ],
    budget=Budget(max_steps=3, max_input_tokens=20_000, media_tokens=1_500),
)


async def main() -> None:
    question: RunInput = [
        TextPart(text="Does the sales chart match the report?"),
        FilePart(
            media_type="application/pdf",
            filename="report.pdf",
            url="https://files.example.com/report.pdf",
        ),
    ]
    result = await analyst.run(question).result
    assert result.stop_reason == "end"
    print(result.output)  # Sales peak in June, as the report says.

    # A faulty part raises before any model call, naming the part and its rule.
    try:
        analyst.run([ImagePart(media_type="image/png", url="http://files.example.com/chart.png")])
    except LugosConfigError as error:
        assert "run input part 0: url must be an absolute https: URL" in str(error)
    else:
        raise AssertionError("an http: URL was accepted")


asyncio.run(main())
```

What to know (the reference's [Images and files](https://github.com/belenos-org/lugos/blob/main/typescript/packages/core/README.md#images-and-files) says the same):

- **A URL is fetched by the provider, never by lugos.** The model call carries the URL, and the provider's server contacts that host. Only absolute `https:` URLs without userinfo (`user:pass@`) are accepted.
- **URLs and bytes persist.** A run with inline media writes the bytes in every checkpoint, run record and conversation exchange, and a URL, signed ones included, stays in them as written; `lugos-evals` cases keep both. `ToolResultReported` events carry tool content whole. Only OpenTelemetry spans withhold them (`lugos-otel`). Size your stores for it, and prefer short-lived URLs you can afford to keep.
- **Tool content is inline only.** A tool content part with a `url`, a faulty part, or tool content from the end tool gives a `tool_failed` result, and the run goes on. The result is of kind `content`, with `output` (the JSON value, default `None`) for readers that ignore media, and a durable run journals it as the outcome `Attached`.
- **The tool has already run** when an adapter refuses its tool content (Chat Completions does, with `mapping_unsupported`; see `lugos-provider-http` for the remedy).
- **The core checks syntax only:** a non-empty sequence, a media type of the part's kind, padded base64 `data` with no `data:` prefix, exactly one of `data` and `url`, a non-empty `filename`. It caps no size and reads no bytes: limits are the provider's, and a size policy is yours, in your code before `run` or in a tool.
- **The input bound is an estimate with media.** Each image or file part counts `Budget.media_tokens` (default `MEDIA_TOKENS`, 2,000) instead of its base64 `data`; `request_byte_length(request, media_tokens=...)` counts the same. An image can cost more and a long PDF much more, so the bound no longer guarantees `max_input_tokens` for a request with media; the provider's reported usage stays the charge.
- **Older readers.** The published `lugos-core` 0.1.0 and the Rust 0.1.1 crates predate this port: they refuse a state or record holding a media part or tool content (it fails closed, it is not dropped), and TypeScript 0.9.x is not promised to read it ([`docs/versioning.md`](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md)).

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

- **Agents and runs:** `define_agent`, `Agent`, `RunnableAgent` (what every consumer of an agent takes: a `name` and `Agent`'s `run`, so a traced, audited or scored agent, or a wrapper of your own, goes wherever an `Agent` goes), `RunHandle` (iterate it with `async for`, await `run.result`), `RunResult`, `result_from_events`, `Budget`, `Conversation`, `ToolChoice`, `NamedTool`, `OutputSchema`, `StopReason`, `Approvals`.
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
- **Other ports:** `Clock`, `IdGen`, `random_ids`, `AbortController`, `AbortSignal`, `AbortError`, `timeout_signal` (a signal that fires after a delay, the platform's `AbortSignal.timeout`), `HttpTransport`, `HttpRequest`, `HttpResponse`, `EmbeddingPort`, `EmbeddingRequest`, `EmbeddingResponse`, `TranscriptionPort`, `TranscriptionRequest`, `TranscriptionResponse`, `TranscriptionSegment`.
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
