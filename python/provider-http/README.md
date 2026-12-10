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

## API surface

Everything public is listed in `lugos.provider_http.__all__`; the snapshot is [python/api/provider-http.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/provider-http.pyi).

- `http_provider(*, base_url, transport, name, api_key, headers, body, max_retries, sleep, random, max_tokens_field)`: returns an `HttpProvider`, whose `chat`, `responses`, `messages`, `embedding` and `transcription` methods return the core's `ModelPort`, `EmbeddingPort` and `TranscriptionPort`.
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
