# lugos-provider-http (Python)

> **Status: pre-alpha.** Milestone M15, wave 1. The Python implementation of [`@lugos/provider-http`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/provider-http/README.md); its ported tests replay the reference's cassettes in place.

**Usage tests:** [python/provider-http/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/provider-http/tests/usage), one complete offline program per task (connect an agent to a chat endpoint, an Open Responses endpoint or a Messages endpoint, supply credentials at each request, handle endpoint failures and retries, embed texts, transcribe audio, choose the HTTP transport, …).

## Purpose

An adapter for HTTP inference endpoints in three wire formats (chat completions, Open Responses and Messages), with embeddings and transcription. `http_provider` takes the base URL the caller chose; nothing is sent until a model call, and every credential is read at each request through a callback, never stored.

## Install

```sh
pip install lugos-provider-http lugos-core
```

It needs Python 3.11 or later and depends on `lugos-core` only. Requests go through the `HttpTransport` the caller passes, by default `stdlib_transport()`, built on the standard library's `http.client`.

## Example

```python runnable
import asyncio
import json
from collections.abc import AsyncIterator

from lugos.core import (
    AbortController,
    AbortSignal,
    HttpRequest,
    HttpResponse,
    ModelRequest,
    TextDeltaPart,
    TextPart,
    UserMessage,
)
from lugos.provider_http import http_provider


class CannedEndpoint:
    """An HttpTransport that answers like a chat completions endpoint, so the example runs offline."""

    def __init__(self) -> None:
        self.sent: list[HttpRequest] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        self.sent.append(request)
        chunk = {"choices": [{"index": 0, "delta": {"content": "Hello."}, "finish_reason": "stop"}]}

        async def body() -> AsyncIterator[bytes]:
            yield f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n".encode()

        return HttpResponse(status=200, headers={"content-type": "text/event-stream"}, body=body())


def read_secret() -> str:
    return "secret-from-your-store"  # read at each request, never kept by the provider


endpoint = CannedEndpoint()
provider = http_provider(
    name="my-provider",
    base_url="https://inference.example.com/v1",
    transport=endpoint,  # omit it to use stdlib_transport()
    api_key=lambda _signal: read_secret(),
)
model = provider.chat("my-chat-model")
assert model.id == "my-provider:my-chat-model"


async def main() -> str:
    request = ModelRequest(messages=(UserMessage(content=(TextPart(text="Say hello."),)),))
    parts = [part async for part in model.stream(request, AbortController().signal)]
    return "".join(part.delta for part in parts if isinstance(part, TextDeltaPart))


print(asyncio.run(main()))
assert endpoint.sent[0].url == "https://inference.example.com/v1/chat/completions"
assert endpoint.sent[0].headers["authorization"] == "Bearer secret-from-your-store"
```

Pass `model` to `define_agent` of `lugos.core` rather than streaming it yourself. `provider.responses(...)` and `provider.messages(...)` give models of the two other wire formats, `provider.embedding(...)` and `provider.transcription(...)` the media ports.

## Images and files

The core's image parts (PNG, JPEG, GIF, WebP) and file parts (PDF), in a user message or in tool content, map to each format as in the reference ([`@lugos/provider-http`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/provider-http/README.md#images-and-files), [ADR 0025](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0025-multimodal-message-parts.md)), with the same request bodies as canonical JSON, URLs verbatim (`conformance/fixtures/media/requests.json`). An inline part is sent as its base64 `data`, in a data URL (`data:<mediaType>;base64,<data>`) where the format takes one; a URL part is sent as its URL, and **the provider's server fetches it**: that host sees the request, and the adapter never fetches it itself.

| Part | Chat Completions | Open Responses | Messages API |
|---|---|---|---|
| Image | `image_url { url }`: the URL or a data URL | `input_image { image_url }`: the URL or a data URL | `image` with a `base64` source (raw base64 and `media_type`) or a `url` source |
| PDF | `file { file_data, filename? }`, a data URL; a PDF by URL is refused | `input_file { file_data, filename? }` (a data URL) or `{ file_url }` | `document` with a `base64` or `url` source, `title` from `filename` |
| Tool content | refused | `function_call_output.output` as a list: an `input_text` holding the output's text, then one item per part | `tool_result.content`: a text block holding the output's text, then one block per part |

**URLs and bytes persist.** The request carries what the run holds, and the run keeps it: a run with inline media writes the bytes in every checkpoint, run record and conversation exchange, and a URL, signed ones included, stays in them as written (see `lugos-core`). Prefer short-lived URLs you can afford to keep.

**Chat Completions refuses what it cannot carry.** A chat `tool` message holds text only, and `file` has no URL form, so a model call with tool content or a PDF by URL is refused before anything is sent: the stream's one `ErrorPart` holds a `ProviderError` coded `mapping_unsupported`, status 0, not retryable, with `request_sent` False, so the run is not charged and ends with `RunFailed`. With tool content, the tool has already run, side effects included. Nothing is moved silently to a `user` message. The remedy is yours: a `prepare_model` middleware that sends each tool content result as its JSON `output` alone, or a Responses or Messages endpoint, which carries the image:

```python runnable
from lugos.core import (
    Message,
    Middleware,
    PrepareContext,
    PreparedRequest,
    ToolMessage,
    ToolResult,
)


def output_only(_ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
    """Send each tool content result to the model as its JSON output alone."""

    def view(message: Message) -> Message:
        if not isinstance(message, ToolMessage):
            return message
        return ToolMessage(
            content=tuple(
                ToolResult(call_id=each.call_id, name=each.name, kind="value", output=each.output)
                if each.kind == "content"
                else each
                for each in message.content
            )
        )

    return PreparedRequest(messages=tuple(map(view, request.messages)), tools=request.tools)


chat_safe = Middleware(prepare_model=output_only)  # define_agent(..., middleware=[chat_safe])
```

**Limits are the provider's.** The adapter caps no size. As the reference reads them (10 December 2026, ADR 0025): the Open Responses schema allows an `image_url` of at most 20,971,520 characters and a `file_data` of at most 33,554,432; Chat Completions takes PDF files only; servers set their own byte, page and image-count limits, and answer a request that exceeds them with an HTTP error, coded as for any other failure. Some servers take inline data only: Messages API endpoints on Amazon Bedrock and Google-managed Vertex AI accept base64 sources, not URL sources, so send inline parts there. No part refers to a file stored at the provider (`file_id`).

## Time limits

lugos sets no time limit by default (ADR 0022, amended on 11 December 2026): `stdlib_transport()` sets no socket timeout, so a model call waits for a silent endpoint until its signal fires. Bound a run with its signal: `agent.run(input, signal=timeout_signal(120_000))`, with `timeout_signal` from `lugos.core`, ends the run with stop reason `aborted` at 2 minutes. The signal reaches every model call of the run, its retries and their waits, and the transport shuts the connection down at once. `asyncio.timeout` around `run.result` aborts the run too, and a later `await run.result` gives the aborted `RunResult`; the signal also reaches a run that is iterated.

To bound each attempt instead, and retry the one that went silent, opt in with `http_provider(..., timeout_ms=30_000, idle_timeout_ms=15_000)`: `timeout_ms` bounds the wait for the response headers of each attempt of any request, and a silent attempt fails as a `ProviderError` `provider_error` of status 0, `retryable`, with the message `Timed out: no response within <ms> ms`, retried like a network error; `idle_timeout_ms` bounds each wait for the next chunk of a model call's streamed reply, which then ends with an `error` part holding a retryable `ProviderError` of status 0 (`Timed out: no data for <ms> ms`), after the parts already read, the body closed. Both are measured with the provider's `sleep`, as in the reference's `httpProvider` (`timeoutMs`, `idleTimeoutMs`).

## API surface

Everything public is listed in `lugos.provider_http.__all__`; the snapshot is [python/api/provider-http.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/provider-http.pyi).

- `http_provider(*, base_url, transport, name, api_key, headers, body, max_retries, sleep, random, max_tokens_field, timeout_ms, idle_timeout_ms)`: returns an `HttpProvider`, whose `chat`, `responses`, `messages`, `embedding` and `transcription` methods return the core's `ModelPort`, `EmbeddingPort` and `TranscriptionPort`. No redirect is followed (`stdlib_transport` returns a 3xx as it is, and so must your transport): a 3xx answer fails after one request with a `ProviderError` `provider_error` of that status, never retried, whatever its body or `x-should-retry` says, so give `base_url` the endpoint's final URL.
- `ProviderError`: a failed exchange with the endpoint, a `LugosError` whose `code` is `context_overflow`, `rate_limited`, `quota_exceeded`, `overloaded`, `credentials_unavailable`, `mapping_unsupported` or `provider_error`, with the HTTP `status` (0 when no response arrived), the endpoint's `provider_code` and `retryable`.
- `ProviderErrorCode`: the type of `ProviderError.code`. `mapping_unsupported` is a model call the wire format cannot carry (Chat Completions has no form for a file by URL or for tool content), refused before any request is sent: an `error` part with `request_sent` False, status 0, not retryable and not charged.
- `stdlib_transport()`: the default `HttpTransport`, over `http.client`, for http and https; it opens one connection per request, to the request's host, and shuts it down when the signal fires.

## Non-goals

- No default endpoint or model: the caller gives the base URL and the model ids.
- No key storage: the caller's callback returns the key at each request.
- No HTTP client dependency: the default transport is the standard library's, and any `HttpTransport` replaces it.
- No vendor SDK, no model catalogue, no pricing.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/provider-http/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/provider-http/LICENSE.fr)).
