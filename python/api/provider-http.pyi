# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.provider_http: the declarations of __all__, from pyright --createstub (FR-LANG16).

# HttpProvider (lugos.provider_http._transport.provider)
class HttpProvider:
    """An adapter for HTTP inference endpoints in three wire formats.

    It has no default URL, model or key. Each model's id is `<name>:<model_id>`.
    """
    def __init__(self, transport: Transport, name: str, max_tokens_field: MaxTokensField, body: BodyOption | None) -> None:
        """Keep the checked configuration; `http_provider` builds it."""
        ...
    
    def chat(self, model_id: str, *, api_key: Resolvable[str] | None = ..., headers: HeadersOption | None = ..., body: BodyOption | None = ...) -> ModelPort:
        """Return a streaming chat model (`POST /chat/completions`).

        `api_key` and `headers` are applied after the provider's, and `body` adds fields to every
        model call's body after the provider's `body`; a field the model sets is refused.
        """
        ...
    
    def responses(self, model_id: str, *, api_key: Resolvable[str] | None = ..., headers: HeadersOption | None = ..., body: BodyOption | None = ..., reasoning_text: bool = ...) -> ModelPort:
        """Return a streaming Open Responses 2026-04-24 model (`POST /responses`).

        Its provider data has `source` `open-responses/<name>`. `reasoning_text` keeps and sends
        back raw reasoning text, outside the 2026-04-24 schema. The credentials and `body` are
        applied as `chat`'s are.
        """
        ...
    
    def messages(self, model_id: str, *, max_tokens: int, api_key: Resolvable[str] | None = ..., headers: HeadersOption | None = ..., body: BodyOption | None = ...) -> ModelPort:
        """Return a streaming Messages API model, version `2026-10-21` (`POST /messages`).

        Its provider data has `source` `messages/<name>`. `max_tokens`, a positive integer, is
        required: the API needs `max_tokens` and lugos has no default. The credentials and `body`
        are applied as `chat`'s are.
        """
        ...
    
    def embedding(self, model_id: str, *, api_key: Resolvable[str] | None = ..., headers: HeadersOption | None = ...) -> EmbeddingPort:
        """Return an embedding model (`POST /embeddings`), with these credentials applied last."""
        ...
    
    def transcription(self, model_id: str, *, api_key: Resolvable[str] | None = ..., headers: HeadersOption | None = ...) -> TranscriptionPort:
        """Return a speech-to-text model (`POST /audio/transcriptions`), with these credentials."""
        ...

# ProviderError (lugos.provider_http._mapping.errors)
class ProviderError(LugosError):
    """A failed exchange with the provider.

    `code` is `context_overflow`, `rate_limited`, `quota_exceeded` or `overloaded` when the wire
    format signals it, `credentials_unavailable` when the caller's credentials could not be
    resolved and `mapping_unsupported` when the wire format cannot carry a part of the request (no
    request was sent in either case), else `provider_error`. `status` is the HTTP status, or 0 when
    no response arrived; `provider_code` is the provider's own error code or type, when it sent
    one. `retryable` tells whether a later attempt may succeed: true for `rate_limited` and
    `overloaded`, false for the other signalled codes, for credentials and for a mapping, else by
    status; the `retryable` argument overrides it.
    """
    code: ProviderErrorCode
    def __init__(self, *, status: int, message: str, code: ProviderErrorCode = ..., provider_code: str | None = ..., retryable: bool | None = ...) -> None:
        """Keep the fields, and derive `retryable` unless it is given."""
        ...

# ProviderErrorCode (lugos.provider_http._mapping.errors)
ProviderErrorCode: TypeAlias = Literal["provider_error", "credentials_unavailable", "mapping_unsupported", "context_overflow", "rate_limited", "quota_exceeded", "overloaded",]

# http_provider (lugos.provider_http._transport.provider)
def http_provider(*, base_url: str, transport: HttpTransport | None = ..., name: str = ..., api_key: Resolvable[str] | None = ..., headers: HeadersOption | None = ..., body: BodyOption | None = ..., max_retries: int = ..., sleep: Callable[[float, AbortSignal], Awaitable[None]] = ..., random: Callable[[], float] = ..., max_tokens_field: MaxTokensField = ..., timeout_ms: float | None = ..., idle_timeout_ms: float | None = ...) -> HttpProvider:
    """Return an adapter for HTTP inference endpoints in three wire formats.

    `base_url` is the API root, for example `https://inference.example.com/v1`; its query, if any,
    is kept after each path, and a fragment is refused. `transport` sends the requests, by default
    `stdlib_transport()`. `timeout_ms` bounds the wait for the response headers of each attempt,
    and `idle_timeout_ms` the gap between two chunks of a model call's streamed reply; either ends
    the attempt as a retryable `ProviderError` of status 0, and `sleep` measures both. Neither is
    set by default: a request then waits until its signal fires. Raises `LugosConfigError` for an
    invalid configuration.
    """
    ...

# stdlib_transport (lugos.provider_http._transport.stdlib)
def stdlib_transport() -> HttpTransport:
    """Return an `HttpTransport` over the standard library's `http.client`, for http and https.

    The caller constructs it and passes it in. Each `send` opens one connection to the request's
    host. The response's header names are in lower case, and repeated headers are joined with
    `, `. Once the signal fires, the connection is shut down and the send, or the read of the
    body, raises the signal's reason at once. A URL of another scheme raises `ValueError`.
    """
    ...
