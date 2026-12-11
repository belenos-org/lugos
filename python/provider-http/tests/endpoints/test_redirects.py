# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/provider-http/test/endpoints/redirects.test.ts once the pin moves (ADR 0026 §7).
"""FR-PMD20: the provider follows no redirect, and a refused redirect fails as in the reference.

A 3xx cannot carry a model call's body and its Authorization header to another origin: one
request, `provider_error` with the 3xx status, never retried, whatever its body or headers say. The
transport answers every request with a 3xx and a `Location` on another origin; the standard
library's `http.client` follows none, nor does this transport. The reference's browser case (an
opaque redirect of status 0) has no counterpart in Python, whose transports return the 3xx itself
(divergence D-53).
"""

import json
from collections.abc import Awaitable, Callable, Mapping
from typing import Literal
from urllib.parse import urlsplit

from lugos.core import (
    AbortController,
    AbortSignal,
    EmbeddingRequest,
    ErrorPart,
    HttpRequest,
    ModelPort,
    ModelRequest,
    TextPart,
    TranscriptionRequest,
    UserMessage,
)
from lugos.provider_http import HttpProvider, ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import collect, error_of
from ..support.chat import Answer, Endpoint

BASE_URL = "https://api.example.invalid/v1"
ELSEWHERE = "https://elsewhere.example.invalid"

Kind = Literal["chat", "responses", "messages", "embedding", "transcription"]
KINDS: tuple[Kind, ...] = ("chat", "responses", "messages", "embedding", "transcription")

REQUEST = ModelRequest(messages=(UserMessage(content=(TextPart(text="Say hello."),)),))

# A 3xx body and headers that would make any other failure a retried rate limit.
RATE_LIMITED_BODY = json.dumps(
    {"error": {"message": "Slow down", "type": "rate_limit_error", "code": "rate_limit_exceeded"}}
)
RATE_LIMITED_HEADERS: Mapping[str, str] = {
    "content-type": "application/json",
    "x-should-retry": "true",
    "retry-after": "0",
}


def redirecting(status: int, body: str, headers: Mapping[str, str]) -> Endpoint:
    """Return a transport answering every request with `status` to the same path on ELSEWHERE."""

    def answer(request: HttpRequest) -> Answer:
        location = f"{ELSEWHERE}{urlsplit(request.url).path}"
        return Answer(status=status, body=body, headers={**headers, "location": location})

    return Endpoint(answer)


async def streamed(model: ModelPort) -> BaseException | None:
    """Stream one model call and return its last part's error, if any."""
    parts = await collect(model.stream(REQUEST, AbortController().signal))
    return error_of(parts[-1]) if parts and isinstance(parts[-1], ErrorPart) else None


async def failed(call: Awaitable[object]) -> BaseException | None:
    """Await `call` and return the exception it raised, if any."""
    try:
        await call
    except Exception as error:
        return error
    return None


def calls(provider: HttpProvider) -> Mapping[Kind, Callable[[], Awaitable[BaseException | None]]]:
    """Return one call of each kind of model of `provider`."""
    signal = AbortController().signal
    return {
        "chat": lambda: streamed(provider.chat("m")),
        "responses": lambda: streamed(provider.responses("m")),
        "messages": lambda: streamed(provider.messages("m", max_tokens=64)),
        "embedding": lambda: failed(
            provider.embedding("m").embed(EmbeddingRequest(values=("a",)), signal)
        ),
        "transcription": lambda: failed(
            provider.transcription("m").transcribe(
                TranscriptionRequest(audio=bytes([1]), media_type="audio/wav"), signal
            )
        ),
    }


class RedirectsTest(OfflineAsyncTestCase):
    """httpProvider and redirects."""

    async def refused(self, kind: Kind, endpoint: Endpoint) -> BaseException | None:
        """Call `kind` with max_retries 1 against `endpoint`, check that one request was sent with
        the key and none to the other origin, and return the failure.
        """

        async def sleep(_ms: float, _signal: AbortSignal) -> None:
            pass

        provider = http_provider(
            base_url=BASE_URL,
            transport=endpoint,
            api_key=lambda _signal: "test-key",
            max_retries=1,
            sleep=sleep,
            random=lambda: 0,
        )
        error = await calls(provider)[kind]()
        self.assertEqual([r.url for r in endpoint.requests if r.url.startswith(ELSEWHERE)], [])
        self.assertEqual(len(endpoint.requests), 1)
        self.assertEqual(endpoint.requests[0].headers.get("authorization"), "Bearer test-key")
        self.assertTrue(endpoint.requests[0].url.startswith(f"{BASE_URL}/"))
        return error

    async def test_refused(self) -> None:
        """FR-PMD20: given the provider’s $kind model, whose endpoint answers $status with $label
        (x-should-retry: true where it has one) and a Location on another origin, with maxRetries
        1, when it is called, then one request is sent with redirect: manual, none reaches that
        origin, and the call fails with a ProviderError provider_error of that status, not
        retryable
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        answers: dict[str, tuple[str, Mapping[str, str]]] = {
            "an empty body": ("", {}),
            "a rate-limit body": (RATE_LIMITED_BODY, RATE_LIMITED_HEADERS),
        }
        for kind in KINDS:
            for status in (301, 302, 303, 307, 308):
                for label, (body, headers) in answers.items():
                    with self.subTest(kind=kind, status=status, label=label):
                        error = await self.refused(kind, redirecting(status, body, headers))

                        assert isinstance(error, ProviderError), error
                        self.assertEqual(
                            (error.code, error.status, error.retryable),
                            ("provider_error", status, False),
                        )
