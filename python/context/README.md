# lugos-context (Python)

> **Status: pre-alpha.** Milestone M18, wave 3. The Python implementation of [`@lugos/context`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/context/README.md): compaction keeps a long run inside the model's context window with your own summarizer, tool selection offers the model only the tools a step needs with your own rule, and redaction replaces what must not leave the process in each model request with your own function.

**Usage tests:** [python/context/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/context/tests/usage), one complete offline program per task (keep a long run inside the context window, offer only the tools a step needs, redact what a model call sends).

## Purpose

Controls what each model call sends, without forking the agent loop ([ADR 0016](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0016-request-hook-and-context-control.md), sections 7 to 9). Each helper returns a `Middleware` whose `prepare_model` hook receives the planned request, its messages and tools, and returns the one to send.

- **A view, never stored.** The run's transcript, its state, the save points, the conversation store, the events and the `RunResult` keep the untransformed request; only the model receives the rewritten one.
- **Mechanisms, not policies.** lugos ships no threshold, tokenizer, summary prompt, detector, pattern, selection rule or ranking: the trigger, the summarizer, the redaction function and the selection rule are yours.
- **The core checks what is sent.** A hook cannot change the system messages or offer a tool the agent lacks (`request_invalid`), and a tool hidden at a step is refused if the model calls it (`tool_not_offered`).
- **The same bytes as the reference.** The memo key is the SHA-256 (`hashlib`) of the namespace and the head, written as the reference writes them, so a memo filled by one language serves the others; `conformance/fixtures/context/` is replayed exactly.

## Install

```sh
pip install lugos-context lugos-core
```

It needs Python 3.11 or later, and no dependency other than `lugos-core`.

## Example

The redaction function replaces e-mail addresses; the model receives the user's question without the address, while the run keeps it.

```python runnable
import asyncio
import re

from lugos.context import redaction
from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    TextDeltaPart,
    define_agent,
    message_to_json,
)
from lugos.testing import fake_model

model = fake_model(
    [
        [
            TextDeltaPart(delta="Your account is active."),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ]
    ]
)


def hide_emails(text, _where):
    return re.sub(r"[\w.+-]+@[\w-]+(\.[\w-]+)+", "[email]", text)


agent = define_agent(
    name="support", model=model, middleware=[redaction(hide_emails)], budget=Budget(max_steps=1)
)


async def main():
    return await agent.run("I am ada@example.org, is my account active?").result


result = asyncio.run(main())
assert result.output == "Your account is active."
assert "ada@example.org" not in str([message_to_json(m) for m in model.requests[0].messages])
```

## API surface

Everything public is listed in `lugos.context.__all__`; the snapshot is [python/api/context.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/context.pyi). Options are keyword arguments where the reference takes an options object.

- `compaction(*, trigger, summarize, keep_steps, chunk_steps, memo, namespace=None, on_usage=None, media_tokens=MEDIA_TOKENS)`: a `Middleware` that replaces the oldest steps of the planned messages with a summary once `trigger` holds. `trigger(view)` gets a `CompactionView` (`messages`, `request_bytes`, the UTF-8 length of the planned messages and tools as JSON, an image or file part counted as `media_tokens` bytes as core's `request_byte_length` counts it, never its base64, and the run's `usage`); `summarize(head, ctx)` is your async summarizer, given the head and the hook's `PrepareContext`, and returns a `Summary` (`text`, `usage=None`); `on_usage(usage, ctx)` receives that usage, which the run's budget and `RunResult.usage` never count. The last `keep_steps` steps are kept verbatim and the cut moves by whole chunks of `chunk_steps` steps (both integers ≥ 1, else `LugosConfigError`); a step is an assistant message with the messages after it, so a tool call stays with its results. The request sent is `[system, summary, …tail]`, the summary a user message holding exactly your text, and provider data is removed from the tail.
- `CompactionMemo`: your store of summaries by key, any object with `get(key)` and `set(key, text)` (either may be async); a `dict`, or any `MutableMapping[str, str]`, fits as well. A hit calls neither `summarize` nor `on_usage`. The key holds neither the run nor its context: give two compactions sharing one memo their own `namespace`.
- `redaction(redact)`: a `Middleware` whose `prepare_model` applies `redact` to the messages of each model request. Put it last in `middleware`, so that it also covers what earlier hooks add.
- `redact_messages(messages, redact)`: the same walk as a function, for the input of your own model call, such as a summarizer's.
- `Redact`, `RedactWhere`: `Redact = Callable[[str, RedactWhere], str]`, synchronous, where `RedactWhere` is `"user"`, `"assistant"`, `"tool.arguments"` or `"tool.result"`. User and assistant texts are one text each; a tool call's input is parsed, each string leaf redacted and written again as JSON (an input that is not JSON is one text); a tool result's `output` is walked string leaf by string leaf, and the text parts of its `content` are redacted (`"tool.result"`) while its image and file parts are kept as they are. Object keys, numbers, booleans and `None` are never redacted; system messages, provider data and tool specs are never touched. `lugos.otel`'s `traced_agent` takes the same shape.
- `tool_selection(*, select, always=(), end_on=None)`: a `Middleware` that offers, at each step, the tools `select(ctx, tools)` names (a sequence of names, or an awaitable of one; names not in the request are ignored), the `always` names and the agent's end tool `end_on`, in the agent's order. A hidden tool the model calls anyway gets an error result coded `tool_not_offered`, never runs, and the run goes on.

## Non-goals

- No threshold, tokenizer, summary prompt, detector, pattern, selection rule or ranking: they are yours.
- No persisted compaction and no redaction of stores, events or streamed output: the run's transcript stays whole.
- No clock, timer, randomness, network call or telemetry of its own.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/context/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/context/LICENSE.fr)).
