# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The provider factory: it checks the configuration and performs no I/O until a model is called."""

import math
import random as _random
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from dataclasses import replace
from urllib.parse import urlsplit

from lugos.core import (
    AbortSignal,
    EmbeddingPort,
    HttpTransport,
    LugosConfigError,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    TranscriptionPort,
)

from .._mapping.messages_request import MESSAGES_RESERVED, MESSAGES_VERSION, messages_body
from .._mapping.messages_stream import MessagesFold
from .._mapping.request import CHAT_RESERVED, JsonObject, MaxTokensField, chat_body
from .._mapping.responses_request import RESPONSES_RESERVED, responses_body
from .._mapping.responses_stream import ResponsesFold
from .._mapping.stream import ChunkFold
from .credentials import (
    BodyOption,
    Credentials,
    HeadersOption,
    ModelBody,
    Resolvable,
    check_body,
)
from .http import Transport, abortable_sleep
from .media import EmbeddingModel, TranscriptionModel
from .sse import EventFold, stream_parts
from .stdlib import stdlib_transport


class _StreamingModel:
    """A model port over one wire format: a streamed POST to `path`, read as server-sent events."""

    def __init__(
        self,
        transport: Transport,
        id: str,
        path: str,
        fields: Callable[[ModelRequest], JsonObject],
        reserved: frozenset[str],
        fold: Callable[[], EventFold],
    ) -> None:
        self.id = id
        self._transport, self._path, self._fields = transport, path, fields
        self._reserved, self._fold = reserved, fold

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Stream the reply to one model call; nothing is mapped or sent before iteration starts."""

        def body() -> ModelBody:
            return ModelBody(fields=self._fields(request), reserved=self._reserved)

        return stream_parts(self._transport, self._path, body, signal, self._fold())


def _credentials_of(api_key: Resolvable[str] | None, headers: HeadersOption | None) -> Credentials:
    """Check the credential options' types; their values are read only at each request."""
    if not _optional(api_key, callable):
        raise LugosConfigError("httpProvider: apiKey must be a function returning the key")
    if not _optional(headers, lambda value: callable(value) or isinstance(value, Mapping)):
        raise LugosConfigError(
            "httpProvider: headers must be an object or a function returning one"
        )
    return Credentials(api_key=api_key, headers=headers)


def _optional(value: object, valid: Callable[[object], bool]) -> bool:
    return value is None or valid(value)


def _boolean(value: object) -> bool:
    return isinstance(value, bool)


def _whole(value: object, least: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= least


def _positive(value: object) -> bool:
    """Whether `value` is a positive, finite number (a bool is not one)."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return False
    return 0 < value < math.inf


def _base_url_of(base_url: str) -> tuple[str, str]:
    """Return the base URL without its query and trailing slashes, and its query (`?…`, or `""`)."""
    url = urlsplit(base_url)
    if not url.scheme or not url.netloc:
        raise LugosConfigError("httpProvider: baseURL must be an absolute URL")
    if "#" in base_url:
        raise LugosConfigError("httpProvider: baseURL must not have a fragment")
    if "@" in url.netloc:
        # The credentials would be dropped on the wire and written into cassettes (promise-py-01).
        raise LugosConfigError(
            "httpProvider: baseURL must not hold credentials; give them as api_key or headers"
        )
    path, _, query = base_url.partition("?")
    return path.rstrip("/"), f"?{query}" if query else ""


class HttpProvider:
    """An adapter for HTTP inference endpoints in three wire formats.

    It has no default URL, model or key. Each model's id is `<name>:<model_id>`.
    """

    def __init__(
        self,
        transport: Transport,
        name: str,
        max_tokens_field: MaxTokensField,
        body: BodyOption | None,
    ) -> None:
        """Keep the checked configuration; `http_provider` builds it."""
        self._transport = transport
        self._name = name
        self._max_tokens_field: MaxTokensField = max_tokens_field
        self._body = body

    def _scoped(self, api_key: Resolvable[str] | None, headers: HeadersOption | None) -> Transport:
        """Return the provider's transport, with a model's credentials applied last."""
        if api_key is None and headers is None:
            return self._transport
        credentials = (*self._transport.credentials, _credentials_of(api_key, headers))
        return replace(self._transport, credentials=credentials)

    def _model_scoped(
        self,
        api_key: Resolvable[str] | None,
        headers: HeadersOption | None,
        body: BodyOption | None,
        reserved: frozenset[str],
    ) -> Transport:
        """Return the transport of a model: its credentials, and its body fields checked."""
        check_body("httpProvider", self._body, reserved)
        check_body("httpProvider", body, reserved)
        bodies = tuple(option for option in (self._body, body) if option is not None)
        return replace(self._scoped(api_key, headers), bodies=bodies)

    def _id(self, model_id: str) -> str:
        if model_id == "":
            raise LugosConfigError("httpProvider: modelId must not be empty")
        return f"{self._name}:{model_id}"

    def chat(
        self,
        model_id: str,
        *,
        api_key: Resolvable[str] | None = None,
        headers: HeadersOption | None = None,
        body: BodyOption | None = None,
    ) -> ModelPort:
        """Return a streaming chat model (`POST /chat/completions`).

        `api_key` and `headers` are applied after the provider's, and `body` adds fields to every
        model call's body after the provider's `body`; a field the model sets is refused.
        """
        field = self._max_tokens_field
        return _StreamingModel(
            self._model_scoped(api_key, headers, body, CHAT_RESERVED),
            self._id(model_id),
            "/chat/completions",
            lambda request: chat_body(model_id, request, field),
            CHAT_RESERVED,
            ChunkFold,
        )

    def responses(
        self,
        model_id: str,
        *,
        api_key: Resolvable[str] | None = None,
        headers: HeadersOption | None = None,
        body: BodyOption | None = None,
        reasoning_text: bool = False,
    ) -> ModelPort:
        """Return a streaming Open Responses 2026-04-24 model (`POST /responses`).

        Its provider data has `source` `open-responses/<name>`. `reasoning_text` keeps and sends
        back raw reasoning text, outside the 2026-04-24 schema. The credentials and `body` are
        applied as `chat`'s are.
        """
        if not _boolean(reasoning_text):
            raise LugosConfigError("httpProvider: reasoningText must be a boolean")
        source = f"open-responses/{self._name}"
        return _StreamingModel(
            self._model_scoped(api_key, headers, body, RESPONSES_RESERVED),
            self._id(model_id),
            "/responses",
            lambda request: responses_body(model_id, request, source, reasoning_text),
            RESPONSES_RESERVED,
            lambda: ResponsesFold(source, reasoning_text),
        )

    def messages(
        self,
        model_id: str,
        *,
        max_tokens: int,
        api_key: Resolvable[str] | None = None,
        headers: HeadersOption | None = None,
        body: BodyOption | None = None,
    ) -> ModelPort:
        """Return a streaming Messages API model, version `2026-10-21` (`POST /messages`).

        Its provider data has `source` `messages/<name>`. `max_tokens`, a positive integer, is
        required: the API needs `max_tokens` and lugos has no default. The credentials and `body`
        are applied as `chat`'s are.
        """
        if not _whole(max_tokens, 1):
            raise LugosConfigError("httpProvider: messages needs maxTokens, a positive integer")
        source = f"messages/{self._name}"
        scoped = self._model_scoped(api_key, headers, body, MESSAGES_RESERVED)
        # The version is the wire format, not a credential: it is set after the caller's headers.
        versioned = replace(scoped, own={"anthropic-version": MESSAGES_VERSION})
        return _StreamingModel(
            versioned,
            self._id(model_id),
            "/messages",
            lambda request: messages_body(model_id, request, source, max_tokens),
            MESSAGES_RESERVED,
            lambda: MessagesFold(source),
        )

    def embedding(
        self,
        model_id: str,
        *,
        api_key: Resolvable[str] | None = None,
        headers: HeadersOption | None = None,
    ) -> EmbeddingPort:
        """Return an embedding model (`POST /embeddings`), with these credentials applied last."""
        return EmbeddingModel(self._scoped(api_key, headers), self._id(model_id), model_id)

    def transcription(
        self,
        model_id: str,
        *,
        api_key: Resolvable[str] | None = None,
        headers: HeadersOption | None = None,
    ) -> TranscriptionPort:
        """Return a speech-to-text model (`POST /audio/transcriptions`), with these credentials."""
        return TranscriptionModel(self._scoped(api_key, headers), self._id(model_id), model_id)


def http_provider(
    *,
    base_url: str,
    transport: HttpTransport | None = None,
    name: str = "openai-compatible",
    api_key: Resolvable[str] | None = None,
    headers: HeadersOption | None = None,
    body: BodyOption | None = None,
    max_retries: int = 2,
    sleep: Callable[[float, AbortSignal], Awaitable[None]] = abortable_sleep,
    random: Callable[[], float] = _random.random,
    max_tokens_field: MaxTokensField = "max_tokens",
    timeout_ms: float | None = None,
    idle_timeout_ms: float | None = None,
) -> HttpProvider:
    """Return an adapter for HTTP inference endpoints in three wire formats.

    `base_url` is the API root, for example `https://inference.example.com/v1`; its query, if any,
    is kept after each path, and a fragment is refused. `transport` sends the requests, by default
    `stdlib_transport()`. `timeout_ms` bounds the wait for the response headers of each attempt,
    and `idle_timeout_ms` the gap between two chunks of a model call's streamed reply; either ends
    the attempt as a retryable `ProviderError` of status 0, and `sleep` measures both. Neither is
    set by default: a request then waits until its signal fires. Raises `LugosConfigError` for an
    invalid configuration.
    """
    if not _whole(max_retries, 0):
        raise LugosConfigError("httpProvider: maxRetries must be a non-negative integer")
    if name == "":
        raise LugosConfigError("httpProvider: name must not be empty")
    if max_tokens_field not in ("max_tokens", "max_completion_tokens"):
        raise LugosConfigError(
            "httpProvider: maxTokensField must be 'max_tokens' or 'max_completion_tokens'"
        )
    for option, value in (("timeoutMs", timeout_ms), ("idleTimeoutMs", idle_timeout_ms)):
        if value is not None and not _positive(value):
            raise LugosConfigError(
                f"httpProvider: {option} must be a positive number of milliseconds"
            )
    url, query = _base_url_of(base_url)
    resolved = Transport(
        base_url=url,
        query=query,
        http=transport if transport is not None else stdlib_transport(),
        max_retries=max_retries,
        sleep=sleep,
        random=random,
        credentials=(_credentials_of(api_key, headers),),
        timeout_ms=timeout_ms,
        idle_timeout_ms=idle_timeout_ms,
    )
    return HttpProvider(resolved, name, max_tokens_field, body)
